package bnc

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// bufferMessages pushes n tagged channel PRIVMSGs into c's ring buffer, with
// text "m0".."m<n-1>" and strictly increasing timestamps.
func bufferMessages(c *Conn, ch string, n int) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < n; i++ {
		ts := base.Add(time.Duration(i) * time.Second).Format(time.RFC3339Nano)
		c.buffer(fmt.Sprintf("@time=%s :bob!b@h PRIVMSG %s :m%d", ts, ch, i))
	}
}

func collectReplay(c *Conn) []string {
	var got []string
	c.Subscribe("s1", func(string) {}, func(l string) bool {
		got = append(got, l)
		return true
	})
	return got
}

func countPrivmsg(lines []string, ch string) int {
	n := 0
	for _, l := range lines {
		if strings.Contains(l, "PRIVMSG "+ch+" ") {
			n++
		}
	}
	return n
}

func TestSubscribe_ReplayCappedPerChannelKeepsNewest(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	bufferMessages(c, "#busy", ReplayLinesPerChannel+100)

	got := collectReplay(c)

	if n := countPrivmsg(got, "#busy"); n != ReplayLinesPerChannel {
		t.Fatalf("replayed %d lines for #busy, want %d", n, ReplayLinesPerChannel)
	}
	newest := fmt.Sprintf(":m%d", ReplayLinesPerChannel+99)
	oldestKept := fmt.Sprintf(":m%d", 100)
	var sawNewest, sawOldestKept, sawDropped bool
	for _, l := range got {
		sawNewest = sawNewest || strings.HasSuffix(l, newest)
		sawOldestKept = sawOldestKept || strings.HasSuffix(l, oldestKept)
		sawDropped = sawDropped || strings.HasSuffix(l, ":m99")
	}
	if !sawNewest || !sawOldestKept || sawDropped {
		t.Fatalf("wrong window: newest=%v oldestKept=%v droppedPresent=%v", sawNewest, sawOldestKept, sawDropped)
	}
}

func TestSubscribe_ManyChannelsStayBoundedAndEndWithReplayDone(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	const chans = 40
	for i := 0; i < chans; i++ {
		bufferMessages(c, fmt.Sprintf("#c%d", i), BufferSize)
	}

	got := collectReplay(c)

	if max := chans*ReplayLinesPerChannel + 10; len(got) > max {
		t.Fatalf("replay is %d lines, want at most %d", len(got), max)
	}
	last := got[len(got)-1]
	if !strings.Contains(last, "replay-done") {
		t.Fatalf("last line = %q, want replay-done", last)
	}
}

func TestSubscribe_PostgresTopUpFillsRemainingBudget(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	bufferMessages(c, "#quiet", 120)
	var gotLimit int
	c.replayFn = func(_, _, ch string, _ time.Time, limit int) ([]string, error) {
		gotLimit = limit
		return nil, nil
	}

	collectReplay(c)

	if want := ReplayLinesPerChannel - 120; gotLimit != want {
		t.Fatalf("postgres limit = %d, want %d", gotLimit, want)
	}
}

func TestSubscribe_NoPostgresQueryWhenRingBufferFillsBudget(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	bufferMessages(c, "#busy", ReplayLinesPerChannel+5)
	called := false
	c.replayFn = func(_, _, _ string, _ time.Time, _ int) ([]string, error) {
		called = true
		return nil, nil
	}

	collectReplay(c)

	if called {
		t.Fatal("postgres queried although the ring buffer already fills the per-channel budget")
	}
}

func TestSubscribe_StopsWhenClientGone(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	bufferMessages(c, "#busy", 300)

	var sent int
	c.Subscribe("s1", func(string) {}, func(l string) bool {
		sent++
		return sent < 10 // client disappears after 10 lines
	})

	if sent != 10 {
		t.Fatalf("replay kept sending after client left: %d sends, want 10", sent)
	}
}

func TestSubscribe_NilReplaySendFallsBackToSend(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	var got []string
	c.Subscribe("s1", func(l string) { got = append(got, l) }, nil)
	if len(got) == 0 || !strings.Contains(got[len(got)-1], "replay-done") {
		t.Fatalf("expected replay-done via send fallback, got %v", got)
	}
}

func TestSubscribe_QuietJoinedChannelWithoutBufferGetsPostgresReplay(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.joinedChans["#quiet"] = true
	var queried []string
	c.replayFn = func(userID, networkID, channel string, before time.Time, limit int) ([]string, error) {
		queried = append(queried, channel)
		return []string{"@msgid=log-1 @time=2026-01-01T00:00:00Z :bob!*@* PRIVMSG #quiet :from pg"}, nil
	}

	got := collectReplay(c)

	if len(queried) != 1 || queried[0] != "#quiet" {
		t.Fatalf("postgres queried for %v, want [#quiet]", queried)
	}
	if n := countPrivmsg(got, "#quiet"); n != 1 {
		t.Fatalf("replayed %d #quiet lines, want 1", n)
	}
}

func TestSubscribe_JoinedChannelWithBufferQueriedOnceCaseInsensitive(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	bufferMessages(c, "#Foo", 3)
	c.joinedChans["#foo"] = true
	queries := 0
	c.replayFn = func(userID, networkID, channel string, before time.Time, limit int) ([]string, error) {
		queries++
		return nil, nil
	}

	collectReplay(c)

	if queries != 1 {
		t.Fatalf("postgres queried %d times, want 1", queries)
	}
}

func TestStampReceiveTime(t *testing.T) {
	if got := stampReceiveTime("@time=2026-01-01T00:00:00Z :a PRIVMSG #c :x"); got != "@time=2026-01-01T00:00:00Z :a PRIVMSG #c :x" {
		t.Errorf("server time must be preserved, got %q", got)
	}
	plain := stampReceiveTime(":a!u@h PRIVMSG #c :x")
	if parseTimeTag(plain).IsZero() || !strings.HasSuffix(plain, " :a!u@h PRIVMSG #c :x") {
		t.Errorf("untagged line not stamped correctly: %q", plain)
	}
	tagged := stampReceiveTime("@msgid=abc :a!u@h PRIVMSG #c :x")
	if parseTimeTag(tagged).IsZero() || !strings.Contains(tagged, ";msgid=abc ") {
		t.Errorf("existing tags must be kept alongside the time: %q", tagged)
	}
	if again := stampReceiveTime(tagged); again != tagged {
		t.Errorf("stamping must be idempotent: %q vs %q", again, tagged)
	}
}
