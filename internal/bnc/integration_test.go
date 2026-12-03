package bnc

import (
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// lineLog collects lines handed to the log callback.
type lineLog struct {
	mu    sync.Mutex
	lines []string
}

func (l *lineLog) add(line string) {
	l.mu.Lock()
	l.lines = append(l.lines, line)
	l.mu.Unlock()
}

func (l *lineLog) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

func (l *lineLog) find(substr string) string {
	for _, x := range l.all() {
		if strings.Contains(x, substr) {
			return x
		}
	}
	return ""
}

func withLog(l *lineLog) func(*Conn) {
	return func(c *Conn) {
		c.logFn = func(_, _, _, _, raw string) { l.add(raw) }
	}
}

func hasLine(lines []string, substr string) string {
	for _, l := range lines {
		if strings.Contains(l, substr) {
			return l
		}
	}
	return ""
}

func TestFakeIRCd_Ergo_NegotiatesCapsAndClampsHistory(t *testing.T) {
	p := ergoProfile()
	p.history = map[string][]string{
		"#test": {"@msgid=h1;time=2026-04-18T10:00:00.000Z :bob!b@h PRIVMSG #test :from history"},
	}
	f := startFakeIRCd(t, p)
	var logged lineLog
	c := harnessConn(t, f, withLog(&logged), "#test")

	if !f.WaitFor("JOIN #test") {
		t.Fatal("client never joined #test")
	}
	if !f.WaitFor("CHATHISTORY LATEST #test * ") {
		t.Fatal("client never asked for history")
	}
	req := hasLine(f.Received(), "CAP REQ")
	for _, want := range []string{"server-time", "echo-message", "draft/chathistory", "batch"} {
		if !strings.Contains(req, want) {
			t.Errorf("CAP REQ %q missing %s", req, want)
		}
	}
	if line := hasLine(f.Received(), "CHATHISTORY LATEST"); !strings.HasSuffix(line, " 100") {
		t.Errorf("history request %q not clamped to the advertised limit of 100", line)
	}

	f.Send("@msgid=live-1;time=2026-04-18T10:05:00.000Z :bob!b@h PRIVMSG #test :live message")
	waitFor(t, "live message buffered", func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		b := c.buffers["#test"]
		return b != nil && hasLine(b.Lines(), "live message") != ""
	})
	waitFor(t, "history line logged", func() bool { return logged.find("from history") != "" })

	got := collectReplay(c)
	if hasLine(got, "msgid=live-1") == "" {
		t.Errorf("live message missing from replay: %v", got)
	}
	if hasLine(got, "from history") != "" {
		t.Error("CHATHISTORY batch lines must not be buffered for replay")
	}
	if n := hasLine(got, "isupport:"); !strings.Contains(n, "NETWORK=ErgoTest") || !strings.Contains(n, "CHATHISTORY=100") {
		t.Errorf("isupport notice missing or incomplete: %q", n)
	}
	if last := got[len(got)-1]; !strings.Contains(last, "replay-done") {
		t.Errorf("replay must end with replay-done, got %q", last)
	}
	if c.isup.Fold("#A[") != "#a[" {
		t.Error("CASEMAPPING=ascii not applied")
	}
}

func TestFakeIRCd_IrcdSeven_NoHistoryNoMonitorSelfEcho(t *testing.T) {
	f := startFakeIRCd(t, iracdSevenProfile())
	var logged lineLog
	c := harnessConn(t, f, withLog(&logged), "#test")

	if !f.WaitFor("JOIN #test") {
		t.Fatal("client never joined")
	}
	if req := hasLine(f.Received(), "CAP REQ"); strings.Contains(req, "echo-message") || strings.Contains(req, "chathistory") {
		t.Errorf("must only request advertised caps, got %q", req)
	}
	time.Sleep(400 * time.Millisecond) // past the join-time history request, if any
	if f.Saw("CHATHISTORY") {
		t.Error("CHATHISTORY must not be sent to a server that lacks it")
	}

	c.Send("MONITOR + bob")
	c.Send("PRIVMSG #test :hello from me")
	if !f.WaitFor("PRIVMSG #test :hello from me") {
		t.Fatal("message not forwarded upstream")
	}
	time.Sleep(100 * time.Millisecond)
	if f.Saw("MONITOR") {
		t.Error("MONITOR must be dropped on a server that does not advertise it")
	}
	if logged.find("PRIVMSG #test :hello from me") == "" {
		t.Error("own message must be logged via self-echo when echo-message is absent")
	}
}

