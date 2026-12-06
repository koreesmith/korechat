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
	"github.com/koree/korechat/internal/reminders"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

func TestSavedItemsAndReminders(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	net, err := db.CreateNetwork(alice.ID, &networks.Network{Name: "n", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	a := &API{store: db}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/saved", a.GetSaved)
		r.Post("/saved", a.SaveItem)
		r.Delete("/saved/{id}", a.DeleteSaved)
	})
	ac, bc := cookieFor(t, alice.ID, "alice"), cookieFor(t, bob.ID, "bob")
	do := func(method, path string, body interface{}, c *http.Cookie) *httptest.ResponseRecorder {
		var rd *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		} else {
			rd = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rd)
		if c != nil {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	save := func(extra map[string]interface{}) (int, store.SavedItem) {
		body := map[string]interface{}{"network_id": net.ID, "target": "#C", "msgid": "m1", "nick": "bob", "text": "remember this"}
		for k, v := range extra {
			body[k] = v
		}
		w := do("POST", "/saved", body, ac)
		if w.Code != 200 && testing.Verbose() {
			t.Logf("save body: %s", w.Body.String())
		}
		var it store.SavedItem
		json.Unmarshal(w.Body.Bytes(), &it)
		return w.Code, it
	}
	list := func(c *http.Cookie) []store.SavedItem {
		var out []store.SavedItem
		json.Unmarshal(do("GET", "/saved", nil, c).Body.Bytes(), &out)
		return out
	}

	// Save, and saving again does not duplicate.
	code, it := save(nil)
	if code != 200 || it.Target != "#c" || it.RemindAt != nil {
		t.Fatalf("save = %d %+v", code, it)
	}
	save(nil)
	if l := list(ac); len(l) != 1 || l[0].Text != "remember this" {
		t.Fatalf("list = %+v, want one item", l)
	}

	// A reminder in the past or too far ahead is refused; a good one is kept and keeping again leaves it be.
	if c, _ := save(map[string]interface{}{"remind_at": time.Now().Add(-time.Minute)}); c != 400 {
		t.Errorf("past reminder = %d, want 400", c)
	}
	if c, _ := save(map[string]interface{}{"remind_at": time.Now().Add(400 * 24 * time.Hour)}); c != 400 {
		t.Errorf("far reminder = %d, want 400", c)
	}
	at := time.Now().Add(time.Hour).UTC()
	if c, it := save(map[string]interface{}{"remind_at": at}); c != 200 || it.RemindAt == nil {
		t.Fatalf("set reminder = %d %+v", c, it)
	}
	if _, it := save(nil); it.RemindAt == nil {
		t.Error("saving again dropped the reminder")
	}
	if _, it := save(map[string]interface{}{"clear_reminder": true}); it.RemindAt != nil {
		t.Error("the reminder was not cleared")
	}

	// Delivery: due reminders go out once, and wait when nobody is connected.
	save(map[string]interface{}{"remind_at": time.Now().Add(time.Hour)})
	pastNow := time.Now().Add(2 * time.Hour)
	var lines []string
	connected := 0
	notify := func(netID, line string) int { lines = append(lines, netID+" "+line); return connected }
	if n := reminders.Deliver(db, notify, nil, pastNow); n != 0 {
		t.Errorf("delivered %d with nobody connected", n)
	}
	connected = 1
	if n := reminders.Deliver(db, notify, nil, pastNow); n != 1 {
		t.Fatalf("delivered %d, want 1", n)
	}
	if n := reminders.Deliver(db, notify, nil, pastNow); n != 0 {
		t.Errorf("delivered %d again, want a reminder only once", n)
	}
	want := fmt.Sprintf(`%s :*bnc* NOTICE * :reminder:{"id":%d,"msgid":"m1","nick":"bob","target":"#c","text":"remember this"}`, net.ID, it.ID)
	if got := lines[len(lines)-1]; got != want {
		t.Errorf("notice = %s\nwant     %s", got, want)
	}
	if l := list(ac); l[0].RemindedAt == nil {
		t.Error("the reminder is not marked delivered")
	}
	// Setting a new reminder re-arms it.
	save(map[string]interface{}{"remind_at": time.Now().Add(time.Hour)})
	if n := reminders.Deliver(db, notify, nil, pastNow); n != 1 {
		t.Errorf("a new reminder was not delivered: %d", n)
	}

	// With nobody connected, a device that can be pushed to gets it, and the
	// reminder is then done; one that cannot be reached keeps it due.
	save(map[string]interface{}{"remind_at": time.Now().Add(time.Hour)})
	connected = 0
	reachable := false
	var pushedTo []string
	pusher := func(userID string, it *store.SavedItem) bool { pushedTo = append(pushedTo, userID); return reachable }
	if n := reminders.Deliver(db, notify, pusher, pastNow); n != 0 || len(pushedTo) != 1 {
		t.Errorf("an unreachable device: delivered %d, pushed %d", n, len(pushedTo))
	}
	reachable = true
	if n := reminders.Deliver(db, notify, pusher, pastNow); n != 1 {
		t.Errorf("a reachable device: delivered %d, want 1", n)
	}
	if n := reminders.Deliver(db, notify, pusher, pastNow); n != 0 {
		t.Errorf("pushed again: %d", n)
	}
	connected = 1
	save(map[string]interface{}{"remind_at": time.Now().Add(time.Hour)})
	before := len(pushedTo)
	if n := reminders.Deliver(db, notify, pusher, pastNow); n != 1 || len(pushedTo) != before {
		t.Errorf("a page was open but a push was sent as well (%d, %d pushes)", n, len(pushedTo)-before)
	}

	// Privacy and housekeeping.
	if l := list(bc); len(l) != 0 {
		t.Errorf("bob sees alice's items: %+v", l)
	}
	if w := do("DELETE", fmt.Sprintf("/saved/%d", it.ID), nil, bc); w.Code != 404 {
		t.Errorf("bob deleting alice's item = %d, want 404", w.Code)
	}
	if w := do("POST", "/saved", map[string]interface{}{"network_id": net.ID, "target": "#c", "msgid": "x"}, bc); w.Code != 404 {
		t.Errorf("bob saving on alice's network = %d, want 404", w.Code)
	}
	if w := do("POST", "/saved", map[string]interface{}{"network_id": net.ID, "target": "", "msgid": ""}, ac); w.Code != 400 {
		t.Errorf("missing fields = %d, want 400", w.Code)
	}
	if w := do("DELETE", fmt.Sprintf("/saved/%d", it.ID), nil, ac); w.Code != 204 {
		t.Errorf("delete = %d", w.Code)
	}
	if l := list(ac); len(l) != 0 {
		t.Errorf("after delete: %+v", l)
	}
	save(nil)
	if err := db.DeleteNetwork(alice.ID, net.ID); err != nil {
		t.Fatal(err)
	}
	if l := list(ac); len(l) != 0 {
		t.Errorf("saved items outlived their network: %+v", l)
	}
}
