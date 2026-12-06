package bnc

import (
	"log"
	"strings"
)

// AvatarFunc says what avatar to publish for a KoreChat user: an absolute
// https address, or "" for none (no avatar, switched off, or not set up).
type AvatarFunc func(userID string) string

// SetAvatarFn registers where the avatar to publish comes from.
func (m *Manager) SetAvatarFn(fn AvatarFunc) {
	m.mu.Lock()
	m.avatarFn = fn
	m.mu.Unlock()
}

func (m *Manager) avatarFunc() AvatarFunc {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.avatarFn
}

// RepublishAvatar brings this person's avatar on every network they are
// connected to up to date. force lets it clear one: used when they switch
// sharing off or remove their avatar, never on a plain reconnect.
func (m *Manager) RepublishAvatar(userID string, force bool) {
	m.mu.RLock()
	var conns []*Conn
	for _, c := range m.conns {
		if c.net.UserID == userID {
			conns = append(conns, c)
		}
	}
	m.mu.RUnlock()
	for _, c := range conns {
		c.publishAvatar(force)
	}
}

// publishAvatar sets our own avatar through IRCv3 metadata so other people on
// the network see it. It does nothing unless the server agreed to metadata and
// we are registered, and it sends nothing when the server already has the
// value we last set. With no avatar to publish it clears one only when force
// is set or we set one earlier on this connection: an avatar the person set
// from another IRC client is left alone.
func (c *Conn) publishAvatar(force bool) {
	fn := c.manager.avatarFunc()
	if fn == nil || c.net.UserID == "" {
		return
	}
	want := fn(c.net.UserID)
	if strings.ContainsAny(want, " \r\n") {
		return // never put a line break or space in a command
	}
	c.mu.Lock()
	if !c.connected || !(c.ackedCaps[metadataCap] || c.ackedCaps[metadataCapOld]) {
		c.mu.Unlock()
		return
	}
	last := c.avatarPub
	switch {
	case want == "" && last == nil && !force:
		c.mu.Unlock()
		return
	case last != nil && *last == want:
		c.mu.Unlock()
		return
	}
	c.avatarPub = &want
	c.mu.Unlock()

	if want == "" {
		c.sendRaw("METADATA * SET avatar")
		log.Printf("bnc[%s]: cleared our avatar", c.net.ID)
		return
	}
	c.sendRaw("METADATA * SET avatar :" + want)
	log.Printf("bnc[%s]: published our avatar", c.net.ID)
}
