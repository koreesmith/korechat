package handlers

import (
	"encoding/json"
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
		r.Use(auth.Middleware(histSecret))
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
