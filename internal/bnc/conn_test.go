package bnc

import (
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koree/korechat/internal/networks"
)

// makeTestConn builds a minimal Conn with no live TCP connection.
// nick and username populate the IRC identity; userID enables logFn calls.
func makeTestConn(nick, username, userID string) *Conn {
	store := networks.NewStore()
	n := &networks.Network{
		Nick:     nick,
		Username: username,
		Realname: nick,
		Host:     "irc.test",
		Port:     6667,
		Name:     "TestNet",
		UserID:   userID,
	}
	store.Add(n) // sets n.ID, fills Username/Realname defaults if empty
	mgr := &Manager{store: store, conns: make(map[string]*Conn)}
	return newConn(n, store, mgr, nil)
}

// captureConn attaches a log function and a subscriber to c and returns
// slices (shared via pointer) that accumulate every logged and fanned line.
func captureConn(c *Conn) (logged, fanned *[]string) {
	logged = &[]string{}
	fanned = &[]string{}

	c.logFn = func(_, _, _, _, rawLine string) {
		*logged = append(*logged, rawLine)
	}

	var mu sync.Mutex
	c.subs["test-sub"] = &subscriber{id: "test-sub", send: func(line string) {
		mu.Lock()
		*fanned = append(*fanned, line)
		mu.Unlock()
	}}
	return
}

// ─── selfEcho tests ───────────────────────────────────────────────────────────

func TestSelfEcho_ChannelPrivmsg(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, fanned := captureConn(c)

	before := time.Now()
	c.selfEcho("PRIVMSG #general :hello world", "")
	after := time.Now()

	if len(*logged) != 1 {
		t.Fatalf("expected 1 logged line, got %d", len(*logged))
	}
	if len(*fanned) != 1 {
		t.Fatalf("expected 1 fanned line, got %d", len(*fanned))
	}

	line := (*logged)[0]
	if !strings.HasPrefix(line, "@time=") {
		t.Errorf("expected @time= tag prefix: %q", line)
	}
	if !strings.Contains(line, ":Alice!alice@korechat PRIVMSG #general :hello world") {
		t.Errorf("unexpected line body: %q", line)
	}

	ts := parseTimeTag(line)
	if ts.Before(before) || ts.After(after.Add(time.Second)) {
		t.Errorf("timestamp %v out of range [%v, %v]", ts, before, after)
	}

	c.mu.Lock()
	buf := c.buffers["#general"]
	c.mu.Unlock()
	if buf == nil || buf.n == 0 {
		t.Error("expected message buffered in #general ring buffer")
	}
}

func TestSelfEcho_ChannelNotice(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)

	c.selfEcho("NOTICE #ops :server restart in 5 minutes", "")

	if len(*logged) != 1 {
		t.Fatalf("expected 1 logged line, got %d", len(*logged))
	}
	if !strings.Contains((*logged)[0], ":Alice!alice@korechat NOTICE #ops :server restart in 5 minutes") {
		t.Errorf("unexpected line: %q", (*logged)[0])
	}
}

func TestSelfEcho_PersistsDM(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, fanned := captureConn(c)

	c.selfEcho("PRIVMSG Bob :private message", "")

	if len(*logged) != 1 || len(*fanned) != 1 {
		t.Fatalf("DM should be logged and fanned once, got logged=%d fanned=%d", len(*logged), len(*fanned))
	}
	if !strings.Contains((*logged)[0], "PRIVMSG Bob :private message") {
		t.Errorf("unexpected line: %q", (*logged)[0])
	}
}

func TestSelfEcho_SkipsCredentialDMs(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, fanned := captureConn(c)

	for _, cmd := range []string{
		"PRIVMSG NickServ :IDENTIFY hunter2",
		"PRIVMSG nickserv@services.int :identify hunter2",
		"PRIVMSG Bob :login hunter2",
		"PRIVMSG Q :AUTH me hunter2",
	} {
		c.selfEcho(cmd, "")
	}

	if len(*logged) != 0 || len(*fanned) != 0 {
		t.Errorf("credential DMs must not be logged or fanned: logged=%v fanned=%v", *logged, *fanned)
	}
}

