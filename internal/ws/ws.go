// Package ws implements the WebSocket transport layer.
//
// Two modes are supported per-session, selected by query parameter:
//
//	/ws                     → built-in KoreChat hub (legacy)
//	/ws?network=<id>        → attach to persistent BNC connection
//
// In BNC mode the session is a subscriber on an existing Conn. When the
// browser disconnects the upstream TCP stays alive (true bouncer behaviour).
package ws

import (
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/koree/korechat/internal/bnc"
	"github.com/koree/korechat/internal/hub"
	"github.com/koree/korechat/internal/irc"
	"github.com/koree/korechat/internal/models"
	"github.com/koree/korechat/pkg/ircv3"
)

const (
	writeWait      = 10 * time.Second
	// pongWait must be long enough to survive browser tab suspension.
	// Browsers throttle backgrounded tabs and may delay pong responses
	// by minutes. We rely on application-level keepalives instead of
	// WS ping/pong for liveness detection.
	pongWait       = 24 * time.Hour
	pingPeriod     = 50 * time.Second
	maxMessageSize = 8192
	sendBufSize    = 8192 // live-traffic queue; replay applies backpressure instead of filling it
	// replayHighWater is how full the send queue may get during the initial
	// replay. The remainder is headroom for live lines, which are never allowed
	// to block the upstream read loop and are dropped if the queue is full.
	replayHighWater = sendBufSize / 2
	// replayStallTimeout aborts a replay whose client has stopped draining.
	replayStallTimeout = 30 * time.Second
	replayPollInterval = 2 * time.Millisecond
)

// originAllowed decides whether a websocket handshake from origin may proceed.
// Browsers always send Origin; with cookie auth, accepting any of them would
// let another site open a socket as the logged-in user. Requests with no
// Origin (non-browser clients) are allowed. Otherwise the origin's hostname
// must match the host the request was addressed to, or an allowlist entry.
// Ports are ignored for the host comparison because the reverse proxy
// forwards the Host header without its port, and cookies are not port-scoped.
func originAllowed(origin, host string, allowed []string) bool {
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" {
		return false
	}
	oh := strings.ToLower(u.Hostname())
	if h := strings.ToLower(hostOnly(host)); h != "" && oh == h {
		return true
	}
	for _, a := range allowed {
		a = strings.ToLower(strings.TrimSpace(a))
		if a == "" {
			continue
		}
		if strings.Contains(a, "://") {
			if strings.EqualFold(strings.TrimRight(a, "/"), strings.ToLower(u.Scheme+"://"+u.Host)) {
				return true
			}
		} else if hostOnly(a) == oh {
			return true
		}
	}
	return false
}

// hostOnly strips an optional :port from a host.
func hostOnly(h string) string {
	if hh, _, err := net.SplitHostPort(h); err == nil {
		return hh
	}
	return strings.Trim(h, "[]")
}

// Server handles incoming WebSocket upgrade requests.
type Server struct {
	hub        *hub.Hub
	bncMgr     *bnc.Manager
	serverName string
	mu         sync.Mutex
	sessionSeq uint64
	upgrader   websocket.Upgrader
	byUser     map[string]map[*websocket.Conn]struct{} // open sockets by person
}

// NewServer builds the websocket server. allowedOrigins lists origins (or bare
// hosts) permitted to connect in addition to the host being served.
func NewServer(h *hub.Hub, bm *bnc.Manager, serverName string, allowedOrigins []string) *Server {
	s := &Server{hub: h, bncMgr: bm, serverName: serverName, byUser: map[string]map[*websocket.Conn]struct{}{}}
	s.upgrader = websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		CheckOrigin: func(r *http.Request) bool {
			ok := originAllowed(r.Header.Get("Origin"), r.Host, allowedOrigins)
			if !ok {
				log.Printf("ws: rejected cross-origin websocket from %q (host %q)", r.Header.Get("Origin"), r.Host)
			}
			return ok
		},
	}
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("ws: upgrade error: %v", err)
		return
	}

	s.mu.Lock()
	s.sessionSeq++
	sessionID := fmt.Sprintf("sess-%d", s.sessionSeq)
	s.mu.Unlock()

	user, _ := r.Context().Value(userKey{}).(string)
	s.track(user, conn)

	networkID := r.URL.Query().Get("network")
	if networkID != "" {
		go func() { defer s.untrack(user, conn); s.runBNCSession(conn, sessionID, networkID, r) }()
	} else {
		go func() { defer s.untrack(user, conn); s.runHubSession(conn, sessionID, r) }()
	}
}

