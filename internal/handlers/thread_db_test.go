package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/testdb"
)

func TestRepliesAreStoredAndThreadsFollowTheChain(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	net, err := db.CreateNetwork(alice.ID, &networks.Network{Name: "n", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	lg := logging.New(db.RawDB())
	base := time.Now().UTC().Add(-time.Hour)
	n := 0
	say := func(tags, nick, text string) {
		n++
		at := base.Add(time.Duration(n) * time.Second).Format(time.RFC3339Nano)
		lg.Log(alice.ID, net.ID, "n", "alice", fmt.Sprintf("@%stime=%s :%s!x@h PRIVMSG #c :%s", tags, at, nick, text))
	}
	say("msgid=m1;", "bob", "who has the logs?")
	say("msgid=m2;+draft/reply=m1;", "carol", "I do")
	say("msgid=m3;", "bob", "unrelated")
	say("msgid=m4;+draft/reply=m2;", "bob", "can you send them?")
	say("msgid=m5;+draft/reply=m1;", "dave", "me too")
	say("msgid=m6;+draft/reply=gone;", "bob", "reply to something not saved")

	a := &API{store: db, logger: lg}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/thread", a.GetThread)
	})
	get := func(query string, c *http.Cookie) (int, []logging.Entry) {
		req := httptest.NewRequest("GET", "/thread?"+query, nil)
		if c != nil {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out []logging.Entry
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	ids := func(list []logging.Entry) []string {
		var s []string
		for _, e := range list {
			s = append(s, e.MsgID)
		}
		return s
	}
	ac := cookieFor(t, alice.ID, "alice")

	// From the root, from the middle, and from the deepest reply, the same thread.
	want := []string{"m1", "m2", "m4", "m5"}
	for _, from := range []string{"m1", "m2", "m4", "m5"} {
		code, list := get("network_id="+net.ID+"&msgid="+from, ac)
		if code != 200 || !reflect.DeepEqual(ids(list), want) {
			t.Errorf("thread from %s = %d %v, want %v", from, code, ids(list), want)
		}
	}
	if _, list := get("network_id="+net.ID+"&msgid=m4", ac); list[1].ReplyTo != "m1" || list[2].ReplyTo != "m2" {
		t.Errorf("reply_to not returned: %+v", list)
	}
	if _, list := get("network_id="+net.ID+"&msgid=m3", ac); !reflect.DeepEqual(ids(list), []string{"m3"}) {
		t.Errorf("a message nobody answered = %v", ids(list))
	}
	// A reply whose parent was never saved still has a thread of its own.
	if _, list := get("network_id="+net.ID+"&msgid=m6", ac); !reflect.DeepEqual(ids(list), []string{"m6"}) {
		t.Errorf("orphan reply = %v", ids(list))
	}
	if _, list := get("network_id="+net.ID+"&msgid=nope", ac); len(list) != 0 {
		t.Errorf("unknown message = %v", ids(list))
	}
	bc := cookieFor(t, bob.ID, "bob")
	if code, _ := get("network_id="+net.ID+"&msgid=m1", bc); code != http.StatusNotFound {
		t.Errorf("someone else's network = %d, want 404", code)
	}
	if code, _ := get("msgid=m1", ac); code != http.StatusBadRequest {
		t.Errorf("missing network = %d, want 400", code)
	}
	if _, list := get("network_id="+net.ID+"&msgid=m1", ac); list[0].UserID != "" {
		t.Error("the owner id must not be sent back")
	}
}

func TestEditsAndDeletionsChangeTheSavedMessage(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	net, err := db.CreateNetwork(alice.ID, &networks.Network{Name: "n", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	lg := logging.New(db.RawDB())
	log := func(line string) { lg.Log(alice.ID, net.ID, "n", "alice", line) }
	log("@msgid=m1;time=2026-01-01T10:00:00Z :bob!b@h PRIVMSG #c :orignal text")
	log("@msgid=m2;time=2026-01-01T10:01:00Z :carol!c@h PRIVMSG #c :keep me")
	log("@msgid=m3;time=2026-01-01T10:02:00Z :bob!b@h PRIVMSG #c :remove me")
	log("@+draft/react=🎉;+draft/reply=m3 :carol!c@h TAGMSG #c")

	log("@msgid=m4;+draft/edit=m1;time=2026-01-01T10:03:00Z :bob!b@h PRIVMSG #c :original text")  // the author fixes a typo
	log("@msgid=m5;+draft/edit=m2;time=2026-01-01T10:04:00Z :bob!b@h PRIVMSG #c :hijacked")       // not the author
	log("@time=2026-01-01T10:05:00Z :carol!c@h REDACT #c m3 :changed my mind")

	a := &API{store: db, logger: lg}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/thread", a.GetThread)
		r.Get("/reactions", a.GetReactions)
	})
	ac := cookieFor(t, alice.ID, "alice")
	get := func(url string, into interface{}) {
		req := httptest.NewRequest("GET", url, nil)
		req.AddCookie(ac)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		json.Unmarshal(w.Body.Bytes(), into)
	}
	var e1, e2, e3 []logging.Entry
	get("/thread?network_id="+net.ID+"&msgid=m1", &e1)
	get("/thread?network_id="+net.ID+"&msgid=m2", &e2)
	get("/thread?network_id="+net.ID+"&msgid=m3", &e3)
	if len(e1) != 1 || e1[0].Text != "original text" || !e1[0].Edited {
		t.Errorf("m1 = %+v, want the corrected text marked edited (and no extra row for the edit)", e1)
	}
	if len(e2) != 1 || e2[0].Text != "keep me" || e2[0].Edited {
		t.Errorf("m2 = %+v, an edit by someone else must be ignored", e2)
	}
	if len(e3) != 1 || e3[0].Text != "" || !e3[0].Redacted {
		t.Errorf("m3 = %+v, want it cleared and marked deleted", e3)
	}
	var rs []logging.Reaction
	get("/reactions?network_id="+net.ID+"&target=%23c", &rs)
	if len(rs) != 0 {
		t.Errorf("reactions on a deleted message survived: %v", rs)
	}
	var n int
	db.RawDB().QueryRow(`SELECT count(*) FROM message_logs WHERE text IN ('hijacked','original text') AND msgid IN ('m4','m5')`).Scan(&n)
	if n != 0 {
		t.Errorf("%d edit lines were logged as new messages", n)
	}
}
