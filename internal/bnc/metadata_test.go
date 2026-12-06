package bnc

import (
	"log"
	"os"
	"strings"
	"sync"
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

// A refused change is logged, so that "published our avatar" can be checked
// against what the server answered: both the older numerics and FAIL.
func TestMetadata_RefusalsAreLogged(t *testing.T) {
	var buf lockedBuf
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)
	p := ergoProfile()
	p.caps = append(p.caps, "draft/metadata")
	f := startFakeIRCd(t, p)
	harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	f.Send(":irc.test 769 me me avatar :no permission")
	f.Send(":irc.test FAIL METADATA KEY_INVALID bad!key :Key is not valid")
	f.Send(":irc.test 766 me me avatar :key not set") // not an error: stays quiet
	f.Send(":irc.test PING sync")
	f.WaitFor("PONG sync")
	waitFor(t, "both refusals logged", func() bool {
		out := buf.String()
		return strings.Contains(out, "refused a metadata change: :irc.test 769 me me avatar") &&
			strings.Contains(out, "refused a metadata change: :irc.test FAIL METADATA KEY_INVALID")
	})
	if strings.Contains(buf.String(), "766 me me avatar") {
		t.Error("a key that is simply not set was logged as a refusal")
	}
}

type lockedBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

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

func TestMetadata_CapabilityNameChoice(t *testing.T) {
	has := func(l []string, c string) bool {
		for _, x := range l {
			if x == c {
				return true
			}
		}
		return false
	}
	cases := []struct {
		name    string
		offered []string
		want    []string
		wantNot []string
	}{
		{"current name", []string{"draft/metadata-2", "draft/metadata-notify-2"}, []string{"draft/metadata-2", "draft/metadata-notify-2"}, []string{"draft/metadata"}},
		{"older name, as UnrealIRCd offers", []string{"draft/metadata", "draft/metadata-notify-2"}, []string{"draft/metadata", "draft/metadata-notify-2"}, []string{"draft/metadata-2"}},
		{"both: the current one only", []string{"draft/metadata", "draft/metadata-2"}, []string{"draft/metadata-2"}, []string{"draft/metadata"}},
		{"neither", []string{"draft/metadata-notify-2", "batch"}, []string{"batch"}, []string{"draft/metadata", "draft/metadata-2"}},
	}
	for _, c := range cases {
		offered := map[string]bool{}
		for _, o := range c.offered {
			offered[o] = true
		}
		got := wantedCaps(offered, false)
		for _, w := range c.want {
			if !has(got, w) {
				t.Errorf("%s: %q not requested: %v", c.name, w, got)
			}
		}
		for _, w := range c.wantNot {
			if has(got, w) {
				t.Errorf("%s: %q requested but should not be: %v", c.name, w, got)
			}
		}
	}
}

func TestMetadata_WorksWithTheOlderCapabilityName(t *testing.T) {
	p := ergoProfile()
	p.caps = append(p.caps, "draft/metadata", "draft/metadata-notify-2")
	f := startFakeIRCd(t, p)
	c := harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	req := hasLine(f.Received(), "CAP REQ")
	if !strings.Contains(req, "draft/metadata") || strings.Contains(req, "draft/metadata-2") {
		t.Errorf("expected the older name only in %q", req)
	}
	if !f.WaitFor("METADATA * SUB avatar") {
		t.Fatalf("did not subscribe to avatars: %v", f.Received())
	}
	f.Send(":irc.test METADATA Bob avatar * :https://e.org/b.png")
	waitFor(t, "avatar stored", func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.avatars["bob"] == "https://e.org/b.png"
	})
}
