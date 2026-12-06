package logging

import (
	"fmt"
	"testing"
)

// seed writes n chat lines to #chan with distinct text. Every tenth shares a
// timestamp with the previous one, to catch pagination that skips ties.
func (f *fixture) seed(n int) {
	for i := 0; i < n; i++ {
		ts := fmt.Sprintf("2026-04-18T10:%02d:%02d.000Z", (i/2)/60, (i/2)%60) // pairs share a timestamp
		f.log("alice", fmt.Sprintf("@msgid=m%d;time=%s :bob!b@h PRIVMSG #chan :line %d", i, ts, i))
	}
}

func pageTexts(p *HistoryPage) []string {
	out := make([]string, len(p.Entries))
	for i, e := range p.Entries {
		out[i] = e.Text
	}
	return out
}

func TestHistoryWalksBackwardWithoutGapsOrRepeats(t *testing.T) {
	f := newFixture(t)
	f.seed(250)
	hp := HistoryParams{NetworkID: f.net, Channel: "#CHAN", Limit: 100}

	page, err := f.l.History(f.userID, hp)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Entries) != 100 || !page.HasOlder || page.Entries[99].Text != "line 249" || page.Entries[0].Text != "line 150" {
		t.Fatalf("latest page: %d entries, older=%v, first %q last %q", len(page.Entries), page.HasOlder, page.Entries[0].Text, page.Entries[len(page.Entries)-1].Text)
	}
	seen := map[string]bool{}
	for _, e := range page.Entries {
		seen[e.Text] = true
	}
	for page.HasOlder {
		hp.Before = page.OlderCursor
		page, err = f.l.History(f.userID, hp)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range page.Entries {
			if seen[e.Text] {
				t.Fatalf("%q returned twice", e.Text)
			}
			seen[e.Text] = true
		}
	}
	if len(seen) != 250 {
		t.Errorf("walked %d rows, want 250", len(seen))
	}
}

func TestHistoryAfterAndAround(t *testing.T) {
	f := newFixture(t)
	f.seed(100)
	hp := HistoryParams{NetworkID: f.net, Channel: "#chan", Limit: 10}

	mid, err := f.l.CursorForMsgID(f.userID, f.net, "m50")
	if err != nil {
		t.Fatal(err)
	}
	hp.Around = mid
	around, _ := f.l.History(f.userID, hp)
	got := pageTexts(around)
	if len(got) != 10 || got[0] != "line 46" || got[4] != "line 50" || got[9] != "line 55" || !around.HasOlder || !around.HasNewer {
		t.Errorf("around m50 = %v older=%v newer=%v", got, around.HasOlder, around.HasNewer)
	}

	hp = HistoryParams{NetworkID: f.net, Channel: "#chan", Limit: 10, After: around.NewerCursor}
	after, _ := f.l.History(f.userID, hp)
	if got := pageTexts(after); got[0] != "line 56" || len(got) != 10 {
		t.Errorf("after = %v", got)
	}
	// Walk forward to the end.
	for after.HasNewer {
		hp.After = after.NewerCursor
		after, _ = f.l.History(f.userID, hp)
	}
	if last := after.Entries[len(after.Entries)-1].Text; last != "line 99" {
		t.Errorf("forward walk ended at %q", last)
	}
	if _, err := f.l.History(f.userID, HistoryParams{Before: "garbage"}); err == nil {
		t.Error("bad cursor accepted")
	}
}

func TestHistoryKindsAndWindows(t *testing.T) {
	f := newFixture(t)
	f.log("alice", "@time=2026-04-18T10:00:00Z :bob!b@h JOIN #chan")
	f.log("alice", "@msgid=a;time=2026-04-18T10:00:01Z :bob!b@h PRIVMSG #chan :hello")
	f.log("alice", "@time=2026-04-18T10:00:02Z :bob!b@h PART #chan")
	f.log("alice", "@msgid=b;time=2026-04-18T10:00:03Z :bob!b@h PRIVMSG alice :a dm")
	f.log("alice", "@msgid=c;time=2026-04-18T10:00:04Z :irc.test NOTICE alice :server notice")
	f.log("alice", "@msgid=d;time=2026-04-18T10:00:05Z :bob!b@h PRIVMSG #other :elsewhere")

	h := func(p HistoryParams) []string {
		p.NetworkID = f.net
		page, err := f.l.History(f.userID, p)
		if err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, e := range page.Entries {
			out = append(out, e.Type+":"+e.Text)
		}
		return out
	}
	eq := func(got []string, want ...string) {
		t.Helper()
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("got %v, want %v", got, want)
		}
	}
	eq(h(HistoryParams{Channel: "#chan"}), "PRIVMSG:hello")
	eq(h(HistoryParams{Channel: "#chan", Kind: KindMembership}), "JOIN:bob joined #chan", "PART:bob left #chan")
	eq(h(HistoryParams{Channel: "#chan", Kind: KindAll}), "JOIN:bob joined #chan", "PRIVMSG:hello", "PART:bob left #chan")
	eq(h(HistoryParams{Conversation: "bob"}), "PRIVMSG:a dm")
	eq(h(HistoryParams{ServerOnly: true}), "NOTICE:server notice")
}

