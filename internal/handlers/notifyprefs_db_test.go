package handlers

import (
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/koree/korechat/internal/bnc"
)

func TestNotifySettingsFollowThePersonAndStayTheirOwn(t *testing.T) {
	f := newPushFixture(t, true)
	if code, v := f.do("GET", "/prefs", nil, f.alice); code != 200 || v["found"] != false {
		t.Fatalf("before saving: %d %v", code, v)
	}
	prefs := map[string]interface{}{"netLevels": map[string]string{"n1": "all"}, "keywords": []string{"deploy"}}
	if code, v := f.do("PUT", "/prefs", map[string]interface{}{"prefs": prefs}, f.alice); code != 200 {
		t.Fatalf("save: %d %v", code, v)
	}
	code, v := f.do("GET", "/prefs", nil, f.alice)
	got, _ := v["prefs"].(map[string]interface{})
	if code != 200 || v["found"] != true || got == nil || got["keywords"] == nil {
		t.Fatalf("read back: %d %v", code, v)
	}
	// another person sees none of it, and saving theirs leaves alice's alone
	if _, v := f.do("GET", "/prefs", nil, f.bob); v["found"] != false {
		t.Errorf("bob sees alice's settings: %v", v)
	}
	f.do("PUT", "/prefs", map[string]interface{}{"prefs": map[string]interface{}{"keywords": []string{"bob"}}}, f.bob)
	_, v = f.do("GET", "/prefs", nil, f.alice)
	if kw := v["prefs"].(map[string]interface{})["keywords"].([]interface{}); len(kw) != 1 || kw[0] != "deploy" {
		t.Errorf("alice's keywords changed: %v", kw)
	}
	// saving again replaces
	f.do("PUT", "/prefs", map[string]interface{}{"prefs": map[string]interface{}{"keywords": []string{"one", "two"}}}, f.alice)
	_, v = f.do("GET", "/prefs", nil, f.alice)
	if kw := v["prefs"].(map[string]interface{})["keywords"].([]interface{}); len(kw) != 2 {
		t.Errorf("not replaced: %v", kw)
	}
}

func TestNotifySettingsRejectBadInput(t *testing.T) {
	f := newPushFixture(t, true)
	for name, body := range map[string]interface{}{
		"missing":   map[string]interface{}{},
		"null":      map[string]interface{}{"prefs": nil},
		"a list":    map[string]interface{}{"prefs": []string{"x"}},
		"a string":  map[string]interface{}{"prefs": "x"},
		"too large": map[string]interface{}{"prefs": map[string]string{"k": strings.Repeat("x", 40<<10)}},
	} {
		if code, _ := f.do("PUT", "/prefs", body, f.alice); code != 400 {
			t.Errorf("%s: %d, want 400", name, code)
		}
	}
	if _, v := f.do("GET", "/prefs", nil, f.alice); v["found"] != false {
		t.Errorf("a rejected save stored something: %v", v)
	}
}

// The push decision for a message, from settings stored in Postgres.
func TestPushDecisionUsesTheSavedSettingsOnEveryDevice(t *testing.T) {
	f := newPushFixture(t, true)
	// two devices, each with its own old copy that would let everything through
	for _, n := range []string{"phone", "laptop"} {
		if code, v := f.do("PUT", "/sub", f.sub(n), f.alice); code != 200 {
			t.Fatalf("subscribe %s: %d %v", n, code, v)
		}
	}
	// Each step uses its own window: the service paces pushes per device and
	// window, so a second line in the same window would be held back.
	send := func(ev bnc.PushEvent) int {
		before := atomic.LoadInt64(&f.hits)
		f.a.push.Handle(ev)
		deadline := time.Now().Add(1500 * time.Millisecond)
		for time.Now().Before(deadline) && atomic.LoadInt64(&f.hits) == before {
			time.Sleep(20 * time.Millisecond)
		}
		time.Sleep(150 * time.Millisecond) // let a second device's push land too
		return int(atomic.LoadInt64(&f.hits) - before)
	}
	ev := func(window, text string, mention bool) bnc.PushEvent {
		return bnc.PushEvent{UserID: f.alice.ID, NetworkID: "n1", NetworkName: "Libera", Window: window, Nick: "bob", Text: text, Mention: mention, At: time.Now()}
	}
	// no saved settings: the devices' own copies rule, as before this feature
	if n := send(ev("#go", "hello all", false)); n != 0 {
		t.Errorf("an ordinary channel line pushed %d times, want 0", n)
	}
	if n := send(ev("#a", "hey alice", true)); n != 2 {
		t.Errorf("a mention pushed %d times, want 2 (both devices)", n)
	}
	// saved settings: a keyword, and the network muted except what we ask for
	f.do("PUT", "/prefs", map[string]interface{}{"prefs": map[string]interface{}{
		"keywords": []string{"deploy"}, "netLevels": map[string]string{"n1": "mentions"},
		"levels": map[string]string{"n1::#quiet": "none"},
	}}, f.alice)
	if n := send(ev("#b", "starting the deploy", false)); n != 2 {
		t.Errorf("a keyword pushed %d times, want 2", n)
	}
	if n := send(ev("#c", "nothing here", false)); n != 0 {
		t.Errorf("a plain line pushed %d times, want 0", n)
	}
	if n := send(ev("#quiet", "hey alice", true)); n != 0 {
		t.Errorf("a window set to nothing pushed %d times, want 0", n)
	}
	// another person's settings never apply to alice
	f.do("PUT", "/prefs", map[string]interface{}{"prefs": map[string]interface{}{"levels": map[string]string{"n1::#d": "none"}}}, f.bob)
	if n := send(ev("#d", "starting the deploy", false)); n != 2 {
		t.Errorf("bob's settings changed alice's pushes: %d", n)
	}
}
