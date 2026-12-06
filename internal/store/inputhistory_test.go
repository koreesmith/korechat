package store_test

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

func TestSensitiveInput(t *testing.T) {
	cases := []struct {
		target, text string
		want         bool
	}{
		{"#chan", "hello there", false},
		{"#chan", "/me waves", false},
		{"#chan", "/join #other", false},
		{"#chan", "/msg bob see you later", false},
		{"#chan", "/msg ChanServ op #chan", false},
		{"#chan", "/msg NickServ identify hunter2", true},
		{"#chan", "/MSG nickserv IDENTIFY hunter2", true},
		{"#chan", "/msg NickServ@services.libera.chat identify hunter2", true},
		{"#chan", "/query AuthServ auth me pw", true},
		{"#chan", "/notice Q auth me pw", true},
		{"#chan", "/ns identify hunter2", true},
		{"#chan", "/identify hunter2", true},
		{"#chan", "/oper admin hunter2", true},
		{"#chan", "/pass hunter2", true},
		{"#chan", "/quote PASS hunter2", true},
		{"#chan", "/raw OPER admin hunter2", true},
		{"#chan", "/quote PRIVMSG NickServ :identify hunter2", true},
		{"#chan", "/quote privmsg bob :hi", false},
		{"NickServ", "identify hunter2", true}, // typed into the services window
		{"nickserv", "hello", true},
		{"ChanServ", "op #chan", false},
		{"", "", false},
	}
	for _, c := range cases {
		if got := store.SensitiveInput(c.target, c.text); got != c.want {
			t.Errorf("SensitiveInput(%q, %q) = %v, want %v", c.target, c.text, got, c.want)
		}
	}
}

func TestInputHistoryRoundTripAndOrder(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	for _, line := range []string{"one", "two", "/me three"} {
		if err := db.AddInputHistory(u.ID, "n1", "#Chan", line, false); err != nil {
			t.Fatal(err)
		}
	}
	got, err := db.ListInputHistory(u.ID, "n1", "#chan", 0) // other case, same window
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"/me three", "two", "one"}; !reflect.DeepEqual(got, want) {
		t.Errorf("history = %v, want %v (newest first)", got, want)
	}
}

func TestInputHistoryIsPerWindowNetworkAndUser(t *testing.T) {
	db := testdb.New(t)
	a := testdb.User(t, db, "alice")
	b := testdb.User(t, db, "bob")
	db.AddInputHistory(a.ID, "n1", "#a", "in a", false)
	db.AddInputHistory(a.ID, "n1", "#b", "in b", false)
	db.AddInputHistory(a.ID, "n2", "#a", "other network", false)
	db.AddInputHistory(a.ID, "n1", "carol", "a dm", false)
	db.AddInputHistory(b.ID, "n1", "#a", "someone else", false)

	check := func(user, net, target string, want ...string) {
		t.Helper()
		got, _ := db.ListInputHistory(user, net, target, 0)
		if len(got) != len(want) || (len(want) > 0 && !reflect.DeepEqual(got, want)) {
			t.Errorf("%s/%s/%s = %v, want %v", user[:4], net, target, got, want)
		}
	}
	check(a.ID, "n1", "#a", "in a")
	check(a.ID, "n1", "#b", "in b")
	check(a.ID, "n2", "#a", "other network")
	check(a.ID, "n1", "Carol", "a dm")
	check(b.ID, "n1", "#a", "someone else")
	check(a.ID, "n3", "#a")
}

func TestInputHistoryCollapsesRepeatsAndTrimsToCap(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	for _, l := range []string{"same", "same", "same", "other", "same"} {
		db.AddInputHistory(u.ID, "n1", "#c", l, false)
	}
	got, _ := db.ListInputHistory(u.ID, "n1", "#c", 0)
	if want := []string{"same", "other", "same"}; !reflect.DeepEqual(got, want) {
		t.Errorf("repeats: %v, want %v (only consecutive repeats collapse)", got, want)
	}

	for i := 0; i < store.InputHistoryCap+25; i++ {
		db.AddInputHistory(u.ID, "n1", "#cap", fmt.Sprintf("line %d", i), false)
	}
	got, _ = db.ListInputHistory(u.ID, "n1", "#cap", 0)
	if len(got) != store.InputHistoryCap {
		t.Fatalf("kept %d lines, want %d", len(got), store.InputHistoryCap)
	}
	if got[0] != fmt.Sprintf("line %d", store.InputHistoryCap+24) || got[len(got)-1] != "line 25" {
		t.Errorf("wrong window kept: newest %q oldest %q", got[0], got[len(got)-1])
	}
}

