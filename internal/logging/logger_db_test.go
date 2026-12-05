package logging

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/testdb"
)

type fixture struct {
	l      *Logger
	userID string
	net    string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	return &fixture{l: New(db.RawDB()), userID: u.ID, net: "net1"}
}

func (f *fixture) log(own, raw string) { f.l.Log(f.userID, f.net, "Net", own, raw) }

func (f *fixture) count(t *testing.T, where string, args ...interface{}) int {
	t.Helper()
	var n int
	q := `SELECT count(*) FROM message_logs WHERE user_id=$1 AND ` + where
	if err := f.l.db.QueryRow(q, append([]interface{}{f.userID}, args...)...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestLogStoresMsgIDAndTarget(t *testing.T) {
	f := newFixture(t)
	f.log("alice", "@msgid=m1;time=2026-04-18T10:00:00Z :bob!b@h PRIVMSG #chan :hello")
	f.log("alice", "@msgid=m2;time=2026-04-18T10:01:00Z :bob!b@h PRIVMSG alice :psst")
	f.log("alice", "@msgid=m3;time=2026-04-18T10:02:00Z :alice!a@h PRIVMSG bob :reply")

	var msgid, target string
	f.l.db.QueryRow(`SELECT msgid, target FROM message_logs WHERE text='hello'`).Scan(&msgid, &target)
	if msgid != "m1" || target != "" {
		t.Errorf("channel row msgid=%q target=%q", msgid, target)
	}
	f.l.db.QueryRow(`SELECT msgid, target FROM message_logs WHERE text='psst'`).Scan(&msgid, &target)
	if msgid != "m2" || target != "bob" {
		t.Errorf("incoming DM msgid=%q target=%q, want m2 / bob", msgid, target)
	}
	f.l.db.QueryRow(`SELECT msgid, target FROM message_logs WHERE text='reply'`).Scan(&msgid, &target)
	if msgid != "m3" || target != "bob" {
		t.Errorf("outgoing DM msgid=%q target=%q, want m3 / bob", msgid, target)
	}
}

func TestDedup(t *testing.T) {
	f := newFixture(t)

	// The same server message arriving twice, live and via history, with
	// different timestamps (the receive time versus the server time).
	f.log("alice", "@msgid=dup1;time=2026-04-18T10:00:00.000Z :bob!b@h PRIVMSG #c :same")
	f.log("alice", "@msgid=dup1;time=2026-04-18T10:00:05.000Z :bob!b@h PRIVMSG #c :same")
	if n := f.count(t, "msgid='dup1'"); n != 1 {
		t.Errorf("one msgid stored %d times", n)
	}

	// Without a msgid the content key applies: exact repeats collapse...
	f.log("alice", "@time=2026-04-18T11:00:00Z :bob!b@h PRIVMSG #c :lol")
	f.log("alice", "@time=2026-04-18T11:00:00Z :bob!b@h PRIVMSG #c :lol")
	if n := f.count(t, "text='lol'"); n != 1 {
		t.Errorf("identical no-msgid rows stored %d times", n)
	}
	// ...but a legitimate repeat a second later, or a different line in the
	// same second, is kept.
	f.log("alice", "@time=2026-04-18T11:00:01Z :bob!b@h PRIVMSG #c :lol")
	f.log("alice", "@time=2026-04-18T11:00:01Z :bob!b@h PRIVMSG #c :other")
	if n := f.count(t, "text IN ('lol','other')"); n != 3 {
		t.Errorf("expected 3 distinct rows, got %d", n)
	}

	// Distinct msgids with identical content are distinct messages.
	f.log("alice", "@msgid=a;time=2026-04-18T12:00:00Z :bob!b@h PRIVMSG #c :+1")
	f.log("alice", "@msgid=b;time=2026-04-18T12:00:00Z :bob!b@h PRIVMSG #c :+1")
	if n := f.count(t, "text='+1'"); n == 0 {
		t.Error("messages with different msgids were lost")
	}
}

func TestLogRespectsDisabledSetting(t *testing.T) {
	f := newFixture(t)
	if err := f.l.UpsertSettings(f.userID, &Settings{Enabled: false, RetentionDays: 0}); err != nil {
		t.Fatal(err)
	}
	f.log("alice", ":bob!b@h PRIVMSG #c :nobody wants this logged")
	if n := f.count(t, "true"); n != 0 {
		t.Errorf("%d rows written while logging is disabled", n)
	}
	if err := f.l.UpsertSettings(f.userID, &Settings{Enabled: true, RetentionDays: 0}); err != nil {
		t.Fatal(err)
	}
	f.log("alice", ":bob!b@h PRIVMSG #c :now logged")
	if n := f.count(t, "true"); n != 1 {
		t.Errorf("logging did not resume, %d rows", n)
	}
}

func TestChannelQueriesAreCaseInsensitiveAndOrdered(t *testing.T) {
	f := newFixture(t)
	for i := 0; i < 5; i++ {
		f.log("alice", fmt.Sprintf("@time=2026-04-18T10:0%d:00Z :bob!b@h PRIVMSG #Chan :m%d", i, i))
	}
	res, err := f.l.Query(f.userID, QueryParams{NetworkID: f.net, Channel: "#chan", Ascending: true, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if res.Total != 5 || res.Entries[0].Text != "m0" || res.Entries[4].Text != "m4" {
		t.Errorf("query = total %d first %q last %q", res.Total, res.Entries[0].Text, res.Entries[len(res.Entries)-1].Text)
	}
}

func TestReplayLinesNewestWindowInOrderWithRealMsgID(t *testing.T) {
	f := newFixture(t)
	for i := 0; i < 10; i++ {
		f.log("alice", fmt.Sprintf("@msgid=id%d;time=2026-04-18T10:%02d:00Z :bob!b@h PRIVMSG #c :line %d", i, i, i))
	}
	lines, err := f.l.ReplayLines(f.userID, f.net, "#c", time.Date(2026, 4, 18, 10, 8, 0, 0, time.UTC), 3)
	if err != nil {
		t.Fatal(err)
	}
	// Up to and including 10:08, newest three, oldest first: lines 6, 7, 8.
	// The boundary is inclusive so a line sharing the oldest buffered
	// timestamp is never dropped; the client dedups the overlap by msgid.
	if len(lines) != 3 {
		t.Fatalf("got %d lines: %v", len(lines), lines)
	}
	for i, want := range []string{"line 6", "line 7", "line 8"} {
		if !strings.HasSuffix(lines[i], ":"+want) {
			t.Errorf("line %d = %q, want ending %q", i, lines[i], want)
		}
	}
	if !strings.Contains(lines[0], "@msgid=id6 ") {
		t.Errorf("replay must carry the real msgid: %q", lines[0])
	}
}

func TestConversationAndServerOnlyQueries(t *testing.T) {
	f := newFixture(t)
	f.log("alice", "@time=2026-04-18T10:00:00Z :bob!b@h PRIVMSG alice :from bob")
	f.log("alice", "@time=2026-04-18T10:01:00Z :alice!a@h PRIVMSG bob :to bob")
	f.log("alice", "@time=2026-04-18T10:02:00Z :bobby!b@h PRIVMSG alice :from bobby")
	f.log("alice", "@time=2026-04-18T10:03:00Z :irc.example.net NOTICE alice :*** Looking up your hostname")
	f.log("alice", "@time=2026-04-18T10:04:00Z :bob!b@h PRIVMSG #c :channel line")

	res, err := f.l.Query(f.userID, QueryParams{NetworkID: f.net, Conversation: "Bob", Ascending: true, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Entries) != 2 || res.Entries[0].Text != "from bob" || res.Entries[1].Text != "to bob" {
		t.Errorf("conversation with bob = %+v", texts(res.Entries))
	}

	srv, err := f.l.Query(f.userID, QueryParams{NetworkID: f.net, ServerOnly: true, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(srv.Entries) != 1 || !strings.Contains(srv.Entries[0].Text, "hostname") {
		t.Errorf("status window = %+v, want only the server notice", texts(srv.Entries))
	}
}

func texts(es []*Entry) []string {
	var out []string
	for _, e := range es {
		out = append(out, e.Text)
	}
	return out
}

func TestRetentionZeroKeepsEverything(t *testing.T) {
	f := newFixture(t)
	f.log("alice", "@time=2020-01-01T00:00:00Z :bob!b@h PRIVMSG #c :ancient")
	if err := f.l.UpsertSettings(f.userID, &Settings{Enabled: true, RetentionDays: 0}); err != nil {
		t.Fatal(err)
	}
	f.l.runRetention()
	if n := f.count(t, "text='ancient'"); n != 1 {
		t.Error("retention 0 means keep forever, but a row was deleted")
	}
}

func TestRetentionDeletesOnlyOldRows(t *testing.T) {
	f := newFixture(t)
	old := time.Now().AddDate(0, 0, -40).UTC().Format(time.RFC3339)
	recent := time.Now().AddDate(0, 0, -5).UTC().Format(time.RFC3339)
	f.log("alice", "@time="+old+" :bob!b@h PRIVMSG #c :old")
	f.log("alice", "@time="+recent+" :bob!b@h PRIVMSG #c :recent")
	if err := f.l.UpsertSettings(f.userID, &Settings{Enabled: true, RetentionDays: 30}); err != nil {
		t.Fatal(err)
	}
	f.l.runRetention()
	if f.count(t, "text='old'") != 0 || f.count(t, "text='recent'") != 1 {
		t.Error("retention removed the wrong rows")
	}
}

// KC-73: membership rows must not use up the replay window.
func TestReplayLinesWindowIsNotConsumedByMembershipRows(t *testing.T) {
	f := newFixture(t)
	for i := 0; i < 6; i++ {
		f.log("alice", fmt.Sprintf("@time=2026-04-18T10:0%d:00Z :bob!b@h PRIVMSG #c :line %d", i, i))
		f.log("alice", fmt.Sprintf("@time=2026-04-18T10:0%d:30Z :bot!b@h JOIN #c", i))
		f.log("alice", fmt.Sprintf("@time=2026-04-18T10:0%d:31Z :bot!b@h QUIT :gone", i))
	}
	lines, err := f.l.ReplayLines(f.userID, f.net, "#c", time.Date(2026, 4, 18, 11, 0, 0, 0, time.UTC), 4)
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != 4 {
		t.Fatalf("asked for 4 messages, got %d: %v", len(lines), lines)
	}
	if !strings.HasSuffix(lines[0], ":line 2") || !strings.HasSuffix(lines[3], ":line 5") {
		t.Errorf("window is not the newest four messages: %v", lines)
	}
}
