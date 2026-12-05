package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/testdb"
)

func TestReadMarkersCountUnreadAndNeverMoveBack(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	net, err := db.CreateNetwork(alice.ID, &networks.Network{Name: "n", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	lg := logging.New(db.RawDB())
	now := time.Now().UTC()
	stamp := func(secAgo int) string { return now.Add(-time.Duration(secAgo) * time.Second).Format(time.RFC3339Nano) }
	line := func(secAgo int, nick, target, text string) {
		lg.Log(alice.ID, net.ID, "n", "alice", fmt.Sprintf("@msgid=m%d%s;time=%s :%s!x@h PRIVMSG %s :%s", secAgo, nick, stamp(secAgo), nick, target, text))
	}
	line(30, "bob", "#c", "first")
	line(20, "bob", "#c", "hello alice, second")
	line(15, "alice", "#c", "my own reply") // never counts
	line(10, "bob", "#c", "third")
	line(5, "bob", "alice", "a private note") // direct message from bob

	a := &API{store: db, logger: lg}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/unread", a.GetUnread)
		r.Put("/read-markers", a.SetReadMarker)
		r.Post("/read-markers/all", a.MarkAllRead)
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
	unread := func() map[string]logging.UnreadWindow {
		w := do("GET", "/unread", "", ac)
		var res struct {
			Enabled bool                   `json:"enabled"`
			Windows []logging.UnreadWindow `json:"windows"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &res) != nil || !res.Enabled {
			t.Fatalf("GET /unread = %d %s", w.Code, w.Body)
		}
		out := map[string]logging.UnreadWindow{}
		for _, x := range res.Windows {
			out[x.Target] = x
		}
		return out
	}

	u := unread()
	if u["#c"].Count != 3 || u["#c"].Mentions != 1 {
		t.Errorf("#c = %+v, want 3 unread with 1 mention (own line excluded)", u["#c"])
	}
	if u["#c"].Name != "#c" || u["bob"].Name != "bob" {
		t.Errorf("window names = %q and %q", u["#c"].Name, u["bob"].Name)
	}
	if u["bob"].Count != 1 {
		t.Errorf("direct message window = %+v, want 1 unread", u["bob"])
	}
	if u["#c"].FirstCursor == "" {
		t.Error("no cursor for the first unread line")
	}

	body := func(target string, secAgo int) string {
		return fmt.Sprintf(`{"network_id":%q,"target":%q,"time":%q}`, net.ID, target, stamp(secAgo))
	}
	if w := do("PUT", "/read-markers", body("#C", 20), ac); w.Code != http.StatusNoContent {
		t.Fatalf("PUT = %d %s", w.Code, w.Body)
	}
	if got := unread()["#c"].Count; got != 1 {
		t.Errorf("after reading up to the second line: %d unread, want 1", got)
	}
	do("PUT", "/read-markers", body("#c", 30), ac) // an older device reporting late
	if got := unread()["#c"].Count; got != 1 {
		t.Errorf("a marker moved backwards: %d unread, want 1", got)
	}

	if w := do("PUT", "/read-markers", body("#c", 1), bc); w.Code != http.StatusNotFound {
		t.Errorf("another user's PUT = %d, want 404", w.Code)
	}
	if w := do("PUT", "/read-markers", `{}`, ac); w.Code != http.StatusBadRequest {
		t.Errorf("empty PUT = %d, want 400", w.Code)
	}

	if w := do("POST", "/read-markers/all", "", ac); w.Code != http.StatusNoContent {
		t.Fatalf("mark all = %d", w.Code)
	}
	if left := unread(); len(left) != 0 {
		t.Errorf("after mark all read: %+v", left)
	}
	line(-5, "bob", "#c", "after") // stamped after the moment of marking
	if got := unread()["#c"].Count; got != 1 {
		t.Errorf("a new line after mark all: %d unread, want 1", got)
	}
}
