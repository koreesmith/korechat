package bnc

import (
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/koree/korechat/internal/networks"
)

// Manager owns all persistent BNC connections.
// One Manager exists for the lifetime of the server process.
type Manager struct {
	store     *networks.Store
	logFn     LogFunc    // may be nil
	replayFn  ReplayFunc // may be nil
	ircDebug  bool
	pushFn    PushFunc // may be nil
	avatarFn  AvatarFunc // may be nil

	// persistChansFn is called after every JOIN/PART to save the channel list.
	// Set via SetPersistChannelsFn before Start(). May be nil (no persistence).
	persistChansFn func(networkID string, chans []string)

	mu    sync.RWMutex
	conns map[string]*Conn // networkID → Conn
}

// NewManager creates a Manager.
func NewManager(store *networks.Store) *Manager {
	return &Manager{
		store: store,
		conns: make(map[string]*Conn),
	}
}

// SetIRCDebug enables or disables raw IRC line logging.
func (m *Manager) SetIRCDebug(v bool) { m.ircDebug = v }

// SetPersistChannelsFn registers a callback that is invoked after every JOIN or
// PART/KICK to persist the current channel list for a network. Call this before
// Start() so all connections pick it up.
func (m *Manager) SetPersistChannelsFn(fn func(networkID string, chans []string)) {
	m.persistChansFn = fn
}

// SetLogFunc attaches a logging callback. Call before Start().
func (m *Manager) SetLogFunc(fn LogFunc) {
	m.logFn = fn
}

// SetReplayFunc attaches a Postgres replay callback used to fill ring-buffer
// gaps during subscriber replay. Call before Start().
func (m *Manager) SetReplayFunc(fn ReplayFunc) {
	m.replayFn = fn
}

// Start connects to all provided networks.
// Call once at server startup with networks loaded from the DB.
func (m *Manager) Start(nets []*networks.Network) {
	for _, n := range nets {
		// Seed the in-memory status store so NetworkStatus works
		m.store.SetStatus(n.ID, networks.StatusDisconnected, "")
		m.startConn(n)
	}
	log.Printf("bnc: manager started, connecting to %d network(s)", len(nets))
}

// AddNetwork creates and starts a persistent connection for a newly added network.
// If a connection already exists for this network, it is a no-op.
func (m *Manager) AddNetwork(n *networks.Network) {
	m.mu.Lock()
	_, exists := m.conns[n.ID]
	m.mu.Unlock()
	if exists {
		log.Printf("bnc: AddNetwork called for %s but conn already exists — skipping", n.Name)
		return
	}
	m.store.SetStatus(n.ID, networks.StatusDisconnected, "")
	m.startConn(n)
}

// RestartNetwork stops the current connection and starts a fresh one with
// updated config. Call this after persisting network setting changes.
func (m *Manager) RestartNetwork(n *networks.Network) {
	m.store.SetStatus(n.ID, networks.StatusDisconnected, "")
	m.startConn(n) // startConn stops any existing conn before starting the new one
	log.Printf("bnc: restarted connection for network %s (%s)", n.Name, n.Addr())
}

// RemoveNetwork tears down the connection for a deleted network.
func (m *Manager) RemoveNetwork(networkID string) {
	m.mu.Lock()
	c, ok := m.conns[networkID]
	if ok {
		delete(m.conns, networkID)
	}
	m.mu.Unlock()

	if ok {
		c.Stop()
		log.Printf("bnc: stopped connection for network %s", networkID)
	}
}

// DisconnectNetwork stops the upstream IRC connection without deleting the
// network. The Conn is removed so ReconnectNetwork can start a fresh one.
func (m *Manager) DisconnectNetwork(networkID string) {
	m.mu.Lock()
	c, ok := m.conns[networkID]
	if ok {
		delete(m.conns, networkID)
	}
	m.mu.Unlock()

	if ok {
		c.Stop()
		m.store.SetStatus(networkID, networks.StatusDisconnected, "")
		log.Printf("bnc: disconnected network %s (manual)", networkID)
	}
}

