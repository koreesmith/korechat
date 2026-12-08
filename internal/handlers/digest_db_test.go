package handlers

import (
	"encoding/json"
	"fmt"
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

type digestReply struct {
	Enabled bool                    `json:"enabled"`
	Total   int                     `json:"total"`
	Places  []*logging.DigestWindow `json:"places"`
}

func TestDigestOrdersGroupsAndLeavesOutMutedChannels(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	net, err := db.CreateNetwork(alice.ID, &networks.Network{Name: "Libera", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	lg := logging.New(db.RawDB())
	now := time.Now().UTC()
	n := 0
	say := func(secAgo int, nick, target, text, tags string) {
		n++
		lg.Log(alice.ID, net.ID, "Libera", "alice", fmt.Sprintf("@msgid=m%d;time=%s%s :%s!x@h PRIVMSG %s :%s",
			n, now.Add(-time.Duration(secAgo)*time.Second).Format(time.RFC3339Nano), tags, nick, target, text))
	}
	// #busy: many lines, no mention
	for i := 0; i < 8; i++ {
		say(200-i, "carol", "#busy", fmt.Sprintf("busy line %d", i), "")
	}
	// #help: two lines, one mentions alice
	say(150, "dave", "#help", "anyone around?", "")
	say(140, "erin", "#help", "alice can you look at this", "")
	// #muted: five lines, no mention. #mutedping: muted, but mentions alice
	for i := 0; i < 5; i++ {
		say(130-i, "carol", "#muted", "noise", "")
	}
	say(120, "carol", "#mutedping", "alice, urgent", "")
	say(119, "carol", "#mutedping", "more noise", "")
	// a direct message from bob
	say(100, "bob", "alice", "private note one", "")
	say(99, "bob", "alice", "private note two", "")
	// a thread: alice asks, bob answers in reply to her message
	say(250, "alice", "#talk", "who has the logs?", "")
	say(60, "bob", "#talk", "i do, sending now", fmt.Sprintf(";+draft/reply=m%d", n))
	// her own line in a window never counts
	say(50, "alice", "#busy", "my own line", "")

	if _, err := db.RawDB().Exec(`UPDATE users SET sidebar_muted=$2 WHERE id=$1`, alice.ID, fmt.Sprintf(`{%q:["#muted","#mutedping"]}`, net.ID)); err != nil {
		t.Fatal(err)
	}
	// 12 more quiet channels, so the cap shows
	for i := 0; i < 12; i++ {
		say(40, "frank", fmt.Sprintf("#extra%02d", i), "hi", "")
	}

	a := &API{store: db, logger: lg}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/digest", a.GetDigest)
	})
	get := func(path, uid, name string) digestReply {
		req := httptest.NewRequest("GET", path, strings.NewReader(""))
		req.AddCookie(cookieFor(t, uid, name))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var d digestReply
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &d) != nil {
			t.Fatalf("GET %s = %d %s", path, w.Code, w.Body)
		}
		return d
	}

	all := get("/digest?all=1", alice.ID, "alice")
	names := []string{}
	byName := map[string]*logging.DigestWindow{}
	for _, p := range all.Places {
		names = append(names, p.Name+":"+p.Kind)
		byName[p.Name] = p
	}
	// mentions and replies first (#help has 1 mention, #mutedping 1 mention, #talk 1 reply),
	// then the direct message, then channels by size
	wantFirst := map[string]bool{"#help:mention": true, "#mutedping:mention": true, "#talk:mention": true}
	for i := 0; i < 3; i++ {
		if !wantFirst[names[i]] {
			t.Fatalf("order = %v; the first three should be mentions and replies", names)
		}
	}
	if names[3] != "bob:dm" || names[4] != "#busy:channel" {
		t.Errorf("order = %v; want the direct message, then #busy", names)
	}
	if _, ok := byName["#muted"]; ok {
		t.Error("a muted channel that does not mention alice is in the digest")
	}
	if all.Total != len(all.Places) || all.Total != 3+1+1+12 {
		t.Errorf("total = %d with %d places, want 17", all.Total, len(all.Places))
	}
	if b := byName["#busy"]; b == nil || b.Count != 8 || b.Latest == nil || b.Latest.Nick != "carol" || b.Latest.Text != "busy line 7" {
		t.Errorf("#busy = %+v (alice's own line must not count; the newest other line is shown)", b)
	}
	if h := byName["#help"]; h == nil || h.Count != 2 || h.Mentions != 1 || len(h.Lines) != 1 || h.Lines[0].Nick != "erin" {
		t.Errorf("#help = %+v", h)
	}
	if m := byName["#mutedping"]; m == nil || m.Mentions != 1 || m.Lines[0].Text != "alice, urgent" {
		t.Errorf("#mutedping = %+v, a muted channel keeps lines that mention alice", m)
	}
	if th := byName["#talk"]; th == nil || th.Replies != 1 || len(th.Lines) != 1 || th.Lines[0].Nick != "bob" {
		t.Errorf("#talk = %+v, want one reply to alice's message", th)
	}
	if d := byName["bob"]; d == nil || d.Count != 2 || d.Latest.Text != "private note two" {
		t.Errorf("direct message = %+v", d)
	}
	for _, p := range all.Places {
		if p.FirstCursor == "" || p.NetworkName != "Libera" {
			t.Errorf("%s: cursor %q network %q", p.Name, p.FirstCursor, p.NetworkName)
		}
	}

	// the cap: ten places, with the total
	capped := get("/digest", alice.ID, "alice")
	if len(capped.Places) != logging.DigestPlaces || capped.Total != 17 {
		t.Errorf("capped = %d places of %d, want 10 of 17", len(capped.Places), capped.Total)
	}

	// a muted window set to nothing in the notification settings is left out too
	if err := db.SaveUserNotifyPrefs(alice.ID, fmt.Sprintf(`{"levels":{%q:"none"},"netLevels":{}}`, net.ID+"::#busy")); err != nil {
		t.Fatal(err)
	}
	for _, p := range get("/digest?all=1", alice.ID, "alice").Places {
		if p.Name == "#busy" {
			t.Error("#busy is set to nothing but is in the digest")
		}
	}

	// someone else sees none of alice's windows
	if other := get("/digest?all=1", bob.ID, "bob"); other.Total != 0 {
		t.Errorf("bob's digest has %d places", other.Total)
	}
}