func (s *Server) track(user string, conn *websocket.Conn) {
	if user == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.byUser[user] == nil {
		s.byUser[user] = map[*websocket.Conn]struct{}{}
	}
	s.byUser[user][conn] = struct{}{}
}

func (s *Server) untrack(user string, conn *websocket.Conn) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.byUser[user], conn)
	if len(s.byUser[user]) == 0 {
		delete(s.byUser, user)
	}
}

// CloseUser closes every open websocket the person has, as when they are
// removed or switched off. Their IRC connections are not touched here.
func (s *Server) CloseUser(user string) int {
	s.mu.Lock()
	conns := make([]*websocket.Conn, 0, len(s.byUser[user]))
	for c := range s.byUser[user] {
		conns = append(conns, c)
	}
	delete(s.byUser, user) // closed below; do not wait for each session to notice
	s.mu.Unlock()
	for _, c := range conns {
		_ = c.WriteControl(websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "session ended"), time.Now().Add(time.Second))
		_ = c.Close()
	}
	return len(conns)
}

// ─── Hub session ─────────────────────────────────────────────────────────────

type hubSession struct {
	id      string
	conn    *websocket.Conn
	sendCh  chan string
	client  *hub.Client
	handler *irc.Handler
}

func (s *Server) runHubSession(conn *websocket.Conn, id string, r *http.Request) {
	host := remoteHost(r)
	u := models.NewUser(host)

	sendCh := make(chan string, sendBufSize)
	sendFn := func(msg *ircv3.Message) {
		line := ircv3.Format(msg)
		select {
		case sendCh <- line:
		default:
			log.Printf("ws/hub: [%s] send buffer full, dropping", id)
		}
	}

	client := s.hub.Register(id, u, sendFn)
	sess := &hubSession{id: id, conn: conn, sendCh: sendCh, client: client}
	sess.handler = irc.NewHandler(s.hub, client, s.serverName)
	log.Printf("ws/hub: new session %s from %s", id, host)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); sess.writePump() }()
	go func() { defer wg.Done(); sess.readPump() }()
	wg.Wait()

	sess.handler.BroadcastQuit("Connection closed")
	close(sendCh)
	log.Printf("ws/hub: session %s closed", id)
}

func (s *hubSession) readPump() {
	defer s.conn.Close()
	s.conn.SetReadLimit(maxMessageSize)
	s.conn.SetReadDeadline(time.Now().Add(pongWait))
	s.conn.SetPongHandler(func(string) error {
		s.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})
	for {
		_, raw, err := s.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("ws/hub: [%s] read error: %v", s.id, err)
			}
			return
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimRight(line, "\r\n ")
			if line != "" {
				s.handler.Handle(ircv3.Parse(line))
			}
		}
	}
}

