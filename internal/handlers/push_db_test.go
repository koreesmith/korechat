package handlers

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/push"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

type pushFixture struct {
	t            *testing.T
	a            *API
	db           *store.DB
	router       http.Handler
	alice        *users.User
	bob          *users.User
	hits         int64 // read with atomic.LoadInt64 while pushes are in flight
	endpointBase string
	status       int
}

func newPushFixture(t *testing.T, withPush bool) *pushFixture {
	t.Helper()
	db := testdb.New(t)
	f := &pushFixture{t: t, db: db, status: 201}
	f.a = &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute), recheckKick: make(chan struct{}, 1)}
	push1 := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { atomic.AddInt64(&f.hits, 1); w.WriteHeader(f.status) }))
	t.Cleanup(push1.Close)
	f.endpointBase = push1.URL
	if withPush {
		keys, err := push.LoadOrCreateKeys(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		f.a.SetPush(push.New(db, keys, push1.Client(), "mailto:admin@example.org", nil))
	}
	f.alice, _ = db.CreateUser(&users.User{Username: "alice", PasswordHash: "x"})
	f.bob, _ = db.CreateUser(&users.User{Username: "bob", PasswordHash: "x"})
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/config", f.a.PushConfig)
		r.Put("/sub", f.a.PushSubscribe)
		r.Delete("/sub", f.a.PushUnsubscribe)
		r.Post("/test", f.a.PushTest)
		r.Get("/prefs", f.a.NotifyPrefsGet)
		r.Put("/prefs", f.a.NotifyPrefsPut)
	})
	f.router = r
	return f
}