func TestSelfEcho_SkipsNonMessageCommands(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)

	for _, cmd := range []string{
		"JOIN #channel",
		"PART #channel",
		"NICK newnick",
		"QUIT :bye",
		"MODE #chan +m",
	} {
		c.selfEcho(cmd, "")
	}

	if len(*logged) != 0 {
		t.Errorf("non-message commands should not be logged, got: %v", *logged)
	}
}

func TestSelfEcho_AmpersandChannel(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)

	c.selfEcho("PRIVMSG &local :hello", "")

	if len(*logged) != 1 {
		t.Fatalf("expected 1 logged line for &channel, got %d", len(*logged))
	}
	if !strings.Contains((*logged)[0], "PRIVMSG &local :hello") {
		t.Errorf("unexpected line: %q", (*logged)[0])
	}
}

func TestSelfEcho_NoLogWhenUserIDEmpty(t *testing.T) {
	c := makeTestConn("Alice", "alice", "") // empty userID
	logged, fanned := captureConn(c)

	c.selfEcho("PRIVMSG #test :message", "")

	// fanOut still happens, but logFn should not be called
	if len(*fanned) != 1 {
		t.Errorf("expected 1 fanned line, got %d", len(*fanned))
	}
	if len(*logged) != 0 {
		t.Errorf("logFn should not be called with empty userID, got: %v", *logged)
	}
}

// ─── Send() echo-message gate tests ──────────────────────────────────────────

// pipeConn sets a net.Pipe() pair on c.tcpConn and returns a drain function.
// Call drain() in a goroutine to prevent Send()'s write from blocking.
func pipeConn(t *testing.T, c *Conn) (drain func()) {
	t.Helper()
	server, client := net.Pipe()
	c.mu.Lock()
	c.tcpConn = client
	c.mu.Unlock()

	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 4096)
		for {
			if _, err := server.Read(buf); err != nil {
				return
			}
		}
	}()

	t.Cleanup(func() {
		server.Close()
		client.Close()
		<-done
	})

	return func() {} // drain goroutine is always running
}

func TestSend_SelfEchoWhenNoEchoMessage(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)
	pipeConn(t, c)

	c.Send("PRIVMSG #test :hello")

	if len(*logged) != 1 {
		t.Fatalf("expected self-echo when echo-message not acked, got %d logged lines", len(*logged))
	}
	if !strings.Contains((*logged)[0], "PRIVMSG #test :hello") {
		t.Errorf("unexpected self-echo content: %q", (*logged)[0])
	}
}

func TestSend_NoSelfEchoWhenEchoMessageAcked(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)
	pipeConn(t, c)

	c.mu.Lock()
	c.ackedCaps["echo-message"] = true
	c.mu.Unlock()

	c.Send("PRIVMSG #test :hello")

	if len(*logged) != 0 {
		t.Errorf("expected no self-echo when echo-message is acked, got: %v", *logged)
	}
}

func TestSend_NoSelfEchoWhenNotConnected(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)
	// tcpConn is nil — simulates disconnected state

	c.Send("PRIVMSG #test :hello")

	if len(*logged) != 0 {
		t.Errorf("expected no self-echo when not connected, got: %v", *logged)
	}
}

// ─── TAGMSG (reactions and typing) ────────────────────────────────────────────

