package push

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/bnc"
	"github.com/koree/korechat/internal/preview"
	"github.com/koree/korechat/internal/store"
)

type rig struct {
	t   *testing.T
	svc *Service
	db  *memStore
	ps  *fakePushService
	br  map[string]*fakeBrowser
	now time.Time
}

func newRig(t *testing.T) *rig {
	t.Helper()
	ps := newFakePushService(t)
	keys, err := LoadOrCreateKeys(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	db := &memStore{subs: map[string][]*store.PushSub{}, failures: map[int64]int{}}
	r := &rig{t: t, db: db, ps: ps, br: map[string]*fakeBrowser{}, now: time.Date(2026, 12, 5, 15, 0, 0, 0, time.UTC)}
	r.svc = New(db, keys, ps.Client(), "mailto:admin@example.org", nil)
	r.svc.now = func() time.Time { return r.now }
	return r
}

func (r *rig) device(user, name, prefs string, withText bool) *store.PushSub {
	b := newBrowser(r.t)
	r.br[name] = b
	s := &store.PushSub{ID: int64(len(r.db.subs[user]) + 1 + len(r.br)*100), UserID: user, Endpoint: r.ps.endpoint(name),
		P256dh: b.p256dh(), Auth: b.authKey(), Prefs: prefs, IncludeText: withText}
	r.db.subs[user] = append(r.db.subs[user], s)
	return s
}

func (r *rig) event(dm, mention bool, window, text string) bnc.PushEvent {
	return bnc.PushEvent{UserID: "u1", NetworkID: "n1", NetworkName: "Libera", Window: window, Nick: "bob", Text: text, DM: dm, Mention: mention, At: r.now}
}

func (r *rig) deliver(ev bnc.PushEvent) { r.svc.deliverEvent(ev) }

func TestAMentionReachesTheDeviceEncryptedAndSignedWithoutTheText(t *testing.T) {
	r := newRig(t)
	r.device("u1", "phone", `{}`, false)
	r.deliver(r.event(false, true, "#go", "alice the secret plan is on friday"))
	got := r.ps.pushes()
	if len(got) != 1 {
		t.Fatalf("%d pushes, want 1", len(got))
	}
	if strings.Contains(string(got[0].body), "secret") {
		t.Error("message text is readable in what was sent to the push service")
	}
	verifyVAPID(t, got[0].auth, r.svc.keys, r.ps.URL)
	if got[0].ttl == "" || got[0].urgency != "high" {
		t.Errorf("ttl=%q urgency=%q", got[0].ttl, got[0].urgency)
	}
	p := decode(t, r.br["phone"].open(t, got[0].body))
	if p.Kind != "mention" || p.Title != "#go" || p.NetID != "n1" || p.Window != "#go" || p.Tag == "" {
		t.Errorf("payload: %+v", p)
	}
	if strings.Contains(p.Body, "secret") || p.Body != "bob mentioned you" {
		t.Errorf("body without the opt in: %q", p.Body)
	}
}

func TestMessageTextIsIncludedOnlyWhenTheDeviceAsked(t *testing.T) {
	r := newRig(t)
	r.device("u1", "private", `{}`, false)
	r.device("u1", "open", `{}`, true)
	r.deliver(r.event(true, true, "bob", strings.Repeat("hello ", 100)))
	for _, g := range r.ps.pushes() {
		var who string
		if strings.HasSuffix(g.path, "/open") {
			who = "open"
		} else {
			who = "private"
		}
		p := decode(t, r.br[who].open(t, g.body))
		if who == "private" && (strings.Contains(p.Body, "hello") || p.Body != "Sent you a direct message") {
			t.Errorf("private device got %q", p.Body)
		}
		if who == "open" {
			if !strings.HasPrefix(p.Body, "hello hello") || len([]rune(p.Body)) > maxPayloadText+1 {
				t.Errorf("open device got %d characters: %q", len([]rune(p.Body)), p.Body)
			}
		}
	}
	if len(r.ps.pushes()) != 2 {
		t.Errorf("%d pushes, want 2", len(r.ps.pushes()))
	}
}

func TestEachDevicesOwnSettingsDecide(t *testing.T) {
	r := newRig(t)
	r.device("u1", "all", `{}`, false)
	r.device("u1", "dnd", `{"dndUntil":`+itoa(r.now.Add(time.Hour).UnixMilli())+`}`, false)
	r.device("u1", "quiet", `{"quiet":{"enabled":true,"start":"09:00","end":"17:00"},"tz":"UTC"}`, false)
	r.device("u1", "muted", `{"muted":{"n1":["#go"]}}`, false)
	r.device("u1", "nomentions", `{"mentions":false}`, false)
	r.device("u1", "off", `{"levels":{"n1::#go":"none"}}`, false)
	r.deliver(r.event(false, true, "#go", "alice hi"))
	reached := map[string]bool{}
	for _, g := range r.ps.pushes() {
		reached[g.path[strings.LastIndex(g.path, "/")+1:]] = true
	}
	if !reached["all"] {
		t.Error("the device with default settings was not told")
	}
	for _, name := range []string{"dnd", "quiet", "muted", "nomentions", "off"} {
		if reached[name] {
			t.Errorf("%s was told although its settings say not to", name)
		}
	}
}

func TestDirectMessagesFollowTheirOwnSwitch(t *testing.T) {
	r := newRig(t)
	r.device("u1", "on", `{}`, false)
	r.device("u1", "dmsoff", `{"dms":false}`, false)
	r.device("u1", "mentionsoff", `{"mentions":false}`, false)
	r.deliver(r.event(true, true, "bob", "hi"))
	reached := map[string]bool{}
	for _, g := range r.ps.pushes() {
		reached[g.path[strings.LastIndex(g.path, "/")+1:]] = true
	}
	if !reached["on"] || !reached["mentionsoff"] || reached["dmsoff"] {
		t.Errorf("reached: %v", reached)
	}
}

func TestQuietHoursUseTheDevicesTimeZoneAndCrossMidnight(t *testing.T) {
	p := ParsePrefs(`{"quiet":{"enabled":true,"start":"22:00","end":"07:00"},"tz":"America/Chicago"}`)
	// 03:00 UTC on Dec 6 is 21:00 in Chicago (CST): not quiet. 05:00 UTC is 23:00: quiet. 14:00 UTC is 08:00: not quiet.
	for _, c := range []struct {
		utc   string
		quiet bool
	}{{"2026-12-06T03:00:00Z", false}, {"2026-12-06T05:00:00Z", true}, {"2026-12-06T12:59:00Z", true}, {"2026-12-06T13:00:00Z", false}, {"2026-12-06T14:00:00Z", false}} {
		tm, _ := time.Parse(time.RFC3339, c.utc)
		if got := p.QuietNow(tm); got != c.quiet {
			t.Errorf("%s: quiet=%v, want %v", c.utc, got, c.quiet)
		}
	}
	for _, bad := range []string{`{"quiet":{"enabled":true,"start":"25:00","end":"07:00"}}`, `{"quiet":{"enabled":true,"start":"22:00","end":"22:00"}}`, `{"quiet":{"enabled":true,"start":"x","end":"07:00"}}`, `not json`, `{"tz":"Not/AZone","quiet":{"enabled":false}}`} {
		if ParsePrefs(bad).QuietNow(time.Now()) {
			t.Errorf("%s: treated as quiet", bad)
		}
	}
}

func TestGoneDevicesAreRemovedAndFailingOnesAreCountedThenDropped(t *testing.T) {
	r := newRig(t)
	gone := r.device("u1", "gone", `{}`, false)
	r.ps.status["/push/gone"] = 410
	r.deliver(r.event(true, true, "bob", "hi"))
	if len(r.db.UserPushSubsOK("u1")) != 0 || len(r.db.deleted) != 1 || r.db.deleted[0] != gone.ID {
		t.Errorf("a device the push service says is gone was kept (deleted=%v)", r.db.deleted)
	}

	r2 := newRig(t)
	flaky := r2.device("u1", "flaky", `{}`, false)
	r2.ps.status["/push/flaky"] = 503
	for i := 0; i < maxFailures-1; i++ {
		r2.now = r2.now.Add(time.Minute)
		r2.deliver(r2.event(true, true, "bob", "hi"))
	}
	if len(r2.db.UserPushSubsOK("u1")) != 1 || r2.db.failures[flaky.ID] != maxFailures-1 {
		t.Errorf("failures=%d, kept=%d", r2.db.failures[flaky.ID], len(r2.db.UserPushSubsOK("u1")))
	}
	r2.now = r2.now.Add(time.Minute)
	r2.deliver(r2.event(true, true, "bob", "hi"))
	if len(r2.db.UserPushSubsOK("u1")) != 0 {
		t.Error("a device that kept failing was not dropped")
	}

	// A good send clears the count.
	r3 := newRig(t)
	ok := r3.device("u1", "ok", `{}`, false)
	r3.db.failures[ok.ID] = 5
	r3.deliver(r3.event(true, true, "bob", "hi"))
	if r3.db.failures[ok.ID] != 0 {
		t.Error("a successful push did not reset the failure count")
	}
}

func (m *memStore) UserPushSubsOK(u string) []*store.PushSub { s, _ := m.UserPushSubs(u); return s }

func TestPushesToTheSameWindowArePaced(t *testing.T) {
	r := newRig(t)
	r.device("u1", "phone", `{}`, false)
	for i := 0; i < 5; i++ {
		r.deliver(r.event(false, true, "#go", "alice"))
	}
	if n := len(r.ps.pushes()); n != 1 {
		t.Errorf("%d pushes in a burst, want 1", n)
	}
	r.deliver(r.event(false, true, "#other", "alice")) // another window is not held back
	if n := len(r.ps.pushes()); n != 2 {
		t.Errorf("%d pushes, want 2", n)
	}
	r.now = r.now.Add(11 * time.Second)
	r.deliver(r.event(false, true, "#go", "alice"))
	if n := len(r.ps.pushes()); n != 3 {
		t.Errorf("%d pushes after the pause, want 3", n)
	}
}

func TestOtherPeoplesDevicesAndSwitchedOffAccountsGetNothing(t *testing.T) {
	r := newRig(t)
	r.device("u2", "theirs", `{}`, false)
	r.deliver(r.event(true, true, "bob", "hi"))
	if len(r.ps.pushes()) != 0 {
		t.Error("another person's device was told")
	}
	r.device("u1", "mine", `{}`, false)
	r.svc.disabled = func(u string) bool { return u == "u1" }
	r.deliver(r.event(true, true, "bob", "hi"))
	if len(r.ps.pushes()) != 0 {
		t.Error("a switched off account was pushed to")
	}
}

func TestRemindersRespectPausesButNotWindowLevels(t *testing.T) {
	r := newRig(t)
	r.device("u1", "phone", `{"levels":{"n1::#go":"none"}}`, false)
	if !r.svc.Reminder("u1", "n1", "#go", "bob", "pay the invoice") {
		t.Fatal("a reminder was not delivered")
	}
	g := r.ps.pushes()[0]
	p := decode(t, r.br["phone"].open(t, g.body))
	if p.Kind != "reminder" || strings.Contains(p.Body, "invoice") {
		t.Errorf("payload: %+v", p)
	}
	r2 := newRig(t)
	r2.device("u1", "paused", `{"dndUntil":`+itoa(r2.now.Add(time.Hour).UnixMilli())+`}`, true)
	if r2.svc.Reminder("u1", "n1", "#go", "bob", "x") || len(r2.ps.pushes()) != 0 {
		t.Error("a reminder was pushed during do not disturb")
	}
	if newRig(t).svc.Reminder("u1", "n1", "#go", "bob", "x") {
		t.Error("a reminder reported delivery with no devices")
	}
}

func TestTestPushIgnoresSettingsAndReportsWhatHappened(t *testing.T) {
	r := newRig(t)
	sub := r.device("u1", "phone", `{"dndUntil":`+itoa(r.now.Add(time.Hour).UnixMilli())+`}`, false)
	if err := r.svc.Test(sub); err != nil {
		t.Fatal(err)
	}
	p := decode(t, r.br["phone"].open(t, r.ps.pushes()[0].body))
	if p.Kind != "test" {
		t.Errorf("payload: %+v", p)
	}
	r.ps.status["/push/phone"] = 410
	if err := r.svc.Test(sub); err != ErrGone {
		t.Errorf("a gone device: %v", err)
	}
	r.ps.status["/push/phone2"] = 500
	sub2 := r.device("u1", "phone2", `{}`, false)
	if err := r.svc.Test(sub2); err == nil || !strings.Contains(err.Error(), "500") {
		t.Errorf("a failing push service: %v", err)
	}
}

func TestEndpointsMustBeHTTPS(t *testing.T) {
	for _, bad := range []string{"", "http://push.example.com/x", "ftp://x/y", "https://", "https://user:pw@push.example.com/x", "javascript:alert(1)", "https://" + strings.Repeat("a", 3000)} {
		if ValidEndpoint(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
	if !ValidEndpoint("https://fcm.googleapis.com/fcm/send/abc") {
		t.Error("a normal endpoint was refused")
	}
	r := newRig(t)
	sub := r.device("u1", "x", `{}`, false)
	sub.Endpoint = "http://" + strings.TrimPrefix(r.ps.URL, "https://") + "/push/x"
	if err := r.svc.Test(sub); err != ErrGone || len(r.ps.pushes()) != 0 {
		t.Errorf("a plain http endpoint was contacted (%v, %d)", err, len(r.ps.pushes()))
	}
}

func TestKeysAreMadeOnceKeptPrivateAndReused(t *testing.T) {
	dir := t.TempDir()
	a, err := LoadOrCreateKeys(dir)
	if err != nil {
		t.Fatal(err)
	}
	b, err := LoadOrCreateKeys(dir)
	if err != nil || *a != *b {
		t.Fatalf("keys changed between loads: %v", err)
	}
	st, err := os.Stat(filepath.Join(dir, "vapid.json"))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("key file: %v %v", st, err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".vapid-*")); len(left) != 0 {
		t.Errorf("temp files left behind: %v", left)
	}
	os.WriteFile(filepath.Join(dir, "vapid.json"), []byte("garbage"), 0o600)
	if _, err := LoadOrCreateKeys(dir); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Errorf("a damaged key file: %v", err)
	}
	if _, err := LoadOrCreateKeys("/proc/definitely/not/writable"); err == nil {
		t.Error("an unwritable directory was accepted")
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

// The push address is chosen by whoever registers the device, so the server
// must never be talked into contacting something inside its own network.
func TestTheRealClientNeverContactsInternalAddresses(t *testing.T) {
	r := newRig(t)
	r.svc.client = preview.SafeClient(5 * time.Second) // what the server uses
	sub := r.device("u1", "inside", `{}`, false)       // an https server on 127.0.0.1
	err := r.svc.Test(sub)
	if err == nil {
		t.Fatal("a push to a loopback address was sent")
	}
	if len(r.ps.pushes()) != 0 {
		t.Errorf("the internal server received %d requests", len(r.ps.pushes()))
	}
	for _, internal := range []string{"https://127.0.0.1/x", "https://10.0.0.5/x", "https://192.168.1.1/x", "https://169.254.169.254/latest/meta-data", "https://[::1]/x", "https://localhost/x", "https://127.0.0.1:8080/x"} {
		sub.Endpoint = internal
		if err := r.svc.Test(sub); err == nil || err == ErrGone {
			t.Errorf("%s: %v, want a refusal to connect", internal, err)
		}
	}
}
