package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/testdb"
)

func TestReactionsAreStoredPerWindowAndCanBeTakenBack(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	net, err := db.CreateNetwork(alice.ID, &networks.Network{Name: "n", Host: "h", Port: 6667, Nick: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	lg := logging.New(db.RawDB())
	log := func(line string) { lg.Log(alice.ID, net.ID, "n", "alice", line) }

	log("@+draft/react=🎉;+draft/reply=m1 :bob!b@h TAGMSG #c")
	log("@+draft/react=🎉;+draft/reply=m1 :bob!b@h TAGMSG #c") // twice is still once
	log("@+draft/react=👍;+draft/reply=m1 :carol!c@h TAGMSG #C")
	log("@+draft/react=🎉;+draft/reply=m1 :alice!a@h TAGMSG #c")
	log("@+draft/react=❤️;+draft/reply=m9 :bob!b@h TAGMSG alice") // a direct message from bob
	log("@+draft/react=🎉;+draft/reply=m5 :bob!b@h TAGMSG #other")
	log("@+typing=active :bob!b@h TAGMSG #c") // typing is not stored
	log("@+draft/unreact=🎉;+draft/reply=m1 :alice!a@h TAGMSG #c")

	a := &API{store: db, logger: lg}
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/reactions", a.GetReactions)
	})
	get := func(query string, c *http.Cookie) (int, []logging.Reaction) {
		req := httptest.NewRequest("GET", "/reactions?"+query, nil)
		if c != nil {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out []logging.Reaction
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	flat := func(list []logging.Reaction) []string {
		var s []string
		for _, x := range list {
			s = append(s, x.MsgID+" "+x.Nick+" "+x.Emoji)
		}
		sort.Strings(s)
		return s
	}
	ac := cookieFor(t, alice.ID, "alice")

	code, list := get("network_id="+net.ID+"&target=%23c", ac)
	want := []string{"m1 bob 🎉", "m1 carol 👍"}
	if code != 200 || !reflect.DeepEqual(flat(list), want) {
		t.Errorf("#c = %d %v, want %v (alice took hers back, typing ignored, repeats collapsed)", code, flat(list), want)
	}
	if _, list = get("network_id="+net.ID+"&target=bob", ac); !reflect.DeepEqual(flat(list), []string{"m9 bob ❤️"}) {
		t.Errorf("the direct message window = %v", flat(list))
	}
	if _, list = get("network_id="+net.ID+"&target=%23other", ac); len(list) != 1 {
		t.Errorf("#other = %v", flat(list))
	}

	// Another person sees nothing of this network's reactions, and a call without a login is refused.
	bc := cookieFor(t, bob.ID, "bob")
	if code, _ = get("network_id="+net.ID+"&target=%23c", bc); code != http.StatusNotFound {
		t.Errorf("someone else's network = %d, want 404", code)
	}
	if code, _ = get("network_id="+net.ID+"&target=%23c", nil); code != http.StatusUnauthorized {
		t.Errorf("no login = %d, want 401", code)
	}
	if code, _ = get("target=%23c", ac); code != http.StatusBadRequest {
		t.Errorf("missing network = %d, want 400", code)
	}

	// They go with the network and with "delete all logs".
	if _, err := lg.DeleteAll(alice.ID); err != nil {
		t.Fatal(err)
	}
	if _, list = get("network_id="+net.ID+"&target=%23c", ac); len(list) != 0 {
		t.Errorf("reactions survived deleting the logs: %v", flat(list))
	}
}
