package bnc

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/testdb"
)

// e2e wires a real Postgres, the logger and a Manager to the fake IRC server,
// the way cmd/server does.
type e2e struct {
	t  *testing.T
	f  *fakeIRCd
	db interface {
		GetNetwork(string, string) (*networks.Network, error)
	}
	mgr  *Manager
	user string
	net  *networks.Network
	lg   *logging.Logger
	raw  func(q string, args ...interface{}) int
}

func newE2E(t *testing.T) (*e2e, func(*networks.Network) (*networks.Network, error)) {
	t.Helper()
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	lg := logging.New(db.RawDB())
	f := startFakeIRCd(t, ergoProfile())
	host, port := f.hostPort()

	created, err := db.CreateNetwork(u.ID, &networks.Network{
		Name: "Fake", Host: host, Port: port, Nick: "alice", AutoJoin: []string{"#test"},
	})
	if err != nil {
		t.Fatal(err)
	}
	mgr := NewManager(networks.NewStore())
	mgr.SetLogFunc(lg.Log)
	mgr.SetReplayFunc(lg.ReplayLines)
	t.Cleanup(func() {
		mgr.mu.Lock()
		defer mgr.mu.Unlock()
		for _, c := range mgr.conns {
			c.Stop()
		}
	})
	e := &e2e{t: t, f: f, mgr: mgr, user: u.ID, net: created, lg: lg}
	e.raw = func(q string, args ...interface{}) int {
		var n int
		if err := db.RawDB().QueryRow(q, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	update := func(p *networks.Network) (*networks.Network, error) {
		return db.UpdateNetwork(u.ID, created.ID, p)
	}
	return e, update
}

func (e *e2e) logged(text string) int {
	return e.raw(`SELECT count(*) FROM message_logs WHERE user_id=$1 AND text=$2`, e.user, text)
}

func (e *e2e) waitLogged(text string) {
	e.t.Helper()
	waitFor(e.t, "'"+text+"' to reach Postgres", func() bool { return e.logged(text) == 1 })
}

// KC-90: editing or reconnecting a network from the UI must not switch off
// logging or Postgres replay.
func TestE2E_LoggingAndReplaySurviveNetworkEditAndReconnect(t *testing.T) {
	e, update := newE2E(t)
	e.mgr.AddNetwork(e.net)
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	e.f.Send(":bob!b@h PRIVMSG #test :before the edit")
	e.waitLogged("before the edit")

	// What PATCH /networks/{id} does.
	edited, err := update(&networks.Network{Nick: "alice", AutoJoin: []string{"#test"}})
	if err != nil {
		t.Fatal(err)
	}
	e.mgr.RestartNetwork(edited)
	waitFor(t, "reconnect after the edit", func() bool { return e.f.Accepts() >= 2 })
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("did not rejoin after the edit")
	}
	e.f.Send(":bob!b@h PRIVMSG #test :after the edit")
	e.waitLogged("after the edit")

	// What POST /networks/{id}/connect does.
	again, err := update(&networks.Network{Nick: "alice", AutoJoin: []string{"#test"}})
	if err != nil {
		t.Fatal(err)
	}
	e.mgr.ReconnectNetwork(again)
	waitFor(t, "reconnect", func() bool { return e.f.Accepts() >= 3 })
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("did not rejoin after reconnect")
	}
	e.f.Send(":bob!b@h PRIVMSG #test :after the reconnect")
	e.waitLogged("after the reconnect")

	// A new browser session must get the whole conversation, the lines from
	// before the restarts coming from Postgres.
	var mu sync.Mutex
	var replayed []string
	done := make(chan struct{})
	var once sync.Once
	replaySend := func(line string) bool {
		mu.Lock()
		replayed = append(replayed, line)
		mu.Unlock()
		if strings.Contains(line, "replay-done") {
			once.Do(func() { close(done) })
		}
		return true
	}
	if err := e.mgr.Subscribe(e.net.ID, "sess", func(string) {}, replaySend); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("replay never finished")
	}
	mu.Lock()
	defer mu.Unlock()
	for _, want := range []string{"before the edit", "after the edit", "after the reconnect"} {
		if hasLine(replayed, ":"+want) == "" {
			t.Errorf("replay is missing %q (KC-73): %v", want, replayed)
		}
	}
}

// Our own messages, typed in the browser, must be logged too, with and
// without echo-message.
func TestE2E_OwnMessagesAreLogged(t *testing.T) {
	e, _ := newE2E(t)
	e.mgr.AddNetwork(e.net)
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	e.mgr.mu.RLock()
	c := e.mgr.conns[e.net.ID]
	e.mgr.mu.RUnlock()
	c.Send("PRIVMSG #test :typed in the browser")
	e.waitLogged("typed in the browser")
	time.Sleep(200 * time.Millisecond)
	if n := e.logged("typed in the browser"); n != 1 {
		t.Errorf("own message stored %d times", n)
	}
}

// KC-73 showed messages the user typed in another client (same nick, no
// echo to this connection) missing from KoreChat's history.
func TestE2E_OwnNickFromAnotherClientIsLoggedAndReplayed(t *testing.T) {
	e, _ := newE2E(t)
	e.mgr.AddNetwork(e.net)
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	e.f.Send(":alice!a@other.client PRIVMSG #test :typed in another client")
	e.f.Send(":bob!b@h PRIVMSG #test :reply from bob")
	e.waitLogged("typed in another client")
	e.waitLogged("reply from bob")

	// Replayed from the ring buffer to a fresh session.
	lines := e.subscribeAndCollect()
	for _, want := range []string{"typed in another client", "reply from bob"} {
		if hasLine(lines, ":"+want) == "" {
			t.Errorf("replay missing %q: %v", want, lines)
		}
	}
}

