package scheduler

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

type fakeNet struct {
	mu       sync.Mutex
	status   networks.Status
	sent     []string
	online   map[string]bool // nick -> online, once known
	known    map[string]bool
	probes   []string
	notified []string
}

func (f *fakeNet) NetworkStatus(string) networks.Status { f.mu.Lock(); defer f.mu.Unlock(); return f.status }
func (f *fakeNet) Send(_ string, line string)           { f.mu.Lock(); f.sent = append(f.sent, line); f.mu.Unlock() }
func (f *fakeNet) NickPresence(_ string, nick string) (bool, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.online[nick], f.known[nick]
}
func (f *fakeNet) ProbeNick(_ string, nick string) { f.mu.Lock(); f.probes = append(f.probes, nick); f.mu.Unlock() }
func (f *fakeNet) lines() []string                 { f.mu.Lock(); defer f.mu.Unlock(); return append([]string(nil), f.sent...) }

type rig struct {
	t    *testing.T
	db   *store.DB
	net  *fakeNet
	s    *Sender
	user string
	nid  string
	t0   time.Time
	note []string
}

func newRig(t *testing.T) *rig {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	n, err := db.CreateNetwork(u.ID, &networks.Network{Name: "n", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	r := &rig{t: t, db: db, net: &fakeNet{status: networks.StatusConnected, online: map[string]bool{}, known: map[string]bool{}}, user: u.ID, nid: n.ID,
		t0: time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)}
	r.s = New(db, r.net, func(user string, m *store.Scheduled, text string) { r.note = append(r.note, user+": "+text) })
	return r
}

func (r *rig) add(m store.Scheduled) *store.Scheduled {
	m.UserID, m.NetworkID = r.user, r.nid
	if m.Target == "" {
		m.Target = "#go"
	}
	if m.Text == "" {
		m.Text = "good morning"
	}
	if err := r.db.CreateScheduled(&m); err != nil {
		r.t.Fatal(err)
	}
	return &m
}

func (r *rig) get(id int64) *store.Scheduled {
	m, err := r.db.GetScheduled(r.user, id)
	if err != nil {
		r.t.Fatal(err)
	}
	return m
}

func TestAMessageGoesOutAtItsTimeOnceAndAnActionIsAnAction(t *testing.T) {
	r := newRig(t)
	a := r.add(store.Scheduled{DueAt: r.t0.Add(time.Hour)})
	b := r.add(store.Scheduled{DueAt: r.t0.Add(time.Hour), Action: true, Text: "waves", Target: "bob"})
	r.s.Tick(r.t0.Add(59 * time.Minute))
	if len(r.net.lines()) != 0 {
		t.Fatalf("sent early: %v", r.net.lines())
	}
	r.s.Tick(r.t0.Add(time.Hour + 5*time.Second))
	r.s.Tick(r.t0.Add(time.Hour + 20*time.Second)) // a second tick sends nothing more
	got := r.net.lines()
	if len(got) != 2 || got[0] != "PRIVMSG #go :good morning" || got[1] != "PRIVMSG bob :\x01ACTION waves\x01" {
		t.Errorf("sent %q", got)
	}
	if r.get(a.ID).Status != "sent" || r.get(b.ID).Status != "sent" || r.get(a.ID).FinishedAt == nil {
		t.Error("not marked sent")
	}
}

func TestMissedDuringDowntimeIsFlaggedOrSentLateAsChosen(t *testing.T) {
	r := newRig(t)
	late := r.t0.Add(5 * time.Hour) // found five hours after it was due
	a := r.add(store.Scheduled{DueAt: r.t0})
	r.s.Tick(late)
	if got := r.get(a.ID); got.Status != "missed" || got.Note == "" || len(r.net.lines()) != 0 {
		t.Fatalf("flag policy: %+v sent %v", got, r.net.lines())
	}
	// the person can still send it from the list
	if err := r.db.SendScheduledNow(r.user, a.ID, late); err != nil {
		t.Fatal(err)
	}
	r.s.Tick(late.Add(time.Second))
	if r.get(a.ID).Status != "sent" || len(r.net.lines()) != 1 {
		t.Errorf("send now: %+v %v", r.get(a.ID), r.net.lines())
	}
	// with the other choice, a missed message goes late
	if err := r.db.SetSchedulePolicy(r.user, "send"); err != nil {
		t.Fatal(err)
	}
	b := r.add(store.Scheduled{DueAt: r.t0, Text: "second"})
	r.s.Tick(late.Add(time.Minute))
	if r.get(b.ID).Status != "sent" || len(r.net.lines()) != 2 {
		t.Errorf("send-late policy: %+v %v", r.get(b.ID), r.net.lines())
	}
	// a message only a few seconds past due is not "missed"
	c := r.add(store.Scheduled{DueAt: late.Add(time.Hour), Text: "third"})
	if err := r.db.SetSchedulePolicy(r.user, "flag"); err != nil {
		t.Fatal(err)
	}
	r.s.Tick(late.Add(time.Hour + 30*time.Second))
	if r.get(c.ID).Status != "sent" {
		t.Errorf("on time = %s", r.get(c.ID).Status)
	}
}

func TestDisconnectedRetriesThenGivesUpAndSaysSo(t *testing.T) {
	r := newRig(t)
	r.net.status = networks.StatusDisconnected
	m := r.add(store.Scheduled{DueAt: r.t0})
	now := r.t0.Add(time.Second)
	for i := 0; i < maxAttempts-1; i++ {
		r.s.Tick(now)
		if got := r.get(m.ID); got.Status != "waiting" || got.Attempts != i+1 || got.RetryAt == nil {
			t.Fatalf("attempt %d: %+v", i+1, got)
		}
		r.s.Tick(now.Add(10 * time.Second)) // not yet time to retry: nothing changes
		if r.get(m.ID).Attempts != i+1 {
			t.Fatalf("retried too soon at attempt %d", i+1)
		}
		now = now.Add(retryEvery + time.Second)
	}
	r.s.Tick(now)
	got := r.get(m.ID)
	if got.Status != "failed" || !strings.Contains(got.Note, "not connected") || len(r.net.lines()) != 0 {
		t.Fatalf("final: %+v sent %v", got, r.net.lines())
	}
	if len(r.note) != 1 || !strings.Contains(r.note[0], r.user) {
		t.Errorf("person not told: %v", r.note)
	}
	// they can send it again from the list once the network is back
	r.net.status = networks.StatusConnected
	if err := r.db.SendScheduledNow(r.user, m.ID, now); err != nil {
		t.Fatal(err)
	}
	r.s.Tick(now.Add(time.Second))
	if r.get(m.ID).Status != "sent" {
		t.Errorf("after resend: %+v", r.get(m.ID))
	}
}

func TestReconnectingBeforeTheLimitSendsIt(t *testing.T) {
	r := newRig(t)
	r.net.status = networks.StatusConnecting
	m := r.add(store.Scheduled{DueAt: r.t0})
	r.s.Tick(r.t0.Add(time.Second))
	r.net.status = networks.StatusConnected
	r.s.Tick(r.t0.Add(2 * time.Minute))
	if r.get(m.ID).Status != "sent" || len(r.net.lines()) != 1 {
		t.Errorf("%+v %v", r.get(m.ID), r.net.lines())
	}
}

func TestHeldUntilTheOtherPersonIsBack(t *testing.T) {
	r := newRig(t)
	latest := r.t0.Add(3 * time.Hour)
	send := r.add(store.Scheduled{DueAt: r.t0, Target: "bob", WhenBack: true, LatestAt: &latest, OnLatest: "send", Text: "welcome back"})
	drop := r.add(store.Scheduled{DueAt: r.t0, Target: "carol", WhenBack: true, LatestAt: &latest, OnLatest: "drop", Text: "you there?"})
	now := r.t0.Add(time.Second)
	r.s.Tick(now) // nobody known to be online: both wait and the server is asked
	if len(r.net.lines()) != 0 || r.get(send.ID).Status != "waiting" || r.get(send.ID).Attempts != 0 || len(r.net.probes) != 2 {
		t.Fatalf("first look: sent %v, %+v, probes %v", r.net.lines(), r.get(send.ID), r.net.probes)
	}
	r.s.Tick(now.Add(10 * time.Second)) // not yet time to look again
	if len(r.net.probes) != 2 {
		t.Errorf("asked again too soon: %v", r.net.probes)
	}
	// bob appears
	r.net.known["bob"], r.net.online["bob"] = true, true
	now = now.Add(time.Minute)
	r.s.Tick(now)
	if r.get(send.ID).Status != "sent" || r.get(drop.ID).Status != "waiting" {
		t.Fatalf("bob came back: %s / %s", r.get(send.ID).Status, r.get(drop.ID).Status)
	}
	// carol never does: at the latest time hers is dropped, not sent
	r.s.Tick(latest.Add(time.Second))
	d := r.get(drop.ID)
	if d.Status != "dropped" || len(r.net.lines()) != 1 || r.net.lines()[0] != "PRIVMSG bob :welcome back" {
		t.Errorf("dropped: %+v sent %v", d, r.net.lines())
	}
}

func TestHeldMessageIsSentAnywayAtTheLatestTimeWhenAsked(t *testing.T) {
	r := newRig(t)
	latest := r.t0.Add(time.Hour)
	m := r.add(store.Scheduled{DueAt: r.t0, Target: "bob", WhenBack: true, LatestAt: &latest, OnLatest: "send"})
	r.s.Tick(r.t0.Add(time.Second))
	r.s.Tick(latest.Add(time.Second))
	if r.get(m.ID).Status != "sent" || len(r.net.lines()) != 1 {
		t.Errorf("%+v %v", r.get(m.ID), r.net.lines())
	}
}

func TestOnlyOneSenderGetsAMessage(t *testing.T) {
	r := newRig(t)
	m := r.add(store.Scheduled{DueAt: r.t0})
	if ok, err := r.db.ClaimScheduled(m.ID); err != nil || !ok {
		t.Fatalf("first claim: %v %v", ok, err)
	}
	if ok, _ := r.db.ClaimScheduled(m.ID); ok {
		t.Error("a second claim succeeded")
	}
	// a crash leaves it "sending"; starting again puts it back
	if err := r.db.ResetStuckScheduled(); err != nil {
		t.Fatal(err)
	}
	if r.get(m.ID).Status != "waiting" {
		t.Errorf("status = %s", r.get(m.ID).Status)
	}
}

func TestLimitsAndOwnership(t *testing.T) {
	r := newRig(t)
	for i := 0; i < store.MaxScheduledPerUser; i++ {
		r.add(store.Scheduled{DueAt: r.t0.Add(24 * time.Hour)})
	}
	err := r.db.CreateScheduled(&store.Scheduled{UserID: r.user, NetworkID: r.nid, Target: "#go", Text: "one too many", DueAt: r.t0.Add(time.Hour)})
	if !errors.Is(err, store.ErrScheduleLimit) {
		t.Fatalf("over the limit: %v", err)
	}
	// a message that has gone out no longer counts
	r.s.Tick(r.t0.Add(24*time.Hour + 5*time.Second))
	if err := r.db.CreateScheduled(&store.Scheduled{UserID: r.user, NetworkID: r.nid, Target: "#go", Text: "fits now", DueAt: r.t0.Add(30 * time.Hour)}); err != nil {
		t.Errorf("after sending: %v", err)
	}
	// another person cannot see, change, send or cancel it
	bob := testdb.User(t, r.db, "bob")
	list, _ := r.db.ListScheduled(bob.ID, r.t0)
	if len(list) != 0 {
		t.Errorf("bob sees %d of alice's messages", len(list))
	}
	mine, _ := r.db.ListScheduled(r.user, r.t0)
	id := mine[0].ID
	if _, err := r.db.GetScheduled(bob.ID, id); !errors.Is(err, store.ErrScheduleNotFound) {
		t.Errorf("bob reads it: %v", err)
	}
	if err := r.db.CancelScheduled(bob.ID, id); !errors.Is(err, store.ErrScheduleNotFound) {
		t.Errorf("bob cancels it: %v", err)
	}
	if err := r.db.SendScheduledNow(bob.ID, id, r.t0); !errors.Is(err, store.ErrScheduleNotFound) {
		t.Errorf("bob sends it: %v", err)
	}
	if err := r.db.UpdateScheduled(&store.Scheduled{ID: id, UserID: bob.ID, Text: "mine now", DueAt: r.t0.Add(time.Hour), OnLatest: "send"}); !errors.Is(err, store.ErrScheduleNotFound) {
		t.Errorf("bob edits it: %v", err)
	}
}

func TestEditingResetsAMissedOrFailedMessageAndCancelRemovesIt(t *testing.T) {
	r := newRig(t)
	m := r.add(store.Scheduled{DueAt: r.t0})
	r.s.Tick(r.t0.Add(5 * time.Hour)) // missed
	if r.get(m.ID).Status != "missed" {
		t.Fatal("not missed")
	}
	edit := &store.Scheduled{ID: m.ID, UserID: r.user, Text: "new text", DueAt: r.t0.Add(6 * time.Hour), OnLatest: "send"}
	if err := r.db.UpdateScheduled(edit); err != nil {
		t.Fatal(err)
	}
	if got := r.get(m.ID); got.Status != "waiting" || got.Text != "new text" || got.Attempts != 0 || got.Note != "" {
		t.Errorf("after edit: %+v", got)
	}
	r.s.Tick(r.t0.Add(6*time.Hour + time.Second))
	if got := r.net.lines(); len(got) != 1 || got[0] != "PRIVMSG #go :new text" {
		t.Errorf("sent %v", got)
	}
	// a sent message cannot be edited or cancelled, only cleared from the list
	if err := r.db.UpdateScheduled(edit); !errors.Is(err, store.ErrScheduleNotFound) {
		t.Errorf("edit after sending: %v", err)
	}
	if err := r.db.CancelScheduled(r.user, m.ID); !errors.Is(err, store.ErrScheduleNotFound) {
		t.Errorf("cancel after sending: %v", err)
	}
	if err := r.db.DeleteFinishedScheduled(r.user, m.ID); err != nil {
		t.Errorf("clear: %v", err)
	}
	n := r.add(store.Scheduled{DueAt: r.t0.Add(48 * time.Hour)})
	if err := r.db.CancelScheduled(r.user, n.ID); err != nil {
		t.Fatal(err)
	}
	r.s.Tick(r.t0.Add(49 * time.Hour))
	if len(r.net.lines()) != 1 {
		t.Errorf("a cancelled message was sent: %v", r.net.lines())
	}
}

func TestFinishedMessagesLeaveTheListAfterADay(t *testing.T) {
	r := newRig(t)
	m := r.add(store.Scheduled{DueAt: r.t0})
	r.s.Tick(r.t0.Add(time.Second))
	if l, _ := r.db.ListScheduled(r.user, time.Now()); len(l) != 1 || l[0].ID != m.ID {
		t.Fatalf("list right after: %v", l)
	}
	later := time.Now().Add(store.KeepFinished + time.Hour)
	if l, _ := r.db.ListScheduled(r.user, later); len(l) != 0 {
		t.Errorf("list a day later: %d", len(l))
	}
	if err := r.db.PurgeScheduled(later); err != nil {
		t.Fatal(err)
	}
}
