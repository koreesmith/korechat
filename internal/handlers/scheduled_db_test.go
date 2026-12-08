package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

func TestScheduledMessagesThroughTheAPI(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	an, _ := db.CreateNetwork(alice.ID, &networks.Network{Name: "a", Host: "h", Port: 6667, Nick: "alice"})
	bn, _ := db.CreateNetwork(bob.ID, &networks.Network{Name: "b", Host: "h", Port: 6667, Nick: "bob"})
	a := &API{store: db}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/scheduled", a.ScheduledList)
		r.Post("/scheduled", a.ScheduledCreate)
		r.Put("/scheduled/settings", a.SchedulePolicyPut)
		r.Put("/scheduled/{id}", a.ScheduledUpdate)
		r.Post("/scheduled/{id}/send", a.ScheduledSendNow)
		r.Delete("/scheduled/{id}", a.ScheduledDelete)
	})
	do := func(method, path string, body interface{}, uid, name string) (int, map[string]interface{}) {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(b))
		req.AddCookie(cookieFor(t, uid, name))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	due := time.Now().Add(2 * time.Hour).UTC()
	body := func(net, text string) map[string]interface{} {
		return map[string]interface{}{"network_id": net, "target": "#go", "text": text, "due_at": due, "tz": "America/Chicago"}
	}

	code, m := do("POST", "/scheduled", body(an.ID, "hello later"), alice.ID, "alice")
	if code != 201 || m["status"] != "waiting" {
		t.Fatalf("create: %d %v", code, m)
	}
	id := fmt.Sprint(int64(m["id"].(float64)))

	// a network that is not theirs
	if code, _ := do("POST", "/scheduled", body(bn.ID, "sneaky"), alice.ID, "alice"); code != 404 {
		t.Errorf("another person's network: %d, want 404", code)
	}
	// refused input
	if code, v := do("POST", "/scheduled", body(an.ID, "/quit"), alice.ID, "alice"); code != 400 {
		t.Errorf("a slash command: %d %v", code, v)
	}

	// listing: own only, with the settings and limits
	code, l := do("GET", "/scheduled", nil, alice.ID, "alice")
	if msgs, _ := l["messages"].([]interface{}); code != 200 || len(msgs) != 1 || l["late_policy"] != "flag" || l["max"] != float64(store.MaxScheduledPerUser) {
		t.Errorf("list: %d %v", code, l)
	}
	if _, l := do("GET", "/scheduled", nil, bob.ID, "bob"); len(l["messages"].([]interface{})) != 0 {
		t.Errorf("bob sees alice's messages: %v", l)
	}

	// someone else cannot change, send or cancel it
	if code, _ := do("PUT", "/scheduled/"+id, body(an.ID, "hijack"), bob.ID, "bob"); code != 404 {
		t.Errorf("bob edits: %d", code)
	}
	if code, _ := do("POST", "/scheduled/"+id+"/send", nil, bob.ID, "bob"); code != 404 {
		t.Errorf("bob sends: %d", code)
	}
	if code, _ := do("DELETE", "/scheduled/"+id, nil, bob.ID, "bob"); code != 404 {
		t.Errorf("bob cancels: %d", code)
	}

	// edit: the text and time change, the network and target stay
	code, e := do("PUT", "/scheduled/"+id, map[string]interface{}{"network_id": bn.ID, "target": "#elsewhere", "text": "edited", "due_at": due.Add(time.Hour)}, alice.ID, "alice")
	if code != 200 || e["text"] != "edited" || e["network_id"] != an.ID || e["target"] != "#go" {
		t.Errorf("edit: %d %v", code, e)
	}

	// send now makes it due
	if code, _ := do("POST", "/scheduled/"+id+"/send", nil, alice.ID, "alice"); code != 200 {
		t.Errorf("send now: %d", code)
	}
	due2, _ := db.DueScheduled(time.Now().Add(time.Second), 10)
	if len(due2) != 1 || due2[0].Text != "edited" {
		t.Errorf("due after send now: %v", due2)
	}

	// the setting
	if code, _ := do("PUT", "/scheduled/settings", map[string]string{"late_policy": "send"}, alice.ID, "alice"); code != 200 {
		t.Errorf("setting: %d", code)
	}
	if code, _ := do("PUT", "/scheduled/settings", map[string]string{"late_policy": "whenever"}, alice.ID, "alice"); code != 400 {
		t.Errorf("bad setting: %d", code)
	}
	if _, l := do("GET", "/scheduled", nil, alice.ID, "alice"); l["late_policy"] != "send" {
		t.Errorf("policy not kept: %v", l)
	}

	// cancel
	if code, _ := do("DELETE", "/scheduled/"+id, nil, alice.ID, "alice"); code != 200 {
		t.Errorf("cancel: %d", code)
	}
	if code, _ := do("DELETE", "/scheduled/"+id, nil, alice.ID, "alice"); code != 404 {
		t.Errorf("cancel twice: %d", code)
	}
	_ = http.StatusOK
}

func TestScheduleLimitIsReportedClearly(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	an, _ := db.CreateNetwork(alice.ID, &networks.Network{Name: "a", Host: "h", Port: 6667, Nick: "alice"})
	a := &API{store: db}
	for i := 0; i < store.MaxScheduledPerUser; i++ {
		db.CreateScheduled(&store.Scheduled{UserID: alice.ID, NetworkID: an.ID, Target: "#go", Text: "x", DueAt: time.Now().Add(time.Hour)})
	}
	b, _ := json.Marshal(map[string]interface{}{"network_id": an.ID, "target": "#go", "text": "one more", "due_at": time.Now().Add(time.Hour)})
	req := httptest.NewRequest("POST", "/scheduled", bytes.NewReader(b))
	req.AddCookie(cookieFor(t, alice.ID, "alice"))
	w := httptest.NewRecorder()
	r := chi.NewRouter()
	r.Group(func(r chi.Router) { r.Use(auth.Middleware(histSecret, nil)); r.Post("/scheduled", a.ScheduledCreate) })
	r.ServeHTTP(w, req)
	if w.Code != http.StatusConflict {
		t.Errorf("over the limit: %d %s", w.Code, w.Body)
	}
}