func (s *hubSession) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() { ticker.Stop(); s.conn.Close() }()
	for {
		select {
		case line, ok := <-s.sendCh:
			s.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				s.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			w, err := s.conn.NextWriter(websocket.TextMessage)
			if err != nil {
				return
			}
			fmt.Fprintln(w, line)
			n := len(s.sendCh)
			for i := 0; i < n && i < 255; i++ {
				fmt.Fprintln(w, <-s.sendCh)
			}
			if err := w.Close(); err != nil {
				return
			}
		case <-ticker.C:
			s.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := s.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

// ─── BNC session ─────────────────────────────────────────────────────────────
//
// A thin subscriber on a persistent bnc.Conn.
// When the browser closes, only the subscriber is removed; upstream stays alive.

type bncSession struct {
	id        string
	networkID string
	conn      *websocket.Conn
	sendCh    chan string
	mgr       *bnc.Manager
	// writerDone is closed when writePump exits, so a blocked replay can stop.
	writerDone chan struct{}
}

// sendWithBackpressure queues line on sendCh, waiting while the queue is above
// replayHighWater. It returns false if the session ends, the writer exits, or
// no progress is made for replayStallTimeout.
func sendWithBackpressure(sendCh chan string, done, writerDone <-chan struct{}, line string) bool {
	deadline := time.Now().Add(replayStallTimeout)
	for len(sendCh) >= replayHighWater {
		if time.Now().After(deadline) {
			return false
		}
		select {
		case <-done:
			return false
		case <-writerDone:
			return false
		case <-time.After(replayPollInterval):
		}
	}
	select {
	case sendCh <- line:
		return true
	case <-done:
		return false
	case <-writerDone:
		return false
	}
}

func (s *Server) runBNCSession(conn *websocket.Conn, id, networkID string, r *http.Request) {
	host := remoteHost(r)
	sendCh := make(chan string, sendBufSize)
	doneCh := make(chan struct{}) // closed when session ends; unblocks any waiting sendFn

	sendFn := func(line string) {
		select {
		case sendCh <- line:
		case <-doneCh:
			// Session closing — discard silently, never panics on closed sendCh.
		default:
			// Buffer full. The client has fallen behind (likely a stale/dead connection
			// that hasn't been cleaned up yet). Drop the line rather than blocking
			// fanOut for all other subscribers. With an 8192-item buffer this should
			// only happen when the underlying TCP connection is effectively dead.
			log.Printf("ws/bnc: [%s] send buffer full, dropping message", id)
		}
	}

	writerDone := make(chan struct{}) // closed when writePump exits (client gone)

	// replayFn delivers the initial replay with backpressure: it waits while the
	// queue is above replayHighWater instead of dropping, so replay lines and the
	// replay-done notice always arrive. It gives up (false) if the session ends
	// or the client stops draining for replayStallTimeout.
	replayFn := func(line string) bool {
		return sendWithBackpressure(sendCh, doneCh, writerDone, line)
	}

	sess := &bncSession{id: id, networkID: networkID, conn: conn, sendCh: sendCh, mgr: s.bncMgr, writerDone: writerDone}

	// writerReady is closed by writePump once it enters its select loop,
	// guaranteeing it is draining sendCh before Subscribe fires the replay.
	writerReady := make(chan struct{})

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		sess.writePump(writerReady)
	}()
	go func() {
		defer wg.Done()
		defer func() {
			close(doneCh)
			s.bncMgr.Unsubscribe(networkID, id)
			close(sendCh)
		}()

		// Wait until writePump is actually running before Subscribe floods sendCh.
		<-writerReady

		if err := s.bncMgr.Subscribe(networkID, id, sendFn, replayFn); err != nil {
			log.Printf("ws/bnc: [%s] subscribe to %q failed: %v", id, networkID, err)
			conn.WriteMessage(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, err.Error()))
			conn.Close()
			return
		}
		log.Printf("ws/bnc: session %s from %s → network %s", id, host, networkID)
		sess.readPump()
		log.Printf("ws/bnc: session %s detached from %s (upstream stays connected)", id, networkID)
	}()
	wg.Wait()
}
func (s *bncSession) readPump() {
	defer s.conn.Close()
	s.conn.SetReadLimit(maxMessageSize)
	s.conn.SetReadDeadline(time.Now().Add(pongWait))
	s.conn.SetPongHandler(func(string) error {
		s.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})
	for {
		_, raw, err := s.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("ws/bnc: [%s] read error: %v", s.id, err)
			}
			return
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimRight(line, "\r\n ")
			if line != "" {
				s.mgr.Send(s.networkID, line)
			}
		}
	}
}

func (s *bncSession) writePump(ready chan struct{}) {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		s.conn.Close()
		if s.writerDone != nil {
			close(s.writerDone)
		}
	}()
	// Signal that we are ready to drain sendCh before entering the select loop.
	close(ready)
	for {
		select {
		case line, ok := <-s.sendCh:
			s.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				s.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			w, err := s.conn.NextWriter(websocket.TextMessage)
			if err != nil {
				return
			}
			fmt.Fprintln(w, line)
			// Batch drain — group messages to reduce round trips, but cap each
			// frame at 64 lines (~8–16 KB) so that CDN proxies and reverse
			// proxies never see a single frame that exceeds their buffer limits.
			// Large single-frame replays (ring buffer at capacity) were being
			// silently dropped by the Fastly edge node, killing the session.
			const maxBatch = 63
			n := len(s.sendCh)
			if n > maxBatch {
				n = maxBatch
			}
			for i := 0; i < n; i++ {
				fmt.Fprintln(w, <-s.sendCh)
			}
			if err := w.Close(); err != nil {
				return
			}
		case <-ticker.C:
			s.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := s.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func remoteHost(r *http.Request) string {
	if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
		return strings.Split(fwd, ",")[0]
	}
	return r.RemoteAddr
}
