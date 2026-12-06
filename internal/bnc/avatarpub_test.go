package bnc

import (
	"strings"
	"sync"
	"testing"
	"time"
)

type avatarSource struct {
	mu  sync.Mutex
	url string
}

func (a *avatarSource) set(u string) { a.mu.Lock(); a.url = u; a.mu.Unlock() }
func (a *avatarSource) get(string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.url
}

func countSets(f *fakeIRCd) (sets int, last string) {
	for _, l := range f.Received() {
		if strings.HasPrefix(l, "METADATA * SET avatar") {
			sets++
			last = l
		}
	}
	return
}

// connectWithAvatar connects to a server that offers metadata (the older
// name, as UnrealIRCd does unless told otherwise) with the given avatar source.
func connectWithAvatar(t *testing.T, src *avatarSource, caps ...string) (*fakeIRCd, *Conn) {
	t.Helper()
	p := ergoProfile()
	p.caps = append(p.caps, caps...)
	f := startFakeIRCd(t, p)
	c := harnessConn(t, f, func(c *Conn) { c.manager.avatarFn = src.get }, "#test")
	c.manager.mu.Lock()
	c.manager.conns[c.net.ID] = c
	c.manager.mu.Unlock()
	if !f.WaitFor("JOIN #test") {
		t.Fatalf("never joined: %v", f.Received())
	}
	return f, c
}

func TestAvatarPublish_SetsOurAvatarOnConnect(t *testing.T) {
	const url = "https://chat.example.org/avatars/u1.png?v=5"
	src := &avatarSource{url: url}
	f, _ := connectWithAvatar(t, src, "draft/metadata", "draft/metadata-notify-2")
	if !f.WaitFor("METADATA * SET avatar :" + url) {
		t.Fatalf("avatar was not published: %v", f.Received())
	}
	time.Sleep(150 * time.Millisecond)
	if n, _ := countSets(f); n != 1 {
		t.Errorf("published %d times, want once", n)
	}
}

func TestAvatarPublish_WorksWithTheCurrentCapabilityName(t *testing.T) {
	src := &avatarSource{url: "https://chat.example.org/avatars/u1.png?v=1"}
	f, _ := connectWithAvatar(t, src, "draft/metadata-2")
	if !f.WaitFor("METADATA * SET avatar :https://chat.example.org/avatars/u1.png?v=1") {
		t.Fatalf("avatar was not published: %v", f.Received())
	}
}

func TestAvatarPublish_NothingWithoutAnAvatar(t *testing.T) {
	src := &avatarSource{}
	f, c := connectWithAvatar(t, src, "draft/metadata")
	f.WaitFor("METADATA * SUB avatar")
	time.Sleep(150 * time.Millisecond)
	if n, _ := countSets(f); n != 0 {
		t.Errorf("sent %d avatar commands for a person with no avatar: %v", n, f.Received())
	}
	// A refresh without force must not clear what another IRC client of theirs set.
	c.manager.RepublishAvatar("u1", false)
	time.Sleep(150 * time.Millisecond)
	if n, _ := countSets(f); n != 0 {
		t.Errorf("a plain refresh cleared an avatar we never set: %v", f.Received())
	}
}

func TestAvatarPublish_NothingWhenTheServerHasNoMetadata(t *testing.T) {
	src := &avatarSource{url: "https://chat.example.org/avatars/u1.png?v=1"}
	f, _ := connectWithAvatar(t, src)
	time.Sleep(200 * time.Millisecond)
	if f.Saw("METADATA") {
		t.Errorf("metadata commands sent to a server without it: %v", f.Received())
	}
}

func TestAvatarPublish_FollowsChangesAndSendsNothingTwice(t *testing.T) {
	src := &avatarSource{url: "https://chat.example.org/avatars/u1.png?v=1"}
	f, c := connectWithAvatar(t, src, "draft/metadata")
	f.WaitFor("METADATA * SET avatar :https://chat.example.org/avatars/u1.png?v=1")

	c.manager.RepublishAvatar("u1", false) // nothing changed
	time.Sleep(150 * time.Millisecond)
	if n, _ := countSets(f); n != 1 {
		t.Errorf("repeated the same avatar: %d commands", n)
	}

	src.set("https://chat.example.org/avatars/u1.jpg?v=9")
	c.manager.RepublishAvatar("u1", false)
	if !f.WaitFor("METADATA * SET avatar :https://chat.example.org/avatars/u1.jpg?v=9") {
		t.Fatalf("the new avatar was not published: %v", f.Received())
	}

	// Sharing switched off: the avatar we set is taken down.
	src.set("")
	c.manager.RepublishAvatar("u1", true)
	waitFor(t, "avatar cleared", func() bool { _, last := countSets(f); return last == "METADATA * SET avatar" })

	// And not cleared a second time.
	before, _ := countSets(f)
	c.manager.RepublishAvatar("u1", true)
	time.Sleep(150 * time.Millisecond)
	if after, _ := countSets(f); after != before {
		t.Errorf("cleared twice")
	}
}

func TestAvatarPublish_ClearsWhatWeSetEvenWithoutForce(t *testing.T) {
	src := &avatarSource{url: "https://chat.example.org/avatars/u1.png?v=1"}
	f, c := connectWithAvatar(t, src, "draft/metadata")
	f.WaitFor("METADATA * SET avatar :https://")
	src.set("")
	c.manager.RepublishAvatar("u1", false)
	waitFor(t, "avatar cleared", func() bool { _, last := countSets(f); return last == "METADATA * SET avatar" })
}

func TestAvatarPublish_OnlyForThatPersonsConnections(t *testing.T) {
	src := &avatarSource{url: "https://chat.example.org/avatars/u1.png?v=1"}
	f, c := connectWithAvatar(t, src, "draft/metadata")
	f.WaitFor("METADATA * SET avatar :https://")
	src.set("https://chat.example.org/avatars/u1.png?v=2")
	c.manager.RepublishAvatar("someone-else", false)
	time.Sleep(150 * time.Millisecond)
	if n, _ := countSets(f); n != 1 {
		t.Errorf("another person's refresh changed our avatar: %d commands", n)
	}
}

func TestAvatarPublish_RefusesAnythingThatCouldInjectACommand(t *testing.T) {
	src := &avatarSource{url: "https://chat.example.org/a.png\r\nQUIT :bye"}
	f, _ := connectWithAvatar(t, src, "draft/metadata")
	f.WaitFor("METADATA * SUB avatar")
	time.Sleep(200 * time.Millisecond)
	if f.Saw("QUIT :bye") || f.Saw("SET avatar") {
		t.Errorf("an address with a line break was sent: %v", f.Received())
	}
}
