package bnc

import (
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koree/korechat/internal/networks"
)

func pushConn(me string) *Conn {
	return &Conn{net: &networks.Network{ID: "n1", Name: "Libera", UserID: "u1"}, currentNick: me}
}

func TestPushEventDecidesWhatIsWorthTellingAbout(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	c := pushConn("alice")
	cases := []struct {
		name, line string
		ok, dm     bool
		window     string
	}{
		{"a mention in a channel", ":bob!b@h PRIVMSG #go :hey alice, look", true, false, "#go"},
		{"a mention is case blind", ":bob!b@h PRIVMSG #go :ALICE: ping", true, false, "#go"},
		{"an action that names me", ":bob!b@h PRIVMSG #go :\x01ACTION waves at alice\x01", true, false, "#go"},
		{"a direct message", ":bob!b@h PRIVMSG alice :hello", true, true, "bob"},
		{"a direct notice", ":bob!b@h NOTICE alice :psst", true, true, "bob"},
		{"a channel line that does not name me is still passed on", ":bob!b@h PRIVMSG #go :nothing here", true, false, "#go"},
		{"a longer nick is not me", ":bob!b@h PRIVMSG #go :alice_away is back", true, false, "#go"},
		{"a part of a word is not me", ":bob!b@h PRIVMSG #go :malice aforethought", true, false, "#go"},
		{"my own message", ":alice!a@h PRIVMSG #go :alice talking", false, false, ""},
		{"my own message in different case", ":ALICE!a@h PRIVMSG alice :me", false, false, ""},
		{"a server notice", ":irc.example.net NOTICE alice :you are logged in", false, false, ""},
		{"a join", ":bob!b@h JOIN #go", false, false, ""},
		{"a message to someone else", ":bob!b@h PRIVMSG carol :alice", false, false, ""},
		{"a tag only line", "@+draft/react=👍 :bob!b@h TAGMSG #go", false, false, ""},
		{"replayed history (an hour old)", "@time=2026-12-05T11:00:00.000Z :bob!b@h PRIVMSG alice :old", false, false, ""},
		{"a fresh stamped line", "@time=2026-12-05T11:59:30.000Z :bob!b@h PRIVMSG alice :new", true, true, "bob"},
		{"a garbled line", ":bob!b@h", false, false, ""},
		{"no sender", "PRIVMSG alice :hi", false, false, ""},
	}
	for _, tc := range cases {
		ev, ok := c.pushEventFor(tc.line, now)
		if ok != tc.ok || (ok && (ev.DM != tc.dm || ev.Window != tc.window || ev.UserID != "u1" || ev.NetworkID != "n1")) {
			t.Errorf("%s: ok=%v dm=%v window=%q, want ok=%v dm=%v window=%q", tc.name, ok, ev.DM, ev.Window, tc.ok, tc.dm, tc.window)
		}
	}
	if ev, _ := c.pushEventFor(":bob!b@h PRIVMSG #go :\x01ACTION waves at alice\x01", now); strings.Contains(ev.Text, "\x01") {
		t.Errorf("the action markers stay in the text: %q", ev.Text)
	}
}

func TestPushEventWithNoNickKnownIsIgnored(t *testing.T) {
	if _, ok := pushConn("").pushEventFor(":bob!b@h PRIVMSG alice :hi", time.Now()); ok {
		t.Error("an event with no known nick was accepted")
	}
}

// The hook fires only when no browser is attached, and never for history.
func TestPushHookFiresOnlyWhenNobodyIsAttached(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	var mu sync.Mutex
	var got []PushEvent
	c := harnessConn(t, f, func(c *Conn) {
		c.manager.SetPushFn(func(ev PushEvent) { mu.Lock(); got = append(got, ev); mu.Unlock() })
	}, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	count := func() int { mu.Lock(); defer mu.Unlock(); return len(got) }

	f.Send(":bob!b@h PRIVMSG #test :hi alice, nobody is watching")
	waitFor(t, "a push for a mention with nobody attached", func() bool { return count() == 1 })
	mu.Lock()
	ev := got[0]
	mu.Unlock()
	if !ev.Mention || ev.Window != "#test" || ev.Nick != "bob" || ev.UserID != "u1" {
		t.Errorf("event: %+v", ev)
	}

	// With a browser attached the page shows it, so no push.
	c.Subscribe("tab1", func(string) {}, nil)
	f.Send(":bob!b@h PRIVMSG #test :alice, are you there")
	time.Sleep(400 * time.Millisecond)
	if count() != 1 {
		t.Errorf("a push was sent although a browser was attached (%d events)", count())
	}
}