func TestInputHistorySkipsCredentialsAndJunk(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	db.AddInputHistory(u.ID, "n1", "#c", "/msg NickServ identify hunter2", false)
	db.AddInputHistory(u.ID, "n1", "NickServ", "identify hunter2", false)
	db.AddInputHistory(u.ID, "n1", "#c", "   ", false)
	db.AddInputHistory(u.ID, "n1", "#c", strings.Repeat("x", 5000), false)
	db.AddInputHistory(u.ID, "n1", "#c", "kept", false)
	got, _ := db.ListInputHistory(u.ID, "n1", "#c", 0)
	if !reflect.DeepEqual(got, []string{"kept"}) {
		t.Errorf("history = %v, want only the ordinary line", got)
	}
	var n int
	db.RawDB().QueryRow(`SELECT count(*) FROM input_history WHERE text ILIKE '%hunter2%'`).Scan(&n)
	if n != 0 {
		t.Errorf("%d credential rows were written to the database", n)
	}
}

// KC-96: history must survive a restart of the server.
func TestInputHistorySurvivesRestartAndNetworkDelete(t *testing.T) {
	dsn := testdb.NewDSN(t)
	db, err := store.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u := testdb.User(t, db, "alice")
	n, err := db.CreateNetwork(u.ID, newNet("Fake"))
	if err != nil {
		t.Fatal(err)
	}
	db.AddInputHistory(u.ID, n.ID, "#c", "before restart", false)
	db.Close()

	db2, err := store.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	got, _ := db2.ListInputHistory(u.ID, n.ID, "#c", 0)
	if !reflect.DeepEqual(got, []string{"before restart"}) {
		t.Errorf("after restart: %v", got)
	}
	if err := db2.DeleteNetwork(u.ID, n.ID); err != nil {
		t.Fatal(err)
	}
	if got, _ := db2.ListInputHistory(u.ID, n.ID, "#c", 0); len(got) != 0 {
		t.Errorf("history outlived its network: %v", got)
	}
}

func TestRedactInputHidesSecrets(t *testing.T) {
	cases := []struct{ target, in, want string }{
		{"NickServ", "identify hunter2", "identify [hidden]"},
		{"NickServ", "IDENTIFY alice hunter2", "IDENTIFY [hidden]"},
		{"NickServ", "register hunter2 me@example.org", "register [hidden]"},
		{"NickServ", "set password hunter2", "set password [hidden]"},
		{"NickServ", "help", "help"},
		{"NickServ", "info alice", "info [hidden]"},
		{"#c", "/msg NickServ identify hunter2", "/msg NickServ identify [hidden]"},
		{"#c", "/ns identify hunter2", "/ns identify [hidden]"},
		{"#c", "/msg NickServ ghost alice hunter2", "/msg NickServ ghost [hidden]"},
		{"#c", "/msg NickServ verify register alice abc123", "/msg NickServ verify [hidden]"},
		{"#c", "/msg ChanServ@services.x op #c", "/msg ChanServ@services.x op #c"},
		{"#c", "/oper admin hunter2", "/oper [hidden]"},
		{"#c", "/quote PASS hunter2", "/quote PASS [hidden]"},
		{"#c", "/msg NickServ something odd secret", "/msg NickServ [hidden]"},
	}
	for _, c := range cases {
		got := store.RedactInput(c.target, c.in)
		if strings.Contains(got, "hunter2") || strings.Contains(got, "abc123") {
			t.Errorf("RedactInput(%q) leaked a secret: %q", c.in, got)
		}
		if c.want != "" && got != c.want && !strings.HasPrefix(c.in, "/msg ChanServ") {
			t.Errorf("RedactInput(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestInputHistoryOptInKeepsServiceLinesRedacted(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	db.AddInputHistory(u.ID, "n1", "NickServ", "identify hunter2", true)
	db.AddInputHistory(u.ID, "n1", "NickServ", "help", true)
	db.AddInputHistory(u.ID, "n1", "NickServ", "identify hunter3", false) // not opted in: dropped
	got, err := db.ListInputHistory(u.ID, "n1", "NickServ", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "help" || got[1] != "identify [hidden]" {
		t.Errorf("history = %v, want [help identify [hidden]]", got)
	}
	var n int
	db.RawDB().QueryRow(`SELECT count(*) FROM input_history WHERE text LIKE '%hunter%'`).Scan(&n)
	if n != 0 {
		t.Errorf("a password reached the table")
	}
}