func (f *pushFixture) do(method, path string, body interface{}, as *users.User) (int, map[string]interface{}) {
	f.t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	issue := httptest.NewRecorder()
	if err := auth.IssueToken(issue, httptest.NewRequest("GET", "/", nil), histSecret, as.ID, as.Username, as.Username, string(as.Role)); err != nil {
		f.t.Fatal(err)
	}
	req.AddCookie(issue.Result().Cookies()[0])
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	var out map[string]interface{}
	json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func (f *pushFixture) sub(name string) map[string]interface{} {
	k, _ := ecdh.P256().GenerateKey(rand.Reader)
	auth := make([]byte, 16)
	rand.Read(auth)
	return map[string]interface{}{
		"endpoint": f.endpointBase + "/push/" + name,
		"keys": map[string]string{
			"p256dh": base64.RawURLEncoding.EncodeToString(k.PublicKey().Bytes()),
			"auth":   base64.RawURLEncoding.EncodeToString(auth),
		},
		"prefs": map[string]interface{}{"mentions": true, "tz": "UTC"}, "include_text": false, "label": "Firefox on Linux",
	}
}

func TestPushIsOffWhenTheServerHasNoKeys(t *testing.T) {
	f := newPushFixture(t, false)
	if code, v := f.do("GET", "/config", nil, f.alice); code != 200 || v["enabled"] != false {
		t.Errorf("config: %d %v", code, v)
	}
	if code, _ := f.do("PUT", "/sub", f.sub("a"), f.alice); code != 503 {
		t.Errorf("subscribing with push off = %d, want 503", code)
	}
	if code, _ := f.do("POST", "/test", map[string]string{"endpoint": "https://x"}, f.alice); code != 503 {
		t.Errorf("testing with push off = %d, want 503", code)
	}
}

func TestSubscribingStoringChangingAndRemovingADevice(t *testing.T) {
	f := newPushFixture(t, true)
	code, cfg := f.do("GET", "/config", nil, f.alice)
	if code != 200 || cfg["enabled"] != true || len(cfg["public_key"].(string)) < 80 {
		t.Fatalf("config: %d %v", code, cfg)
	}
	if strings.Contains(toJSON(cfg), "private") {
		t.Error("the config mentions a private key")
	}

	s := f.sub("phone")
	if code, v := f.do("PUT", "/sub", s, f.alice); code != 200 || v["ok"] != true {
		t.Fatalf("subscribe: %d %v", code, v)
	}
	subs, _ := f.db.UserPushSubs(f.alice.ID)
	if len(subs) != 1 || subs[0].Label != "Firefox on Linux" || !strings.Contains(subs[0].Prefs, `"tz":"UTC"`) {
		t.Fatalf("stored: %+v", subs)
	}

	// The page sends the settings again when they change: same device, new settings.
	s["prefs"] = map[string]interface{}{"mentions": false}
	s["include_text"] = true
	f.do("PUT", "/sub", s, f.alice)
	subs, _ = f.db.UserPushSubs(f.alice.ID)
	if len(subs) != 1 || !subs[0].IncludeText || !strings.Contains(subs[0].Prefs, `"mentions":false`) {
		t.Errorf("update: %+v", subs)
	}

	// Another person signing in on the same browser takes the device over.
	f.do("PUT", "/sub", s, f.bob)
	if a, _ := f.db.UserPushSubs(f.alice.ID); len(a) != 0 {
		t.Error("the first person still has a device that now belongs to someone else")
	}
	if b, _ := f.db.UserPushSubs(f.bob.ID); len(b) != 1 {
		t.Error("the second person did not get the device")
	}
	// ...and the first person cannot remove or test the second person's device.
	if code, _ := f.do("DELETE", "/sub", map[string]string{"endpoint": s["endpoint"].(string)}, f.alice); code != 200 {
		t.Errorf("delete = %d", code)
	}
	if b, _ := f.db.UserPushSubs(f.bob.ID); len(b) != 1 {
		t.Error("someone removed another person's device")
	}
	if code, _ := f.do("POST", "/test", map[string]string{"endpoint": s["endpoint"].(string)}, f.alice); code != 404 {
		t.Errorf("testing someone else's device = %d, want 404", code)
	}
	if atomic.LoadInt64(&f.hits) != 0 {
		t.Errorf("%d requests reached the push service", f.hits)
	}

	// Signing out removes it.
	if code, _ := f.do("DELETE", "/sub", map[string]string{"endpoint": s["endpoint"].(string)}, f.bob); code != 200 {
		t.Errorf("delete = %d", code)
	}
	if b, _ := f.db.UserPushSubs(f.bob.ID); len(b) != 0 {
		t.Error("the device is still registered after removing it")
	}
}

func toJSON(v interface{}) string { b, _ := json.Marshal(v); return string(b) }

func TestBadSubscriptionsAreRefused(t *testing.T) {
	f := newPushFixture(t, true)
	mut := func(name string, change func(m map[string]interface{})) {
		m := f.sub("x")
		change(m)
		if code, _ := f.do("PUT", "/sub", m, f.alice); code != 400 {
			t.Errorf("%s = %d, want 400", name, code)
		}
	}
	mut("a plain http address", func(m map[string]interface{}) { m["endpoint"] = "http://push.example.com/x" })
	mut("no address", func(m map[string]interface{}) { m["endpoint"] = "" })
	mut("a javascript address", func(m map[string]interface{}) { m["endpoint"] = "javascript:alert(1)" })
	mut("an address with a password", func(m map[string]interface{}) { m["endpoint"] = "https://u:p@push.example.com/x" })
	mut("a short device key", func(m map[string]interface{}) {
		m["keys"] = map[string]string{"p256dh": "AAAA", "auth": "AAAAAAAAAAAAAAAAAAAAAA"}
	})
	mut("a short secret", func(m map[string]interface{}) {
		k := m["keys"].(map[string]string)
		m["keys"] = map[string]string{"p256dh": k["p256dh"], "auth": "AAAA"}
	})
	mut("settings that are not an object", func(m map[string]interface{}) { m["prefs"] = []int{1} })
	mut("huge settings", func(m map[string]interface{}) { m["prefs"] = map[string]string{"x": strings.Repeat("a", 20000)} })
	if subs, _ := f.db.UserPushSubs(f.alice.ID); len(subs) != 0 {
		t.Error("a refused subscription was stored")
	}
	if code, _ := f.do("PUT", "/sub", map[string]interface{}{}, f.alice); code != 400 {
		t.Errorf("an empty request = %d", code)
	}
}

func TestOnlyTenDevicesAreKeptPerPerson(t *testing.T) {
	f := newPushFixture(t, true)
	for i := 0; i < store.MaxPushSubsPerUser+3; i++ {
		if code, _ := f.do("PUT", "/sub", f.sub("d"+string(rune('a'+i))), f.alice); code != 200 {
			t.Fatalf("device %d: %d", i, code)
		}
	}
	subs, _ := f.db.UserPushSubs(f.alice.ID)
	if len(subs) != store.MaxPushSubsPerUser {
		t.Fatalf("%d devices kept, want %d", len(subs), store.MaxPushSubsPerUser)
	}
	if !strings.HasSuffix(subs[len(subs)-1].Endpoint, "/dm") {
		t.Errorf("the newest device is not kept: %s", subs[len(subs)-1].Endpoint)
	}
}

func TestTestButtonReportsWhatThePushServiceSaid(t *testing.T) {
	f := newPushFixture(t, true)
	s := f.sub("phone")
	f.do("PUT", "/sub", s, f.alice)
	ep := map[string]string{"endpoint": s["endpoint"].(string)}

	if code, v := f.do("POST", "/test", ep, f.alice); code != 200 || v["ok"] != true || atomic.LoadInt64(&f.hits) != 1 {
		t.Fatalf("test: %d %v (hits %d)", code, v, f.hits)
	}
	if code, _ := f.do("POST", "/test", ep, f.alice); code != 429 {
		t.Errorf("a second test at once = %d, want 429", code)
	}
	f.a.pushTests = pushLimiter{}

	f.status = 410
	code, v := f.do("POST", "/test", ep, f.alice)
	if code != 200 || v["ok"] != false || v["gone"] != true {
		t.Errorf("a gone device: %d %v", code, v)
	}
	if subs, _ := f.db.UserPushSubs(f.alice.ID); len(subs) != 0 {
		t.Error("a device the push service says is gone is still registered")
	}
}

func TestDeletingAnAccountRemovesItsDevices(t *testing.T) {
	f := newPushFixture(t, true)
	f.do("PUT", "/sub", f.sub("phone"), f.alice)
	if err := f.db.DeleteUser(f.alice.ID); err != nil {
		t.Fatal(err)
	}
	if subs, _ := f.db.UserPushSubs(f.alice.ID); len(subs) != 0 {
		t.Error("a deleted account's devices are still registered")
	}
	var n int
	f.db.RawDB().QueryRow(`SELECT COUNT(*) FROM push_subscriptions`).Scan(&n)
	if n != 0 {
		t.Errorf("%d rows left", n)
	}
}