func TestSelfEcho_ReactionIsLoggedAndShownButNotBuffered(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, fanned := captureConn(c)

	c.selfEcho("TAGMSG #general", "+draft/react=🎉;+draft/reply=abc123")

	if len(*logged) != 1 || len(*fanned) != 1 {
		t.Fatalf("logged %d, fanned %d, want 1 each", len(*logged), len(*fanned))
	}
	line := (*logged)[0]
	if !strings.HasPrefix(line, "@+draft/react=🎉;+draft/reply=abc123;time=") {
		t.Errorf("tags lost: %q", line)
	}
	if !strings.HasSuffix(line, ":Alice!alice@korechat TAGMSG #general") {
		t.Errorf("unexpected body: %q", line)
	}
	c.mu.Lock()
	buf := c.buffers["#general"]
	c.mu.Unlock()
	if buf != nil && buf.n != 0 {
		t.Error("a reaction must not enter the replay buffer")
	}
}

// A server that echoes messages but not tag-only lines must still show the
// person their own reaction.
func TestSend_ReactionIsShownEvenWhenEchoMessageIsAcked(t *testing.T) {
	for _, tags := range []bool{true, false} {
		c := makeTestConn("Alice", "alice", "uid-1")
		logged, fanned := captureConn(c)
		pipeConn(t, c)
		c.mu.Lock()
		c.ackedCaps["echo-message"] = true
		c.ackedCaps["message-tags"] = tags
		c.mu.Unlock()

		c.Send("@+draft/react=🎉;+draft/reply=abc123 TAGMSG #general")

		if len(*logged) != 1 || len(*fanned) != 1 {
			t.Errorf("message-tags=%v: logged %d, fanned %d, want 1 each", tags, len(*logged), len(*fanned))
		}
	}
}

// Typing is not a reaction: it is never echoed back to the person.
func TestSend_TypingIsNotShownBack(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, fanned := captureConn(c)
	pipeConn(t, c)
	c.mu.Lock()
	c.ackedCaps["echo-message"] = true
	c.ackedCaps["message-tags"] = true
	c.mu.Unlock()
	c.Send("@+typing=active TAGMSG #general")
	if len(*logged) != 0 || len(*fanned) != 0 {
		t.Errorf("typing came back: logged %d fanned %d", len(*logged), len(*fanned))
	}
}

func TestSelfEcho_ReplyTagIsKeptOnPrivmsg(t *testing.T) {
	c := makeTestConn("Alice", "alice", "uid-1")
	logged, _ := captureConn(c)
	c.selfEcho("PRIVMSG #general :agreed", "+draft/reply=abc123")
	if len(*logged) != 1 || !strings.HasPrefix((*logged)[0], "@+draft/reply=abc123;time=") {
		t.Errorf("reply tag lost: %v", *logged)
	}
}

func TestTagHelpers(t *testing.T) {
	if got := clientTags("@msgid=1;+draft/react=x;+typing=active;time=t PRIVMSG a :b"); got != "+draft/react=x;+typing=active" {
		t.Errorf("clientTags = %q", got)
	}
	if clientTags("PRIVMSG a :b") != "" || clientTags("@msgid=1 PRIVMSG a :b") != "" {
		t.Error("lines without client tags must give nothing")
	}
	for line, want := range map[string]bool{
		"@+draft/react=🎉;+draft/reply=1 TAGMSG #c":   true,
		"@+draft/unreact=🎉;+draft/reply=1 TAGMSG #c": true,
		"@+typing=active TAGMSG #c":                   false,
		"PRIVMSG #c :hi":                              false,
	} {
		if isReactionLine(line) != want {
			t.Errorf("isReactionLine(%q) = %v", line, !want)
		}
	}
	for line, want := range map[string]bool{
		"@time=t;+typing=active :bob!b@h TAGMSG #c": true,
		":bob!b@h TAGMSG bob":                       true,
		"TAGMSG #c":                                 true,
		"@time=t :bob!b@h PRIVMSG #c :TAGMSG ":      false,
		":bob!b@h PRIVMSG #c :hi":                   false,
	} {
		if isTagmsgLine(line) != want {
			t.Errorf("isTagmsgLine(%q) = %v", line, !want)
		}
	}
}