// How long a test waits for hundreds of lines to reach Postgres or be
// replayed from it. Waits end as soon as the work is done, so the limit only
// matters on a slow or busy machine.
const bulkLogWait = 30 * time.Second

// A busy channel replays a bounded, newest-first window, never a hole in the
// middle.
func TestE2E_BusyChannelReplayIsContiguousAfterRestart(t *testing.T) {
	e, update := newE2E(t)
	e.mgr.AddNetwork(e.net)
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	const total = 700
	for i := 0; i < total; i++ {
		e.f.Send(fmt.Sprintf("@time=2026-04-18T10:%02d:%02d.%03dZ :bob!b@h PRIVMSG #test :msg %04d", i/3600, (i/60)%60, i%60, i))
	}
	waitForWithin(t, bulkLogWait, "all lines logged", func() bool {
		return e.raw(`SELECT count(*) FROM message_logs WHERE user_id=$1 AND channel='#test' AND type='PRIVMSG'`, e.user) == total
	})

	// Restart: ring buffer is gone, Postgres is the only source.
	edited, err := update(&networks.Network{Nick: "alice", AutoJoin: []string{"#test"}})
	if err != nil {
		t.Fatal(err)
	}
	e.mgr.RestartNetwork(edited)
	waitFor(t, "reconnect", func() bool { return e.f.Accepts() >= 2 })
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("did not rejoin")
	}

	lines := e.subscribeAndCollect()
	var seen []int
	for _, l := range lines {
		if i := strings.Index(l, ":msg "); i >= 0 {
			n, _ := strconv.Atoi(l[i+5:])
			seen = append(seen, n)
		}
	}
	if len(seen) != ReplayLinesPerChannel {
		t.Fatalf("replayed %d lines, want %d", len(seen), ReplayLinesPerChannel)
	}
	for i := 1; i < len(seen); i++ {
		if seen[i] != seen[i-1]+1 {
			t.Fatalf("hole in replay between msg %d and msg %d", seen[i-1], seen[i])
		}
	}
	if seen[len(seen)-1] != total-1 {
		t.Errorf("replay ends at msg %d, want the newest (%d)", seen[len(seen)-1], total-1)
	}
}

// subscribeAndCollect opens a browser session and returns every replayed line.
func (e *e2e) subscribeAndCollect() []string {
	e.t.Helper()
	var mu sync.Mutex
	var out []string
	done := make(chan struct{})
	var once sync.Once
	send := func(line string) bool {
		mu.Lock()
		out = append(out, line)
		mu.Unlock()
		if strings.Contains(line, "replay-done") {
			once.Do(func() { close(done) })
		}
		return true
	}
	id := fmt.Sprintf("sess-%d", time.Now().UnixNano())
	if err := e.mgr.Subscribe(e.net.ID, id, func(string) {}, send); err != nil {
		e.t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(bulkLogWait):
		e.t.Fatal("replay never finished")
	}
	mu.Lock()
	defer mu.Unlock()
	return append([]string(nil), out...)
}

// After a restart the ring buffer holds only new lines; the rest of the
// window must come from Postgres with no gap and no duplicate at the seam.
func TestE2E_ReplaySeamBetweenRingBufferAndPostgres(t *testing.T) {
	e, update := newE2E(t)
	e.mgr.AddNetwork(e.net)
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	send := func(from, to int) {
		for i := from; i < to; i++ {
			e.f.Send(fmt.Sprintf("@time=2026-04-18T10:%02d:%02d.%03dZ :bob!b@h PRIVMSG #test :msg %04d", i/3600, (i/60)%60, i%60, i))
		}
	}
	count := func() int {
		return e.raw(`SELECT count(*) FROM message_logs WHERE user_id=$1 AND channel='#test' AND type='PRIVMSG'`, e.user)
	}
	send(0, 600)
	waitForWithin(t, bulkLogWait, "first batch logged", func() bool { return count() == 600 })

	edited, _ := update(&networks.Network{Nick: "alice", AutoJoin: []string{"#test"}})
	e.mgr.RestartNetwork(edited)
	waitFor(t, "reconnect", func() bool { return e.f.Accepts() >= 2 })
	if !e.f.WaitFor("JOIN #test") {
		t.Fatal("did not rejoin")
	}
	send(600, 650)
	waitForWithin(t, bulkLogWait, "second batch logged", func() bool { return count() == 650 })

	var seen []int
	for _, l := range e.subscribeAndCollect() {
		if i := strings.Index(l, ":msg "); i >= 0 {
			n, _ := strconv.Atoi(l[i+5:])
			seen = append(seen, n)
		}
	}
	// Arrival order does not matter (the client sorts by timestamp at
	// replay-done), only the set of messages.
	sort.Ints(seen)
	if len(seen) != ReplayLinesPerChannel {
		t.Fatalf("replayed %d lines, want %d", len(seen), ReplayLinesPerChannel)
	}
	for i := 1; i < len(seen); i++ {
		if seen[i] != seen[i-1]+1 {
			t.Fatalf("gap or duplicate at the seam: msg %d then msg %d", seen[i-1], seen[i])
		}
	}
	if seen[len(seen)-1] != 649 {
		t.Errorf("replay ends at msg %d, want 649", seen[len(seen)-1])
	}
}
