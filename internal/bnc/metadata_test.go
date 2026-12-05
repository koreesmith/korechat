package bnc

import (
	"strings"
	"testing"
)

func TestParseAvatarMetadata(t *testing.T) {
	cases := []struct {
		line, nick, url string
		ok              bool
	}{
		{":irc.x METADATA Alice avatar * :https://e.org/a/{size}.png", "alice", "https://e.org/a/128.png", true},
		{"@time=2026-01-01T00:00:00Z :irc.x METADATA bob avatar * :https://e.org/b.png", "bob", "https://e.org/b.png", true},
		{":irc.x 761 me carol avatar * :https://e.org/c.png", "carol", "https://e.org/c.png", true},
		{":irc.x METADATA dave avatar *", "dave", "", true},                        // cleared
		{":irc.x METADATA eve avatar * :javascript:alert(1)", "eve", "", true},     // refused
		{":irc.x METADATA eve avatar * :http://e.org/plain.png", "eve", "", true},  // https only
		{":irc.x METADATA eve avatar * :https://u:p@e.org/x.png", "eve", "", true}, // no credentials
		{":irc.x METADATA * avatar * :https://e.org/me.png", "", "", false},        // ourselves
		{":irc.x METADATA #chan avatar * :https://e.org/ch.png", "", "", false},    // channel
		{":irc.x METADATA frank website * :https://e.org", "", "", false},          // other key
		{":irc.x PRIVMSG #a :METADATA x avatar * :https://e.org/a.png", "", "", false},
	}
	for _, c := range cases {
		n, u, ok := parseAvatarMetadata(c.line)
		if ok != c.ok || n != c.nick || u != c.url {
			t.Errorf("%q: got (%q,%q,%v) want (%q,%q,%v)", c.line, n, u, ok, c.nick, c.url, c.ok)
		}
	}
}

func TestMetadata_SubscribesAndStoresAvatars(t *testing.T) {
	p := ergoProfile()
	p.caps = append(p.caps, "draft/metadata-2")
	f := startFakeIRCd(t, p)
	c := harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	if !strings.Contains(hasLine(f.Received(), "CAP REQ"), "draft/metadata-2") {
		t.Errorf("metadata capability was not requested: %v", f.Received())
	}
	if !f.WaitFor("METADATA * SUB avatar") {
		t.Fatalf("did not subscribe to avatars: %v", f.Received())
	}
	got := func(nick string) string {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.avatars[nick]
	}
	f.Send(":irc.test METADATA Bob avatar * :https://e.org/b/{size}.png")
	waitFor(t, "avatar stored", func() bool { return got("bob") == "https://e.org/b/128.png" })
	f.Send(":irc.test METADATA Bob avatar *")
	waitFor(t, "avatar cleared", func() bool { return got("bob") == "" })
	f.Send(":irc.test METADATA eve avatar * :http://insecure.example/e.png")
	f.Send(":irc.test PING sync")
	f.WaitFor("PONG sync")
	if got("eve") != "" {
		t.Error("a non-https avatar was stored")
	}
}

func TestMetadata_NotRequestedWhenServerLacksIt(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	if f.Saw("METADATA") {
		t.Errorf("sent METADATA to a server without the capability: %v", f.Received())
	}
}
