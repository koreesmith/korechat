package bnc

import (
	"testing"

	"github.com/koree/korechat/internal/networks"
)

func TestStartConnKeepsOwnerWhenRestartedWithoutOne(t *testing.T) {
	store := networks.NewStore()
	n := &networks.Network{Nick: "alice", Host: "127.0.0.1", Port: 1, Name: "Net", UserID: "u1"}
	store.Add(n)
	m := &Manager{store: store, conns: make(map[string]*Conn)}
	old := newConn(n, store, m, nil)
	m.conns[n.ID] = old

	// What the API used to pass after an edit: the same network, no owner.
	edited := *n
	edited.UserID = ""
	m.startConn(&edited)
	t.Cleanup(func() {
		m.mu.Lock()
		c := m.conns[n.ID]
		m.mu.Unlock()
		c.Stop()
	})

	m.mu.Lock()
	cur := m.conns[n.ID]
	m.mu.Unlock()
	if cur == old {
		t.Fatal("connection was not replaced")
	}
	if cur.net.UserID != "u1" {
		t.Errorf("restarted connection has owner %q, logging would be disabled", cur.net.UserID)
	}
}
