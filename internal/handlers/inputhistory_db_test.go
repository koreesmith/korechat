package handlers

import (
	"encoding/json"
	"fmt"
	"github.com/koree/korechat/internal/logging"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/testdb"
)

const histSecret = "0123456789abcdef0123456789abcdef"

func cookieFor(t *testing.T, id, name string) *http.Cookie {
	t.Helper()
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/", nil)
	if err := auth.IssueToken(w, r, histSecret, id, name, name, "user"); err != nil {
		t.Fatal(err)
	}
	for _, c := range w.Result().Cookies() {
		return c
	}
	t.Fatal("no cookie issued")
	return nil
}

func TestInputHistoryEndpointsAreScopedToTheOwner(t *testing.T) {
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
		r.Get("/networks/{id}/input-history", a.GetInputHistory)
		r.Post("/networks/{id}/input-history", a.AddInputHistory)
	})
	do := func(method, path, body string, c *http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if c != nil {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	ac, bc := cookieFor(t, alice.ID, "alice"), cookieFor(t, bob.ID, "bob")
	url := "/networks/" + net.ID + "/input-history"

	if w := do("POST", url, `{"target":"#Chan","text":"hello"}`, ac); w.Code != http.StatusNoContent {
		t.Fatalf("owner POST = %d %s", w.Code, w.Body)
	}
	do("POST", url, `{"target":"#chan","text":"/msg NickServ identify hunter2"}`, ac)

	w := do("GET", url+"?target=%23chan", "", ac)
	var got []string
	json.Unmarshal(w.Body.Bytes(), &got)
	if w.Code != 200 || len(got) != 1 || got[0] != "hello" {
		t.Errorf("owner GET = %d %v, want [hello] with the credential dropped", w.Code, got)
	}

	if w := do("GET", url+"?target=%23chan", "", bc); w.Code != http.StatusNotFound {
		t.Errorf("another user reading = %d, want 404", w.Code)
	}
	if w := do("POST", url, `{"target":"#chan","text":"planted"}`, bc); w.Code != http.StatusNotFound {
		t.Errorf("another user writing = %d, want 404", w.Code)
	}
	if w := do("GET", url, "", nil); w.Code != http.StatusUnauthorized {
		t.Errorf("no session = %d, want 401", w.Code)
	}
	if w := do("POST", url, `not json`, ac); w.Code != http.StatusBadRequest {
		t.Errorf("bad body = %d, want 400", w.Code)
	}
}

func TestHistoryEndpointPagesAndIsPrivate(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	lg := logging.New(db.RawDB())
	for i := 0; i < 7; i++ {
		lg.Log(alice.ID, "n1", "N", "alice", fmt.Sprintf("@msgid=m%d;time=2026-04-18T10:00:%02dZ :x!x@h PRIVMSG #c :line %d", i, i, i))
	}
	a := &API{store: db, logger: lg}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/history", a.GetHistory)
	})
	get := func(path string, who *http.Cookie) (int, map[string]interface{}) {
		req := httptest.NewRequest("GET", path, nil)
		if who != nil {
			req.AddCookie(who)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	ac, bc := cookieFor(t, alice.ID, "alice"), cookieFor(t, bob.ID, "bob")

	code, page := get("/history?network_id=n1&channel=%23c&limit=3", ac)
	ents := page["entries"].([]interface{})
	if code != 200 || len(ents) != 3 || page["has_older"] != true || ents[2].(map[string]interface{})["text"] != "line 6" {
		t.Fatalf("latest page: %d %v", code, page)
	}
	_, older := get("/history?network_id=n1&channel=%23c&limit=3&before="+page["older_cursor"].(string), ac)
	if e := older["entries"].([]interface{}); len(e) != 3 || e[2].(map[string]interface{})["text"] != "line 3" {
		t.Errorf("older page: %v", older)
	}
	_, around := get("/history?network_id=n1&channel=%23c&limit=4&around_msgid=m3", ac)
	if len(around["entries"].([]interface{})) != 4 {
		t.Errorf("around: %v", around)
	}
	if code, _ := get("/history?network_id=n1&channel=%23c&around_msgid=nope", ac); code != 404 {
		t.Errorf("unknown msgid = %d, want 404", code)
	}
	if code, _ := get("/history?network_id=n1&channel=%23c&before=junk", ac); code != 400 {
		t.Errorf("bad cursor = %d, want 400", code)
	}
	if code, _ := get("/history?channel=%23c", ac); code != 400 {
		t.Errorf("missing network = %d, want 400", code)
	}
	if _, theirs := get("/history?network_id=n1&channel=%23c", bc); len(theirs["entries"].([]interface{})) != 0 {
		t.Error("another user read this history")
	}
	if code, _ := get("/history?network_id=n1&channel=%23c", nil); code != 401 {
		t.Errorf("no session = %d, want 401", code)
	}
}