func TestFakeIRCd_Bare_NoCAPStillRegistersAndStamps(t *testing.T) {
	f := startFakeIRCd(t, bareProfile())
	var logged lineLog
	c := harnessConn(t, f, withLog(&logged), "#test")

	if !f.WaitFor("JOIN #test") {
		t.Fatal("server without CAP support never got a JOIN: registration failed")
	}
	f.Send(":bob!b@h PRIVMSG #test :no tags at all")
	waitFor(t, "message logged", func() bool { return logged.find("no tags at all") != "" })

	loggedLine := logged.find("no tags at all")
	got := collectReplay(c)
	replayed := hasLine(got, "no tags at all")
	if replayed == "" {
		t.Fatalf("message missing from replay: %v", got)
	}
	lt, rt := parseTimeTag(loggedLine), parseTimeTag(replayed)
	if lt.IsZero() || !lt.Equal(rt) {
		t.Errorf("logged time %v and replayed time %v must match exactly", lt, rt)
	}
	if c.isup.IsChannel("&x") != true || c.isup.IsChannel("!x") {
		t.Error("CHANTYPES=#& from 005 not applied")
	}
}

func TestFakeIRCd_RestartQuietChannelGetsPostgresReplay(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	var mu sync.Mutex
	var queried []string
	c := harnessConn(t, f, func(c *Conn) {
		c.joinedChans["#quiet"] = true // joined before the restart, no ring buffer now
		c.replayFn = func(_, _, ch string, _ time.Time, _ int) ([]string, error) {
			mu.Lock()
			queried = append(queried, ch)
			mu.Unlock()
			return []string{"@msgid=log-7 @time=2026-04-18T09:00:00Z :bob!*@* PRIVMSG #quiet :logged earlier"}, nil
		}
	})
	if !f.WaitFor("JOIN #quiet") {
		t.Fatal("previously joined channel was not rejoined")
	}

	got := collectReplay(c)

	mu.Lock()
	defer mu.Unlock()
	if len(queried) == 0 || queried[0] != "#quiet" {
		t.Fatalf("postgres queried for %v, want #quiet", queried)
	}
	if hasLine(got, "logged earlier") == "" {
		t.Errorf("logged history missing from replay: %v", got)
	}
}

func TestFakeIRCd_ManyChannelsReplayBoundedAndTerminated(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	const chans, perChan = 30, 40
	var names []string
	for i := 0; i < chans; i++ {
		names = append(names, fmt.Sprintf("#c%d", i))
	}
	c := harnessConn(t, f, nil, names...)
	if !f.WaitFor("JOIN #c29") {
		t.Fatal("not all channels joined")
	}
	for i, ch := range names {
		for j := 0; j < perChan; j++ {
			f.Send(fmt.Sprintf("@msgid=m-%d-%d;time=2026-04-18T10:%02d:%02d.000Z :bob!b@h PRIVMSG %s :line %d", i, j, j/60, j%60, ch, j))
		}
	}
	waitFor(t, "all lines buffered", func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		for _, ch := range names {
			b := c.buffers[ch]
			if b == nil || hasLine(b.Lines(), fmt.Sprintf(":line %d", perChan-1)) == "" {
				return false
			}
		}
		return true
	})

	got := collectReplay(c)

	for _, ch := range names {
		if n := countPrivmsg(got, ch); n != perChan {
			t.Errorf("%s replayed %d lines, want %d", ch, n, perChan)
		}
	}
	if last := got[len(got)-1]; !strings.Contains(last, "replay-done") {
		t.Errorf("replay must end with replay-done, got %q", last)
	}
}