// ReconnectNetwork starts a fresh connection for a network that was previously
// disconnected. Looks up the network from the store.
func (m *Manager) ReconnectNetwork(n *networks.Network) {
	m.store.SetStatus(n.ID, networks.StatusDisconnected, "")
	m.startConn(n)
	log.Printf("bnc: reconnecting network %s (%s)", n.Name, n.Addr())
}

// Subscribe attaches a WS session to a network's persistent connection.
func (m *Manager) Subscribe(networkID, sessionID string, send SendFunc, replaySend ReplaySendFunc) error {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()

	if !ok {
		return fmt.Errorf("no BNC connection for network %q", networkID)
	}
	c.Subscribe(sessionID, send, replaySend)
	return nil
}

// Unsubscribe detaches a WS session. The upstream TCP stays alive.
func (m *Manager) Unsubscribe(networkID, sessionID string) {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()

	if ok {
		c.Unsubscribe(sessionID)
	}
}

// Send forwards a raw IRC line from a browser session to the upstream server.
func (m *Manager) Send(networkID, line string) {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()

	if ok {
		c.Send(line)
	}
}

// Notify sends a line to every browser session attached to a network and
// returns how many received it. Zero means nobody is connected right now.
func (m *Manager) Notify(networkID, line string) int {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()
	if !ok {
		return 0
	}
	return c.fanOutCount(line)
}

// NetworkStatus returns the current connection status of a network.
func (m *Manager) NetworkStatus(networkID string) networks.Status {
	m.mu.RLock()
	_, ok := m.conns[networkID]
	m.mu.RUnlock()
	if !ok {
		return networks.StatusDisconnected
	}
	return m.store.StatusOf(networkID)
}

// ConnectedNick returns the nick currently in use on a network, or "".
func (m *Manager) ConnectedNick(networkID string) string {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()
	if !ok {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.currentNick
}

// Avatars returns the avatar URLs other users have published through IRCv3
// metadata on a network, keyed by lowercase nick.
func (m *Manager) Avatars(networkID string) map[string]string {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()
	out := map[string]string{}
	if !ok {
		return out
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, v := range c.avatars {
		out[k] = v
	}
	return out
}

// Shutdown stops all persistent connections gracefully.
func (m *Manager) Shutdown() {
	m.mu.Lock()
	conns := make([]*Conn, 0, len(m.conns))
	for _, c := range m.conns {
		conns = append(conns, c)
	}
	m.mu.Unlock()

	for _, c := range conns {
		c.Stop()
	}
	log.Printf("bnc: all connections stopped")
}

// ─── Internal ─────────────────────────────────────────────────────────────────

func (m *Manager) startConn(n *networks.Network) {
	c := newConn(n, m.store, m, m.logFn)
	c.replayFn = m.replayFn

	if m.persistChansFn != nil {
		networkID := n.ID
		c.persistChansFn = func(chans []string) {
			m.persistChansFn(networkID, chans)
		}
	}

	m.mu.Lock()
	old, hadOld := m.conns[n.ID]
	m.conns[n.ID] = c
	m.mu.Unlock()

	// A network with no owner is never logged and has no Postgres replay.
	// Callers should pass records that carry UserID; if one slips through,
	// keep the owner of the connection being replaced rather than silently
	// losing history, and say so when there is nothing to inherit.
	if n.UserID == "" && hadOld && old.net.UserID != "" {
		log.Printf("bnc: network %s restarted without an owner, keeping %s", n.Name, old.net.UserID)
		n.UserID = old.net.UserID
	}
	if n.UserID == "" {
		log.Printf("bnc: WARNING network %s (%s) has no owner: its messages will NOT be logged", n.Name, n.ID)
	}

	if hadOld {
		old.Stop()
		// Wait for the old goroutines to unwind so two connections never
		// share the network slot.
		if !old.Wait(5 * time.Second) {
			log.Printf("bnc: old connection for network %s did not stop within 5s", n.Name)
		}
	}

	c.Start()
	log.Printf("bnc: started connection for network %s (%s)", n.Name, n.Addr())
}
