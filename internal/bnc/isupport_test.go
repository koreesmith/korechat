package bnc

import (
	"bufio"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseISupportLine(t *testing.T) {
	toks, ok := parseISupportLine("@time=2026-01-01T00:00:00Z :irc.test 005 alice CHANTYPES=# NETWORK=Foo\\x20Net :are supported by this server")
	if !ok || len(toks) != 2 || toks[0] != "CHANTYPES=#" {
		t.Fatalf("unexpected parse: %v %v", toks, ok)
	}
	if _, ok := parseISupportLine(":irc.test 004 alice irc.test v1 :x"); ok {
		t.Error("004 must not parse as ISUPPORT")
	}
	if _, ok := parseISupportLine(":irc.test 005 alice :are supported by this server"); ok {
		t.Error("005 without tokens must not parse")
	}
}

func TestISupportApplyAndRemove(t *testing.T) {
	s := newISupport()
	if !s.IsChannel("#a") || !s.IsChannel("&a") || !s.IsChannel("!a") || !s.IsChannel("+a") || s.IsChannel("bob") {
		t.Fatal("defaults must accept # & ! + and reject nicks")
	}
	if s.Seen() {
		t.Fatal("not seen before any 005")
	}
	s.apply([]string{"CHANTYPES=#", "CASEMAPPING=ascii", "NETWORK=Foo\\x20Net", "MONITOR=100", "CHATHISTORY=50", "PREFIX=(qaohv)~&@%+"})
	if s.IsChannel("&a") || !s.IsChannel("#a") {
		t.Error("CHANTYPES=# must narrow channel detection")
	}
	if !s.Seen() || !s.HasMonitor() || s.ChatHistoryLimit() != 50 {
		t.Errorf("seen=%v monitor=%v chathistory=%d", s.Seen(), s.HasMonitor(), s.ChatHistoryLimit())
	}
	if sum := s.Summary(); !strings.Contains(sum, "NETWORK=Foo_Net") || !strings.Contains(sum, "CASEMAPPING=ascii") || !strings.Contains(sum, "PREFIX=(qaohv)~&@%+") {
		t.Errorf("summary missing values: %q", sum)
	}
	s.apply([]string{"-MONITOR", "-CHATHISTORY", "-CHANTYPES"})
	if s.HasMonitor() || s.ChatHistoryLimit() != 0 || !s.IsChannel("&a") {
		t.Error("-TOKEN must restore defaults")
	}
	s.reset()
	if s.Seen() || s.Fold("A[") != "a{" {
		t.Error("reset must restore defaults")
	}
}

func TestISupportEmptyChanTypesMeansNoChannels(t *testing.T) {
	s := newISupport()
	s.apply([]string{"CHANTYPES="})
	if s.IsChannel("#a") {
		t.Error("empty CHANTYPES means the server has no channels")
	}
}

func TestFoldCase(t *testing.T) {
	cases := []struct{ mapping, in, want string }{
		{"ascii", "#Foo[]\\~", "#foo[]\\~"},
		{"rfc1459", "#Foo[]\\~", "#foo{}|^"},
		{"strict-rfc1459", "#Foo[]\\~", "#foo{}|~"},
		{"unknown", "#A[", "#a{"},
	}
	for _, tc := range cases {
		if got := foldCase(tc.mapping, tc.in); got != tc.want {
			t.Errorf("foldCase(%q, %q) = %q, want %q", tc.mapping, tc.in, got, tc.want)
		}
	}
}

func TestChannelFromLine_OtherChannelTypes(t *testing.T) {
	for _, ch := range []string{"#a", "&b", "!ABCDEchan", "+modeless"} {
		line := ":bob!b@h PRIVMSG " + ch + " :hi"
		if got := channelFromLine(line); got != ch {
			t.Errorf("channelFromLine(%q) = %q, want %q", line, got, ch)
		}
	}
	if got := channelFromLine(":bob!b@h PRIVMSG alice :hi"); got != "" {
		t.Errorf("DM must not map to a channel, got %q", got)
	}
}

func TestChannelFromLineWith_RespectsCustomTypes(t *testing.T) {
	onlyHash := func(s string) bool { return strings.HasPrefix(s, "#") }
	if got := channelFromLineWith(":bob!b@h PRIVMSG &x :hi", onlyHash); got != "" {
		t.Errorf("& must not be a channel when CHANTYPES=#, got %q", got)
	}
}

func TestJoinedChansCaseInsensitive(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.markJoined("#Foo")
	c.markJoined("#foo")
	if len(c.joinedChans) != 1 || !c.joinedChans["#foo"] {
		t.Fatalf("expected a single #foo entry, got %v", c.joinedChans)
	}
	c.markParted("#FOO")
	if len(c.joinedChans) != 0 {
		t.Fatalf("part must remove the channel whatever its case, got %v", c.joinedChans)
	}
}

func TestBuffer_ChannelCaseFoldedUnderCaseMapping(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.buffer(":bob!b@h PRIVMSG #Foo :one")
	c.buffer(":bob!b@h PRIVMSG #foo :two")
	if n := len(c.buffers); n != 1 {
		t.Fatalf("#Foo and #foo must share one ring buffer, got %d buffers", n)
	}
}

func TestWithChanPrefix(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	for in, want := range map[string]string{"chat": "#chat", "#chat": "#chat", "!ABCDEx": "!ABCDEx", "&l": "&l"} {
		if got := c.withChanPrefix(in); got != want {
			t.Errorf("withChanPrefix(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestClampChatHistoryLimit(t *testing.T) {
	if got := clampChatHistoryLimit("CHATHISTORY LATEST #c * 500", 100); got != "CHATHISTORY LATEST #c * 100" {
		t.Errorf("got %q", got)
	}
	if got := clampChatHistoryLimit("CHATHISTORY LATEST #c * 50", 100); got != "CHATHISTORY LATEST #c * 50" {
		t.Errorf("limit below max must be kept, got %q", got)
	}
	if got := clampChatHistoryLimit("CHATHISTORY LATEST #c * 500", 0); got != "CHATHISTORY LATEST #c * 500" {
		t.Errorf("no advertised limit must leave the line alone, got %q", got)
	}
}

// upstreamLines wires c to an in-memory upstream and returns a function that
// reports the lines written to it so far.
func upstreamLines(t *testing.T, c *Conn) func() []string {
	t.Helper()
	server, client := net.Pipe()
	c.mu.Lock()
	c.tcpConn = client
	c.mu.Unlock()
	var (
		mu    sync.Mutex
		lines []string
	)
	done := make(chan struct{})
	go func() {
		defer close(done)
		sc := bufio.NewScanner(server)
		for sc.Scan() {
			mu.Lock()
			lines = append(lines, sc.Text())
			mu.Unlock()
		}
	}()
	t.Cleanup(func() { server.Close(); client.Close(); <-done })
	return func() []string {
		time.Sleep(50 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), lines...)
	}
}

func TestSend_MonitorDroppedOnlyWhenServerLacksIt(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	got := upstreamLines(t, c)

	c.Send("MONITOR + bob") // ISUPPORT not seen yet: forwarded
	c.isup.apply([]string{"CHANTYPES=#"})
	c.Send("MONITOR + carol") // seen, no MONITOR token: dropped
	c.isup.apply([]string{"MONITOR=100"})
	c.Send("MONITOR + dave") // advertised: forwarded

	lines := got()
	if len(lines) != 2 || lines[0] != "MONITOR + bob" || lines[1] != "MONITOR + dave" {
		t.Fatalf("unexpected upstream lines: %v", lines)
	}
}

func TestSend_ChatHistoryClampedToAdvertisedLimit(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	got := upstreamLines(t, c)
	c.mu.Lock()
	c.ackedCaps["chathistory"] = true
	c.mu.Unlock()
	c.isup.apply([]string{"CHATHISTORY=40"})

	c.Send("CHATHISTORY LATEST #c timestamp=2026-01-01T00:00:00Z 100")

	lines := got()
	if len(lines) != 1 || !strings.HasSuffix(lines[0], " 40") {
		t.Fatalf("unexpected upstream lines: %v", lines)
	}
}

// A server that does not relay message tags must not be sent them, and a
// server that does must get them untouched.
func TestSend_TagsOnlyReachServersThatRelayThem(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	got := upstreamLines(t, c)

	c.Send("@+draft/reply=m1 PRIVMSG #c :hello")
	c.mu.Lock()
	c.ackedCaps["message-tags"] = true
	c.mu.Unlock()
	c.Send("@+draft/reply=m1 PRIVMSG #c :again")
	c.Send("PRIVMSG #c :plain")

	lines := got()
	want := []string{"PRIVMSG #c :hello", "@+draft/reply=m1 PRIVMSG #c :again", "PRIVMSG #c :plain"}
	if len(lines) != 3 || lines[0] != want[0] || lines[1] != want[1] || lines[2] != want[2] {
		t.Fatalf("upstream lines = %v, want %v", lines, want)
	}
}

func TestStripTags(t *testing.T) {
	for in, want := range map[string]string{
		"@a=b;+c=d PRIVMSG #x :hi": "PRIVMSG #x :hi",
		"@a=b   PRIVMSG #x :hi":    "PRIVMSG #x :hi",
		"PRIVMSG #x :@not a tag":   "PRIVMSG #x :@not a tag",
		"@only":                    "@only",
	} {
		if got := stripTags(in); got != want {
			t.Errorf("stripTags(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSend_TypingGoesOnlyToServersThatRelayTags(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	got := upstreamLines(t, c)
	logged, fanned := captureConn(c)

	c.Send("@+typing=active TAGMSG #c") // no message-tags: dropped
	if len(got()) != 0 {
		t.Fatalf("typing reached a server without message-tags: %v", got())
	}
	c.mu.Lock()
	c.ackedCaps["message-tags"] = true
	c.mu.Unlock()
	c.Send("@+typing=active TAGMSG #c")
	if lines := got(); len(lines) != 1 || lines[0] != "@+typing=active TAGMSG #c" {
		t.Fatalf("upstream = %v", lines)
	}
	if len(*logged) != 0 || len(*fanned) != 0 {
		t.Errorf("typing must not be echoed or logged locally: %v %v", *logged, *fanned)
	}
}