func TestHistoryIsScopedToTheUser(t *testing.T) {
	f := newFixture(t)
	f.seed(5)
	page, err := f.l.History("someone-else", HistoryParams{NetworkID: f.net, Channel: "#chan"})
	if err != nil || len(page.Entries) != 0 {
		t.Errorf("another user saw %d rows (err %v)", len(page.Entries), err)
	}
	if _, err := f.l.CursorForMsgID("someone-else", f.net, "m1"); err == nil {
		t.Error("another user resolved a msgid")
	}
}

func TestHistoryBeforeTime(t *testing.T) {
	f := newFixture(t)
	f.seed(20)
	all, _ := f.l.History(f.userID, HistoryParams{NetworkID: f.net, Channel: "#chan", Limit: 300})
	cut := all.Entries[10].Timestamp
	page, _ := f.l.History(f.userID, HistoryParams{NetworkID: f.net, Channel: "#chan", BeforeTime: cut, Limit: 300})
	for _, e := range page.Entries {
		if !e.Timestamp.Before(cut) {
			t.Fatalf("%q at %v is not before %v", e.Text, e.Timestamp, cut)
		}
	}
	if len(page.Entries) == 0 || len(page.Entries) >= 20 {
		t.Errorf("before_time returned %d rows", len(page.Entries))
	}
}

func TestHistoryEmptyPageIsAnEmptyList(t *testing.T) {
	f := newFixture(t)
	for _, hp := range []HistoryParams{
		{NetworkID: f.net, Channel: "#none"},
		{NetworkID: f.net, Channel: "#none", Limit: 5, Kind: KindMembership},
	} {
		page, err := f.l.History(f.userID, hp)
		if err != nil || page.Entries == nil || len(page.Entries) != 0 {
			t.Errorf("%+v: entries=%v err=%v", hp, page.Entries, err)
		}
	}
}

func TestSearchFiltersMentionsAndChatOnlyAndReturnsCursors(t *testing.T) {
	f := newFixture(t)
	if _, err := f.l.db.Exec(`INSERT INTO networks (id, user_id, name, host, port, nick) VALUES ($1,$2,'N','h',6667,'koree')`, f.net, f.userID); err != nil {
		t.Fatal(err)
	}
	f.log("koree", "@msgid=a;time=2026-04-18T10:00:00Z :bob!b@h PRIVMSG #c :koree: did that finish?")
	f.log("koree", "@msgid=b;time=2026-04-18T10:00:01Z :bob!b@h PRIVMSG #c :nothing to see")
	f.log("koree", "@msgid=c;time=2026-04-18T10:00:02Z :koree!k@h PRIVMSG #c :me talking about koree")
	f.log("koree", "@msgid=d;time=2026-04-18T10:00:03Z :bob!b@h PRIVMSG #c :KOREE are you there")
	f.log("koree", "@time=2026-04-18T10:00:04Z :bob!b@h JOIN #c")

	q := func(p QueryParams) []string {
		res, err := f.l.Query(f.userID, p)
		if err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, e := range res.Entries {
			if e.Cursor == "" {
				t.Errorf("entry %d has no cursor", e.ID)
			}
			out = append(out, e.MsgID)
		}
		return out
	}
	if got := q(QueryParams{Mentions: true, Ascending: true}); fmt.Sprint(got) != "[a d]" {
		t.Errorf("mentions = %v, want [a d] (not the user's own line, not other text)", got)
	}
	if got := q(QueryParams{ChatOnly: true, Ascending: true}); len(got) != 4 {
		t.Errorf("chat only = %v", got)
	}
	if got := q(QueryParams{Ascending: true}); len(got) != 5 {
		t.Errorf("everything = %v", got)
	}
}
