// Package bnc implements a persistent IRC bouncer layer.
//
// Architecture:
//
//	Manager
//	  └── Conn  (one per network, server-lifetime)
//	        ├── upstream TCP (persistent — survives browser disconnects)
//	        ├── RingBuffer  (last BufferSize lines per channel + server)
//	        └── subscribers (active WS sessions; may be zero)
//
// When a browser connects:
//  1. Manager.Subscribe(networkID, sendFn) → attaches subscriber to existing Conn
//  2. Conn replays ring buffer to the new subscriber
//  3. All subsequent upstream lines go to all subscribers
//
// When the browser disconnects:
//  1. Manager.Unsubscribe removes the subscriber
//  2. Upstream TCP connection stays open — the user is still "online" on IRC
//
// Reconnect logic: exponential backoff (5s → 10s → 20s → ... → 300s cap).
package bnc

import (
	"bufio"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/koree/korechat/internal/networks"
)

const (
	dialTimeout       = 15 * time.Second
	writeTimeout      = 10 * time.Second
	keepaliveInterval = 30 * time.Second // how often we PING the upstream
	keepaliveTimeout  = 90 * time.Second // how long without any data before giving up
	BufferSize        = 5000             // lines retained per channel/server
	// ReplayLinesPerChannel caps how many history lines Subscribe replays for a
	// single channel (ring buffer first, topped up from Postgres). The ring
	// buffer and the log can hold far more; the client pages older history in
	// over REST. Keeping the replay bounded means a user in many busy channels
	// cannot overflow the websocket send queue.
	ReplayLinesPerChannel = 500
	maxBackoff            = 30 * time.Second // cap for the first few failures so reconnect is prompt
	maxBackoffRepeated    = 5 * time.Minute  // cap once a server keeps refusing us
	repeatedFailures      = 5                // failures before the longer cap applies
	maxLineBytes          = 16384            // IRCv3 allows 8191 of tags plus 512 of body; leave headroom
	initialBackoff        = 2 * time.Second
)

// SendFunc delivers a raw IRC line to one WebSocket client. It must not block:
// it is called from the upstream read loop for every live line, and may drop
// the line if the client has fallen behind.
type SendFunc func(line string)

// ReplaySendFunc delivers one line during the initial replay in Subscribe. Unlike
// SendFunc it may block (applying backpressure) so that replay lines and the
// control notices around them (status, channels, replay-done) are never
// dropped. It returns false once the client is gone, so the replay can stop.
type ReplaySendFunc func(line string) bool

// subscriber is one active browser WS session attached to a Conn.
type subscriber struct {
	id   string
	send SendFunc
}

// RingBuffer is a fixed-capacity circular buffer of raw IRC lines.
type RingBuffer struct {
	buf  []string
	head int // next write position
	n    int // number of valid entries
	cap  int
}

func newRingBuffer(cap int) *RingBuffer { return &RingBuffer{buf: make([]string, cap), cap: cap} }

func (r *RingBuffer) Push(line string) {
	r.buf[r.head] = line
	r.head = (r.head + 1) % r.cap
	if r.n < r.cap {
		r.n++
	}
}

// OldestLine returns the chronologically oldest buffered line, or "" if empty.
func (r *RingBuffer) OldestLine() string {
	if r == nil || r.n == 0 {
		return ""
	}
	start := (r.head - r.n + r.cap) % r.cap
	return r.buf[start]
}

// Lines returns all buffered lines in chronological order.
func (r *RingBuffer) Lines() []string {
	if r == nil || r.n == 0 {
		return nil
	}
	out := make([]string, r.n)
	start := (r.head - r.n + r.cap) % r.cap
	for i := 0; i < r.n; i++ {
		out[i] = r.buf[(start+i)%r.cap]
	}
	return out
}

// LogFunc is called for every loggable incoming IRC line.
// userID is the owner of the network.
type LogFunc func(userID, networkID, networkName, ownNick, rawLine string)

// ReplayFunc fetches historical IRC lines from persistent storage to fill
// gaps not covered by the in-memory ring buffer. Returns raw IRC lines in
// chronological order (oldest first), with timestamps before `before`.
type ReplayFunc func(userID, networkID, channel string, before time.Time, limit int) ([]string, error)

// Conn is one persistent upstream IRC connection for one network.
// It survives browser disconnects.
type Conn struct {
	net      *networks.Network
	store    *networks.Store
	manager  *Manager
	logFn    LogFunc    // may be nil
	replayFn ReplayFunc // may be nil; used in Subscribe to fill ring-buffer gaps from Postgres

	presence presence // who was last seen online (ISON, MONITOR)

	mu          sync.Mutex
	wmu         sync.Mutex // serialises all writes to tcpConn
	tcpConn     net.Conn
	currentNick string
	nickRetries int
	stopped     bool // true = intentional shutdown (no reconnect)
	connected   bool

	// channels we have JOINed on the upstream
	joinedChans map[string]bool
	isup        *isupport // RPL_ISUPPORT state for the current upstream connection

	// per-channel (and "__server__") ring buffers
	buffers map[string]*RingBuffer

	// active browser sessions
	subs map[string]*subscriber

	// channel to signal the read loop to exit
	stopCh chan struct{}

	// reconnect
	backoff    time.Duration
	retryCount int  // number of reconnect attempts since last successful connect
	fatal      bool // registration failed in a way retrying cannot fix (bad password, ban)
	started    bool
	doneCh     chan struct{} // closed when connectLoop has returned
	altTried   bool          // the alternate nick was used after ERR_ERRONEUSNICKNAME

	// SASL exchange state, reset on every dial.
	saslMech  string       // mechanism chosen for this connection
	scram     *scramClient // SCRAM-SHA-256 exchange in progress
	scramStep int
	authBuf   string // reassembly buffer for chunked AUTHENTICATE payloads

	// keepalive tracking
	lastPong time.Time

	// persistChansFn is called (in a goroutine) after joinedChans changes so the
	// channel list survives restarts. Set by Manager.startConn; may be nil.
	persistChansFn func([]string)

	// recentNicks deduplicates NICK events that some IRCds (e.g. ircd-seven on
	// Libera.chat) broadcast once per shared channel rather than once globally.
	// Key: "fromNick\x00toNick", value: time the event was first seen.
	recentNicks map[string]time.Time

	// Developer options
	ircDebug bool // log raw ← recv and → send lines

	// SASL state (used during registration)
	saslDone bool

	// IRCv3 capability tracking
	serverCaps  map[string]bool   // caps advertised by server in CAP LS
	ackedCaps   map[string]bool   // caps we successfully negotiated
	capQueue    []string          // caps waiting to be REQ'd one at a time
	capInflight bool              // true when a CAP REQ has been sent but not yet ACK/NAK'd
	avatarSub   bool              // METADATA SUB avatar already sent on this connection
	avatars     map[string]string // lowercase nick -> avatar URL, from IRCv3 metadata
	avatarPub   *string           // the avatar value we last published here (empty string: cleared); nil when none yet
	capValues   map[string]string // cap name -> value from CAP LS ("sasl" -> "PLAIN,EXTERNAL")
	capEnded    bool              // CAP END has been sent (or negotiation is not applicable)
}

func newConn(n *networks.Network, store *networks.Store, mgr *Manager, logFn LogFunc) *Conn {
	// Seed joinedChans from DB-persisted list so channels survive restarts.
	joined := make(map[string]bool, len(n.JoinedChans))
	for _, ch := range n.JoinedChans {
		if ch != "" {
			joined[ch] = true
		}
	}
	return &Conn{
		net:         n,
		store:       store,
		manager:     mgr,
		logFn:       logFn,
		ircDebug:    mgr.ircDebug,
		joinedChans: joined,
		isup:        newISupport(),
		buffers:     make(map[string]*RingBuffer),
		subs:        make(map[string]*subscriber),
		stopCh:      make(chan struct{}),
		doneCh:      make(chan struct{}),
		currentNick: n.Nick,
		backoff:     initialBackoff,
		lastPong:    time.Now(),
		serverCaps:  make(map[string]bool),
		capValues:   make(map[string]string),
		avatars:     make(map[string]string),
		ackedCaps:   make(map[string]bool),
		recentNicks: make(map[string]time.Time),
	}
}

// Start launches the upstream connection in the background.
// Called once by the Manager when the network is added.
func (c *Conn) Start() {
	c.mu.Lock()
	c.started = true
	c.mu.Unlock()
	go func() {
		defer close(c.doneCh)
		c.connectLoop()
	}()
}

// Wait blocks until the connect loop has fully unwound after Stop, or the
// timeout passes. It returns true when the loop is gone (or never started).
func (c *Conn) Wait(timeout time.Duration) bool {
	c.mu.Lock()
	started := c.started
	c.mu.Unlock()
	if !started {
		return true
	}
	select {
	case <-c.doneCh:
		return true
	case <-time.After(timeout):
		return false
	}
}

// Stop shuts down the connection permanently (no reconnect).
func (c *Conn) Stop() {
	c.mu.Lock()
	c.stopped = true
	tc := c.tcpConn
	c.mu.Unlock()

	select {
	case <-c.stopCh:
	default:
		close(c.stopCh)
	}

	if tc != nil {
		c.sendRaw("QUIT :KoreChat shutting down")
		tc.Close()
	}
	c.store.SetStatus(c.net.ID, networks.StatusDisconnected, "")
}

// parseTimeTag extracts the @time= timestamp from an IRCv3-tagged line.
// Returns the zero value if no valid tag is found.
func parseTimeTag(line string) time.Time {
	if !strings.HasPrefix(line, "@") {
		return time.Time{}
	}
	sp := strings.Index(line, " ")
	if sp < 0 {
		return time.Time{}
	}
	for _, tag := range strings.Split(line[1:sp], ";") {
		if strings.HasPrefix(tag, "time=") {
			if t, err := time.Parse(time.RFC3339Nano, tag[5:]); err == nil {
				return t.UTC()
			}
			if t, err := time.Parse(time.RFC3339, tag[5:]); err == nil {
				return t.UTC()
			}
		}
	}
	return time.Time{}
}

// Subscribe attaches a new browser session to this connection.
// It immediately replays the ring buffer to the subscriber, with a Postgres
// fallback for channels whose ring buffer has wrapped (high-volume channels).
//
// send is used for live traffic and must not block. replaySend is used for
// the replay itself and may block; if nil, send is used (and may drop lines).
func (c *Conn) Subscribe(id string, send SendFunc, replaySend ReplaySendFunc) {
	if replaySend == nil {
		replaySend = func(line string) bool { send(line); return true }
	}
	// ── Phase 1: register subscriber and snapshot state (lock held briefly) ───
	c.mu.Lock()
	c.subs[id] = &subscriber{id: id, send: send}

	// Snapshot everything needed for the replay while holding the lock so that
	// the upstream readLoop is not blocked during the (potentially large) send
	// phase below. After Unlock() the subscriber is already in c.subs, so it
	// will receive live fanOut messages concurrently with the replay; the client
	// buffers all incoming lines until replay-done then sorts by timestamp, so
	// interleaving with live messages is safe.
	status := string(c.store.StatusOf(c.net.ID))

	// Snapshot joined channels for pre-announcement. Sent before any replay so
	// the client can render all channel tabs immediately rather than discovering
	// them one by one as PRIVMSG history trickles in.
	joinedChans := make([]string, 0, len(c.joinedChans))
	for ch := range c.joinedChans {
		joinedChans = append(joinedChans, ch)
	}

	// Collect replay lines: server messages first, then per-channel.
	var replay []string
	if buf := c.buffers["__server__"]; buf != nil {
		serverLines := buf.Lines()
		if len(serverLines) > ReplayLinesPerChannel {
			serverLines = serverLines[len(serverLines)-ReplayLinesPerChannel:]
		}
		replay = append(replay, serverLines...)
	}

	// Per channel: replay the newest ReplayLinesPerChannel lines from the ring
	// buffer, and if the buffer holds fewer than that, top up with older lines
	// from Postgres (queued here, fetched after the lock is released).
	type pgQuery struct {
		chanName string
		before   time.Time
		limit    int
	}
	var pgQueries []pgQuery

	// Ring buffers are memory-only, so after a restart a joined but quiet
	// channel has no buffer at all. Walk the union of buffered and joined
	// channels so those still get their Postgres replay.
	for _, chanName := range c.replayChannels() {
		buf := c.buffers[chanName]
		var bufLines []string
		if buf != nil {
			bufLines = buf.Lines()
		}

		// Find the oldest tagged line in the buffer to use as the Postgres
		// boundary. Using -1µs (Postgres keeps microseconds, so -1ns would round back up and fetch the boundary row twice) makes the boundary strictly exclusive so that
		// boundary message isn't fetched from both sources.
		bufCutoff := time.Time{}
		for _, line := range bufLines {
			if t := parseTimeTag(line); !t.IsZero() {
				bufCutoff = t.Add(-time.Microsecond)
				break
			}
		}

		// Only replay ring buffer lines that carry a @time= tag. Every line
		// reaching the buffer is stamped (server time when the server sent it,
		// otherwise the receive time via stampReceiveTime) and that same stamp
		// is what gets logged, so the Postgres boundary below lines up exactly
		// with the ring buffer even on servers without server-time.
		var chanReplay []string
		if !bufCutoff.IsZero() {
			for _, line := range bufLines {
				if !parseTimeTag(line).IsZero() && !isMembershipReplayLine(line) {
					chanReplay = append(chanReplay, line)
				}
			}
		}
		if len(chanReplay) > ReplayLinesPerChannel {
			chanReplay = chanReplay[len(chanReplay)-ReplayLinesPerChannel:]
		}
		replay = append(replay, chanReplay...)

		if c.replayFn != nil {
			// Always top up with older history from Postgres, not only when the
			// ring buffer is full. On servers that don't support CHATHISTORY
			// (e.g. Libera.chat's ircd-seven), the ring buffer may be sparse or
			// empty while Postgres still holds messages logged in prior sessions.
			// When the ring buffer alone already fills the per-channel budget
			// there is nothing left to fetch.
			// Budget in messages: NAMES numerics and similar lines in the
			// buffer are replayed too, but must not use up the history quota.
			chatLines := 0
			for _, l := range chanReplay {
				if isChatHistoryText(l) {
					chatLines++
				}
			}
			remaining := ReplayLinesPerChannel - chatLines
			if remaining <= 0 {
				continue
			}
			before := bufCutoff
			if before.IsZero() {
				before = time.Now()
			}
			// The boundary is the oldest *message* we replay. Lines at the head
			// of the buffer that are not messages (NAMES numerics stamped when
			// we rejoined) can be newer than the messages behind them, and
			// using one as the boundary would fetch those messages from
			// Postgres a second time.
			for _, l := range chanReplay {
				if isChatHistoryText(l) {
					if t := parseTimeTag(l); !t.IsZero() {
						before = t.Add(-time.Microsecond)
					}
					break
				}
			}
			pgQueries = append(pgQueries, pgQuery{chanName, before, remaining})
		}
	}

	// Direct message conversations: replay the newest lines from each buffer.
	// No Postgres top-up here; opening a conversation loads its history from
	// the log by conversation.
	for key, buf := range c.buffers {
		if !strings.HasPrefix(key, dmKeyPrefix) || buf == nil {
			continue
		}
		lines := buf.Lines()
		if len(lines) > ReplayLinesPerChannel {
			lines = lines[len(lines)-ReplayLinesPerChannel:]
		}
		replay = append(replay, lines...)
	}

	c.mu.Unlock()

	// ── Phase 2: send replay WITHOUT holding the lock ─────────────────────────
	// The upstream readLoop can now continue processing IRC lines (keepalive
	// PINGs, PRIVMSGs, etc.) while we push buffered lines to this subscriber.
	// replaySend may block to apply backpressure, so nothing here is dropped;
	// it returns false when the client has gone away and we stop early.
	//
	// Send an early status hint so the UI can update immediately while the
	// replay is loading. This may be stale if the upstream IRC connection
	// transitions (e.g. "connecting" → "connected") during the replay below,
	// so we follow up with a fresh authoritative status after the replay.
	if !replaySend(fmt.Sprintf(":*bnc* NOTICE * :status:%s", status)) {
		return
	}

	// Pre-announce joined channels so the client creates all tabs immediately,
	// before any replay messages arrive.
	if len(joinedChans) > 0 {
		if !replaySend(fmt.Sprintf(":*bnc* NOTICE * :channels:%s", strings.Join(joinedChans, " "))) {
			return
		}
	}

	if n := c.capsNotice(); n != "" {
		if !replaySend(n) {
			return
		}
	}
	if n := c.offeredNotice(); n != "" {
		if !replaySend(n) {
			return
		}
	}

	if c.isup.Seen() {
		if !replaySend(":*bnc* NOTICE * :isupport:" + c.isup.Summary()) {
			return
		}
	}

	// Postgres fallback: send older history (before ring buffer) first so the
	// client receives messages in roughly chronological order.
	for _, q := range pgQueries {
		lines, err := c.replayFn(c.net.UserID, c.net.ID, q.chanName, q.before, q.limit)
		if err != nil {
			log.Printf("bnc[%s]: postgres replay for %s: %v", c.net.ID, q.chanName, err)
			continue
		}
		for _, line := range lines {
			if !replaySend(line) {
				return
			}
		}
	}

	for _, line := range replay {
		if !replaySend(line) {
			return
		}
	}

	// ── Final authoritative status ────────────────────────────────────────────
	// Re-read live state after the replay so we always close with the truth.
	// This eliminates a race where the upstream IRC session completes its 001
	// handshake *during* Phase 2: the fanOut("status:connected") lands in
	// sendCh *before* our snapshot-based "status:connecting" send above, so
	// without this re-check the client would end up stuck in "connecting".
	c.mu.Lock()
	finalConnected := c.connected
	finalNick := c.currentNick
	c.mu.Unlock()
	finalStatus := string(c.store.StatusOf(c.net.ID))

	if !replaySend(fmt.Sprintf(":*bnc* NOTICE * :status:%s", finalStatus)) {
		return
	}
	// Always send replay-done so the client flushes its replay buffer even when
	// the upstream IRC connection is not yet established (e.g. BNC reconnecting).
	// The nick suffix is only included when we are actually connected.
	if finalConnected {
		replaySend(fmt.Sprintf(":*bnc* NOTICE * :replay-done nick:%s", finalNick))
	} else {
		replaySend(":*bnc* NOTICE * :replay-done")
	}
}

// replayChannels returns every channel that should be considered for replay:
// those with a ring buffer plus those the connection has joined, deduplicated
// case-insensitively (a buffer key wins over a joined name). The server buffer
// is excluded. Caller must hold c.mu.
func (c *Conn) replayChannels() []string {
	seen := make(map[string]bool, len(c.buffers)+len(c.joinedChans))
	fold := c.isup.Fold
	out := make([]string, 0, len(c.buffers)+len(c.joinedChans))
	for name, buf := range c.buffers {
		if name == "__server__" || strings.HasPrefix(name, dmKeyPrefix) || buf == nil {
			continue
		}
		seen[fold(name)] = true
		out = append(out, name)
	}
	for name := range c.joinedChans {
		if seen[fold(name)] {
			continue
		}
		seen[fold(name)] = true
		out = append(out, name)
	}
	return out
}

// stampReceiveTime adds a @time= tag carrying the current time to a line that
// has none, so the line is buffered, fanned out and logged with one identical
// timestamp. Lines that already carry server-time are returned unchanged.
func stampReceiveTime(line string) string {
	if !parseTimeTag(line).IsZero() {
		return line
	}
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp > 0 {
			for _, tag := range strings.Split(line[1:sp], ";") {
				if strings.HasPrefix(tag, "time=") {
					return line // present but unparseable: leave it alone
				}
			}
		}
	}
	ts := time.Now().UTC().Format(time.RFC3339Nano)
	if strings.HasPrefix(line, "@") {
		return line[:1] + "time=" + ts + ";" + line[1:]
	}
	return "@time=" + ts + " " + line
}

// Unsubscribe detaches a browser session. The upstream TCP stays alive.
func (c *Conn) Unsubscribe(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.subs, id)
}

// Send forwards a raw line from the browser to the upstream IRC server.
func (c *Conn) Send(line string) {
	c.mu.Lock()
	tc := c.tcpConn
	c.mu.Unlock()

	if tc == nil {
		c.notice("Not connected — your message was not sent.")
		return
	}

	// Strip message tags to get the bare command for filtering.
	bare := line
	if strings.HasPrefix(bare, "@") {
		if sp := strings.Index(bare, " "); sp >= 0 {
			bare = strings.TrimLeft(bare[sp+1:], " ")
		}
	}
	upperBare := strings.ToUpper(bare)
	if strings.HasPrefix(upperBare, "ISON ") {
		c.presence.noteISON(bare)
	}

	// Drop IRC registration commands — the BNC already registered on behalf of
	// the client. Forwarding CAP LS, USER, or PASS to an already-registered
	// upstream connection triggers unexpected server responses and can cause
	// excess-flood kicks when the client reconnects (page reload / wake from sleep).
	if strings.HasPrefix(upperBare, "CAP LS") ||
		strings.HasPrefix(upperBare, "USER ") ||
		strings.HasPrefix(upperBare, "PASS ") {
		return
	}

	// Drop CHATHISTORY commands when the server hasn't negotiated the cap.
	// Servers like Libera.chat (ircd-seven) return 421 "Unknown command" for
	// any CHATHISTORY request, which pollutes the server message buffer.
	if strings.HasPrefix(upperBare, "CHATHISTORY") {
		if !c.hasAckedCap("chathistory") && !c.hasAckedCap("draft/chathistory") {
			return
		}
	}

	// Drop MONITOR once the server has shown it does not support it, instead
	// of letting it answer 421 for every request.
	if strings.HasPrefix(upperBare, "MONITOR") && c.isup.Seen() && !c.isup.HasMonitor() {
		return
	}

	// Keep CHATHISTORY requests within the limit the server advertised.
	if strings.HasPrefix(upperBare, "CHATHISTORY") {
		line = clampChatHistoryLimit(line, c.isup.ChatHistoryLimit())
	}

	// TAGMSG carries only tags (typing, reactions). A server that does not
	// relay message tags would answer 421, so it is not sent. Reactions are
	// still kept and shown to the person's own devices.
	if strings.HasPrefix(upperBare, "TAGMSG ") {
		relays := c.hasAckedCap("message-tags")
		if relays {
			c.sendRaw(line)
		}
		// Servers that echo ordinary messages often do not echo a TAGMSG, so
		// the person's own reaction would never come back. It is shown from
		// here every time; if the server echoes it too, the second copy
		// changes nothing (a reaction is counted once per person).
		if isReactionLine(line) {
			c.selfEcho(bare, clientTags(line))
		}
		return
	}

	// A server that does not relay message tags is sent the bare command, so
	// a reply tag cannot make it reject the line. The tag is still kept for
	// the person's own devices through selfEcho below.
	sendLine := line
	if strings.HasPrefix(line, "@") && !c.hasAckedCap("message-tags") {
		sendLine = stripTags(line)
	}
	c.sendRaw(sendLine)

	// When the server has not negotiated echo-message, outgoing PRIVMSGs and
	// NOTICEs are never echoed back through the read loop, so they are never
	// buffered or persisted. Synthesise a received-style line and feed it
	// through the normal buffer/fanOut/log pipeline so the message survives a
	// page refresh and appears in other open browser tabs.
	if !c.hasAckedCap("echo-message") {
		c.selfEcho(bare, clientTags(line))
	}
}

// capsNotice tells the page which capabilities the server granted, so it can
// offer only what will work (editing, deleting). "" when none are known yet.
func (c *Conn) capsNotice() string {
	c.mu.Lock()
	list := make([]string, 0, len(c.ackedCaps))
	for k := range c.ackedCaps {
		list = append(list, k)
	}
	c.mu.Unlock()
	if len(list) == 0 {
		return ""
	}
	sort.Strings(list)
	return ":*bnc* NOTICE * :caps:" + strings.Join(list, " ")
}

// offeredNotice tells the page every capability the server offered, with its
// value where it has one (sasl=PLAIN,EXTERNAL), whether or not it was asked
// for. The page uses it for /caps. "" when the server has offered nothing.
func (c *Conn) offeredNotice() string {
	c.mu.Lock()
	list := make([]string, 0, len(c.serverCaps))
	for k := range c.serverCaps {
		if v := c.capValues[k]; v != "" {
			k += "=" + v
		}
		list = append(list, k)
	}
	c.mu.Unlock()
	if len(list) == 0 {
		return ""
	}
	sort.Strings(list)
	return ":*bnc* NOTICE * :offered:" + strings.Join(list, " ")
}

// stripTags removes the leading @tags section of a line.
func stripTags(line string) string {
	if !strings.HasPrefix(line, "@") {
		return line
	}
	if sp := strings.Index(line, " "); sp >= 0 {
		return strings.TrimLeft(line[sp+1:], " ")
	}
	return line
}

// clientTags returns the client-only tags (those starting with +) of a line
// as "k=v;k=v", or "" when it has none.
func clientTags(line string) string {
	if !strings.HasPrefix(line, "@") {
		return ""
	}
	sp := strings.Index(line, " ")
	if sp < 0 {
		return ""
	}
	var keep []string
	for _, t := range strings.Split(line[1:sp], ";") {
		if strings.HasPrefix(t, "+") {
			keep = append(keep, t)
		}
	}
	return strings.Join(keep, ";")
}

// isTagmsgLine reports whether a raw line, tags and all, is a TAGMSG.
func isTagmsgLine(line string) bool {
	if strings.HasPrefix(line, "@") {
		if sp := strings.Index(line, " "); sp >= 0 {
			line = strings.TrimLeft(line[sp+1:], " ")
		}
	}
	if strings.HasPrefix(line, ":") {
		if sp := strings.Index(line, " "); sp >= 0 {
			line = strings.TrimLeft(line[sp+1:], " ")
		}
	}
	return strings.HasPrefix(strings.ToUpper(line), "TAGMSG ")
}

// isReactionLine reports whether a line adds or removes an emoji reaction.
func isReactionLine(line string) bool {
	t := clientTags(line)
	return strings.Contains(t, "+draft/react=") || strings.Contains(t, "+draft/unreact=")
}

// selfEcho synthesises an incoming IRC line for an outgoing PRIVMSG or
// NOTICE and feeds it through the buffer/fanOut/log pipeline. Only called when
// the server has not negotiated echo-message, to ensure sent messages are
// persisted and replayed on reconnect.
func (c *Conn) selfEcho(bare, tags string) {
	upper := strings.ToUpper(bare)
	var cmd string
	switch {
	case strings.HasPrefix(upper, "PRIVMSG "):
		cmd = "PRIVMSG"
	case strings.HasPrefix(upper, "NOTICE "):
		cmd = "NOTICE"
	case strings.HasPrefix(upper, "TAGMSG "):
		cmd = "TAGMSG"
	default:
		return
	}

	// bare is "PRIVMSG #chan :text" — skip past the command word.
	rest := bare[len(cmd)+1:]
	var target, body string
	if cmd == "TAGMSG" {
		target = strings.TrimSpace(rest)
	} else {
		sp := strings.Index(rest, " ")
		if sp < 0 {
			return
		}
		target, body = rest[:sp], strings.TrimPrefix(rest[sp+1:], ":")
	}

	// Direct messages are persisted too, keyed to the conversation partner.
	// Anything that could carry a credential is never echoed, buffered or
	// logged: services targets and identify-style commands.
	if !c.isChannel(target) {
		if isSensitiveDM(target, body) {
			return
		}
	}

	c.mu.Lock()
	nick := c.currentNick
	username := c.net.Username
	c.mu.Unlock()
	if username == "" {
		username = nick
	}

	ts := time.Now().UTC().Format(time.RFC3339Nano)
	tagPart := "time=" + ts
	if tags != "" {
		tagPart = tags + ";" + tagPart
	}
	synthetic := fmt.Sprintf("@%s :%s!%s@korechat %s %s", tagPart, nick, username, cmd, rest)

	if cmd != "TAGMSG" {
		c.buffer(synthetic)
	}
	c.fanOut(synthetic)
	if c.logFn != nil && c.net.UserID != "" {
		c.logFn(c.net.UserID, c.net.ID, c.net.Name, nick, synthetic)
	}
}

// ─── Internal ─────────────────────────────────────────────────────────────────

// nextBackoff doubles the delay, capped at maxBackoff for the first few
// failures and at maxBackoffRepeated after that.
func nextBackoff(cur time.Duration, failures int) time.Duration {
	limit := maxBackoff
	if failures >= repeatedFailures {
		limit = maxBackoffRepeated
	}
	next := cur * 2
	if next > limit {
		next = limit
	}
	return next
}

// jitter spreads reconnects by up to +/-20% so many networks (or a flapping
// one) do not retry in lockstep and trip "reconnecting too fast" throttles.
func jitter(d time.Duration) time.Duration {
	if d <= 0 {
		return d
	}
	spread := int64(d) / 5
	return d - time.Duration(spread) + time.Duration(rand.Int63n(2*spread+1))
}

// readIRCLine reads one line of at most max bytes without its line ending.
// A longer line is consumed to its end and reported as tooLong so the caller
// can skip it instead of dropping the connection. Invalid UTF-8 is decoded as
// Latin-1, the usual legacy encoding on older networks.
func readIRCLine(r *bufio.Reader, max int) (line string, tooLong bool, err error) {
	var buf []byte
	for {
		chunk, isPrefix, rerr := r.ReadLine()
		if rerr != nil {
			return "", false, rerr
		}
		if !tooLong {
			if len(buf)+len(chunk) > max {
				tooLong = true
				buf = nil
			} else {
				buf = append(buf, chunk...)
			}
		}
		if !isPrefix {
			if tooLong {
				return "", true, nil
			}
			return decodeIRC(buf), false, nil
		}
	}
}

// decodeIRC returns b as a valid UTF-8 string.
func decodeIRC(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	runes := make([]rune, len(b))
	for i, x := range b {
		runes[i] = rune(x)
	}
	return string(runes)
}

// saslStep advances the SASL exchange with the server's (reassembled) payload,
// "" meaning the empty challenge sent as "+".
func (c *Conn) saslStep(mech, full string) {
	fail := func(format string, args ...interface{}) {
		log.Printf("bnc[%s]: SASL %s: "+format, append([]interface{}{c.net.ID, mech}, args...)...)
		c.sendRaw("AUTHENTICATE *")
	}
	switch mech {
	case "PLAIN":
		if full != "" {
			break
		}
		raw := "\x00" + c.net.SASLUsername + "\x00" + c.net.SASLPassword
		log.Printf("bnc[%s]: sending AUTHENTICATE PLAIN credentials (username=%q)", c.net.ID, c.net.SASLUsername)
		c.sendAuth(base64.StdEncoding.EncodeToString([]byte(raw)))

	case "EXTERNAL":
		if full != "" {
			break
		}
		if c.net.ClientCert == "" {
			// Nothing to do on our side: the server identifies us from the
			// certificate, which may be the one the server already knows.
			log.Printf("bnc[%s]: SASL EXTERNAL without a stored client certificate", c.net.ID)
		}
		// An empty authorization identity: the server derives it from the cert.
		c.sendRaw("AUTHENTICATE +")

	case "SCRAM-SHA-256":
		c.mu.Lock()
		step := c.scramStep
		sc := c.scram
		c.mu.Unlock()
		switch step {
		case 0:
			if full != "" {
				fail("unexpected server data")
				return
			}
			var err error
			sc, err = newSCRAMClient(c.net.SASLUsername, c.net.SASLPassword)
			if err != nil {
				fail("cannot start: %v", err)
				return
			}
			c.mu.Lock()
			c.scram, c.scramStep = sc, 1
			c.mu.Unlock()
			c.sendAuth(base64.StdEncoding.EncodeToString([]byte(sc.First())))
		case 1:
			data, err := base64.StdEncoding.DecodeString(full)
			if err != nil {
				fail("bad server-first message")
				return
			}
			final, err := sc.Final(string(data))
			if err != nil {
				fail("%v", err)
				return
			}
			c.mu.Lock()
			c.scramStep = 2
			c.mu.Unlock()
			c.sendAuth(base64.StdEncoding.EncodeToString([]byte(final)))
		case 2:
			data, err := base64.StdEncoding.DecodeString(full)
			if err != nil {
				fail("bad server-final message")
				return
			}
			if err := sc.Verify(string(data)); err != nil {
				fail("%v", err)
				return
			}
			c.mu.Lock()
			c.scramStep = 3
			c.mu.Unlock()
			c.sendRaw("AUTHENTICATE +")
		}

	default:
		c.sendRaw("AUTHENTICATE *")
		log.Printf("bnc[%s]: unsupported SASL mechanism %q", c.net.ID, mech)
	}
}

func (c *Conn) isRegistered() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.connected
}

// failRegistration marks a failure that retrying cannot fix: the connection
// stays down and the user is told why.
func (c *Conn) failRegistration(msg string) {
	c.mu.Lock()
	c.fatal = true
	tc := c.tcpConn
	c.mu.Unlock()
	log.Printf("bnc[%s]: fatal: %s", c.net.ID, msg)
	c.notice("⚠ " + msg + ". Not retrying; fix the network settings and reconnect.")
	c.store.SetStatus(c.net.ID, networks.StatusError, msg)
	if tc != nil {
		tc.Close()
	}
}

func (c *Conn) connectLoop() {
	for {
		c.mu.Lock()
		if c.stopped {
			c.mu.Unlock()
			return
		}
		c.mu.Unlock()

		c.dial()

		// dial() returns when the upstream disconnects.
		// Check if we should reconnect.
		c.mu.Lock()
		if c.stopped {
			c.mu.Unlock()
			return
		}
		if c.fatal {
			// Retrying cannot help (bad password, banned). Stay down until the
			// user edits the network, which starts a fresh Conn.
			c.mu.Unlock()
			return
		}
		c.retryCount++
		retry := c.retryCount
		backoff := jitter(c.backoff)
		c.mu.Unlock()

		// Exponential backoff
		log.Printf("bnc[%s]: reconnecting in %v (attempt %d)", c.net.ID, backoff, retry)
		c.store.SetStatus(c.net.ID, networks.StatusConnecting,
			fmt.Sprintf("reconnecting in %v… (attempt %d)", backoff, retry))
		c.notice(fmt.Sprintf("Reconnecting in %v… (attempt %d)", backoff, retry))

		select {
		case <-c.stopCh:
			return
		case <-time.After(backoff):
		}

		c.mu.Lock()
		c.backoff = nextBackoff(c.backoff, c.retryCount)
		c.mu.Unlock()
	}
}

func (c *Conn) dial() {
	c.isup.reset()
	addr := c.net.Addr()
	c.store.SetStatus(c.net.ID, networks.StatusConnecting, "")
	proto := "TCP"
	if c.net.TLS {
		proto = "TLS"
	}
	c.notice(fmt.Sprintf("Connecting to %s (%s) via %s…", c.net.Name, addr, proto))

	var tc net.Conn
	var err error
	if c.net.TLS {
		tc, err = tls.DialWithDialer(
			&net.Dialer{
				Timeout:   dialTimeout,
				KeepAlive: 60 * time.Second,
			},
			"tcp", addr,
			c.tlsConfig(),
		)
	} else {
		tc, err = (&net.Dialer{
			Timeout:   dialTimeout,
			KeepAlive: 60 * time.Second,
		}).Dial("tcp", addr)
	}
	if err != nil {
		msg := fmt.Sprintf("Failed to connect to %s: %v", addr, err)
		log.Printf("bnc[%s]: %s", c.net.ID, msg)
		c.store.SetStatus(c.net.ID, networks.StatusError, msg)
		c.notice(msg)
		return
	}

	c.mu.Lock()
	c.tcpConn = tc
	c.connected = false
	c.nickRetries = 0
	c.currentNick = c.net.Nick
	c.saslDone = false
	c.capQueue = nil
	c.capInflight = false
	c.serverCaps = make(map[string]bool)
	c.capValues = make(map[string]string)
	c.avatars = make(map[string]string)
	c.avatarSub = false
	c.avatarPub = nil
	c.capEnded = false
	c.saslMech, c.scram, c.scramStep, c.authBuf = "", nil, 0, ""
	c.ackedCaps = make(map[string]bool)
	c.mu.Unlock()

	log.Printf("bnc[%s]: %s connected to %s", c.net.ID, proto, addr)

	// IRC registration — always negotiate CAP so we can conditionally use SASL
	c.sendRaw("CAP LS 302")
	// A silent server (or a SASL exchange that never completes) must not stall
	// registration forever.
	capTimer := time.AfterFunc(capTimeout, func() {
		c.mu.Lock()
		stale := c.tcpConn != tc || c.capEnded
		c.mu.Unlock()
		if stale {
			return
		}
		log.Printf("bnc[%s]: CAP negotiation timed out after %v, sending CAP END", c.net.ID, capTimeout)
		c.endCap()
	})
	defer capTimer.Stop()
	if c.net.Password != "" {
		c.sendRaw("PASS :" + c.net.Password)
	}
	c.sendRaw(fmt.Sprintf("NICK %s", c.currentNick))
	c.sendRaw(fmt.Sprintf("USER %s 0 * :%s", c.net.Username, c.net.Realname))
	// CAP END is deferred until after SASL if we need it; intercept() handles it

	c.readLoop(tc)

	// Clean up
	c.mu.Lock()
	c.tcpConn = nil
	c.connected = false
	c.mu.Unlock()
}

func (c *Conn) readLoop(tc net.Conn) {
	// No read deadline set here — we keep the connection alive via our own
	// Keepalive: send PING every keepaliveInterval.
	// If we haven't received ANY data from the server within keepaliveTimeout,
	// the upstream is considered dead and we close the connection.
	// We track lastPong but also reset it on any incoming server traffic so
	// that active channels (with lots of messages) never false-trigger.
	c.mu.Lock()
	c.lastPong = time.Now()
	c.mu.Unlock()

	kaStop := make(chan struct{})
	go func() {
		ticker := time.NewTicker(keepaliveInterval)
		defer ticker.Stop()
		for {
			select {
			case <-kaStop:
				return
			case <-c.stopCh:
				return
			case <-ticker.C:
				c.mu.Lock()
				last := c.lastPong
				c.mu.Unlock()
				// Check timeout BEFORE sending the next PING.
				// This means: if we haven't received any data since our
				// PREVIOUS ping interval, the connection is dead.
				// Sending PING first then immediately checking gave the
				// server zero time to respond.
				if time.Since(last) > keepaliveTimeout {
					log.Printf("bnc[%s]: keepalive timeout — closing upstream", c.net.ID)
					tc.Close()
					return
				}
				c.sendRaw(fmt.Sprintf("PING :%d", time.Now().UnixMilli()))
			}
		}
	}()
	defer close(kaStop)

	reader := bufio.NewReaderSize(tc, 4096)

	// Track active chathistory BATCH IDs so we can suppress re-logging of
	// messages the server sends in response to our CHATHISTORY request.
	// Those messages are already in the DB from when they were first received;
	// logging them again on every reconnect/rejoin multiplies DB entries.
	chathistoryBatches := make(map[string]bool)

	var readErr error
	for {
		select {
		case <-c.stopCh:
			tc.Close()
			return
		default:
		}

		line, tooLong, err := readIRCLine(reader, maxLineBytes)
		if err != nil {
			readErr = err
			break
		}
		if tooLong {
			log.Printf("bnc[%s]: skipped an oversized line (over %d bytes)", c.net.ID, maxLineBytes)
			continue
		}
		// Raw receive log — redact AUTHENTICATE credential lines
		if c.ircDebug {
			logLine := line
			if strings.HasPrefix(strings.ToUpper(line), "AUTHENTICATE ") && line != "AUTHENTICATE +" {
				logLine = "AUTHENTICATE <redacted>"
			}
			log.Printf("bnc[%s] ← %s", c.net.ID, logLine)
		}
		// Any incoming data resets the keepalive timer — we only care that
		// the TCP connection is alive, not specifically that PONG arrived.
		c.mu.Lock()
		c.lastPong = time.Now()
		c.mu.Unlock()

		// Maintain chathistory batch membership before any other processing.
		inHistoryBatch := false
		if sign, id, btype := parseBatchLine(line); sign == "+" {
			if strings.EqualFold(btype, "chathistory") {
				chathistoryBatches[id] = true
			}
		} else if sign == "-" {
			delete(chathistoryBatches, id)
		} else if bid := parseBatchTag(line); bid != "" {
			inHistoryBatch = chathistoryBatches[bid]
		}

		c.intercept(line)
		if c.isDuplicateNick(line) {
			continue
		}
		// Chathistory batch messages are already in Postgres from when they
		// were first received. Skip buffering them so the ring buffer only
		// holds live messages — otherwise the same message ends up in the
		// buffer twice (once live, once via the next chathistory replay) and
		// shows as a duplicate on reconnect. Still fanOut so currently-open
		// sessions see the history delivered by the server on join.
		// Stamp once so the ring buffer, the live fan-out and the Postgres log
		// all agree on the timestamp when the server sends no server-time.
		if !inHistoryBatch {
			line = stampReceiveTime(line)
			// TAGMSG (typing, reactions) is live-only. Reactions are kept in
			// the database and typing is meaningless once it has passed.
			if !isTagmsgLine(line) {
				c.buffer(line)
			}
		}
		reached := c.fanOutCount(line)
		// Nobody has the page open: tell the person's other devices, if they
		// asked to be told. Not for replayed history.
		if reached == 0 && !inHistoryBatch {
			if fn := c.manager.pushFunc(); fn != nil && c.net.UserID != "" {
				if ev, ok := c.pushEventFor(line, time.Now()); ok {
					fn(ev)
				}
			}
		}
		// Persist loggable events for the network owner.
		// Log chathistory batch messages too — they may be messages the BNC
		// missed while disconnected and this is the first time we're seeing
		// them. The INSERT uses ON CONFLICT DO NOTHING so already-logged
		// messages from normal live traffic are silently skipped.
		if c.logFn != nil && c.net.UserID != "" {
			// Inside a CHATHISTORY batch only log PRIVMSG/NOTICE — UnrealIRCd
			// stores all event types (JOIN/PART/QUIT/MODE) in its history and
			// we don't want those cluttering the Postgres log or corrupting the
			// unique-dedup key.  Live-traffic events (outside a batch) are
			// always logged regardless of type.
			if !inHistoryBatch || isChatHistoryText(line) {
				c.logFn(c.net.UserID, c.net.ID, c.net.Name, c.nickNow(), line)
			}
		}
	}

	if err := readErr; err != nil && err != io.EOF {
		msg := fmt.Sprintf("Connection to %s lost: %v", c.net.Name, err)
		log.Printf("bnc[%s]: %s", c.net.ID, msg)
		c.store.SetStatus(c.net.ID, networks.StatusError, msg)
		c.notice(msg)
	} else {
		log.Printf("bnc[%s]: upstream closed connection cleanly", c.net.ID)
		c.store.SetStatus(c.net.ID, networks.StatusDisconnected, "")
		c.notice("Connection to " + c.net.Name + " closed.")
	}

	// Synthesise a QUIT so browser clients clean up channel membership
	c.mu.Lock()
	nick := c.currentNick
	c.mu.Unlock()
	quitLine := fmt.Sprintf(":%s!%s@%s QUIT :Connection lost",
		nick, c.net.Username, c.net.Host)
	c.buffer(quitLine)
	c.fanOut(quitLine)
}

// intercept handles proxy-level concerns: PING/PONG, nick tracking,
// auto-join on 001, error handling. Does NOT forward to browser directly.
func (c *Conn) intercept(line string) {
	// Strip IRCv3 message tags (@tag=value ...) before parsing.
	// Tags are always the first token when present, starting with '@'.
	if strings.HasPrefix(line, "@") {
		if sp := strings.Index(line, " "); sp >= 0 {
			line = strings.TrimLeft(line[sp+1:], " ")
		} else {
			return // tags-only line, nothing to parse
		}
	}

	// Split fully (not SplitN) so CAP/KICK/etc. multi-field commands parse correctly.
	// For the trailing parameter (prefixed with ":") we keep it as-is; callers strip ":".
	parts := strings.Split(line, " ")
	if len(parts) < 2 {
		return
	}
	idx := 0
	if strings.HasPrefix(parts[0], ":") {
		idx = 1
	}
	if len(parts) <= idx {
		return
	}
	cmd := strings.ToUpper(parts[idx])

	if cmd == "303" || cmd == "730" || cmd == "731" {
		trailing := ""
		if i := strings.Index(line[1:], " :"); i >= 0 {
			trailing = line[i+3:]
		}
		c.presence.handle(cmd, trailing, time.Now())
	}

	switch cmd {
	case "PING":
		token := ""
		if len(parts) > idx+1 {
			token = strings.TrimPrefix(parts[idx+1], ":")
		}
		c.sendRaw("PONG :" + token)

	case "METADATA", "761":
		if nick, url, ok := parseAvatarMetadata(line); ok {
			c.mu.Lock()
			if url == "" {
				delete(c.avatars, nick)
			} else {
				c.avatars[nick] = url
			}
			c.mu.Unlock()
		}

	case "764", "765", "767", "768", "769", "773", "774", "775":
		// The older metadata replies for a refused change. Logged so that
		// "published our avatar" can be checked against what the server said.
		log.Printf("bnc[%s]: the server refused a metadata change: %s", c.net.ID, line)

	case "FAIL":
		if len(parts) > idx+1 && strings.EqualFold(parts[idx+1], "METADATA") {
			log.Printf("bnc[%s]: the server refused a metadata change: %s", c.net.ID, line)
		}

	case "PONG":
		// Server replied to our keepalive PING — connection is alive
		c.mu.Lock()
		c.lastPong = time.Now()
		c.mu.Unlock()

	case "CAP":
		// Format: :server CAP <nick> <subcommand> [*] :<caps>
		if len(parts) < idx+3 {
			break
		}
		sub := strings.ToUpper(parts[idx+2])

		// Collect caps list and continuation marker
		isContinuation := false
		caps := ""
		for i := idx + 3; i < len(parts); i++ {
			if parts[i] == "*" {
				isContinuation = true
			} else if strings.HasPrefix(parts[i], ":") {
				caps = strings.TrimPrefix(strings.Join(parts[i:], " "), ":")
				break
			}
		}

		useSASL := c.net.SASLMechanism != ""

		switch sub {
		case "LS":
			// Accumulate advertised caps across multiline responses
			for _, cap := range strings.Fields(caps) {
				// Caps may have values: "cap=value" — store just the name
				name, val, _ := strings.Cut(cap, "=")
				c.mu.Lock()
				c.serverCaps[strings.ToLower(name)] = true
				c.capValues[strings.ToLower(name)] = val
				c.mu.Unlock()
			}
			if isContinuation {
				log.Printf("bnc[%s]: CAP LS (partial): %s", c.net.ID, caps)
				break // more lines coming
			}
			c.mu.Lock()
			allCaps := make([]string, 0, len(c.serverCaps))
			for k := range c.serverCaps {
				allCaps = append(allCaps, k)
			}
			c.mu.Unlock()
			log.Printf("bnc[%s]: CAP LS final, server advertises: %v", c.net.ID, allCaps)
			c.fanOut(c.offeredNotice())

			// Request only caps the server advertised, which avoids a bulk
			// NAK and individual retries for unsupported ones.
			c.mu.Lock()
			serverCapsSnap := make(map[string]bool, len(c.serverCaps))
			for k, v := range c.serverCaps {
				serverCapsSnap[k] = v
			}
			c.mu.Unlock()
			wantCaps := wantedCaps(serverCapsSnap, useSASL)
			if len(wantCaps) == 0 {
				// Nothing we want is on offer. A CAP REQ with an empty list
				// would wait for an ACK that never comes, so finish at once.
				log.Printf("bnc[%s]: server offers none of the wanted caps", c.net.ID)
				c.finishCapNegotiation(useSASL, "")
				break
			}
			log.Printf("bnc[%s]: CAP REQ: %v", c.net.ID, wantCaps)
			c.sendRaw("CAP REQ :" + strings.Join(wantCaps, " "))

		case "ACK":
			// Record which caps were granted
			for _, cap := range strings.Fields(caps) {
				c.mu.Lock()
				if strings.HasPrefix(cap, "-") {
					// "-cap" means the capability was disabled, not acquired.
					delete(c.ackedCaps, strings.ToLower(strings.TrimPrefix(cap, "-")))
				} else {
					c.ackedCaps[strings.ToLower(cap)] = true
				}
				c.mu.Unlock()
			}
			if c.hasMetadata() {
				c.mu.Lock()
				first := !c.avatarSub
				c.avatarSub = true
				c.mu.Unlock()
				if first {
					c.sendRaw("METADATA * SUB avatar")
					go c.publishAvatar(false) // agreed after we registered: publish now
				}
			}
			c.mu.Lock()
			ackedList := make([]string, 0, len(c.ackedCaps))
			for k := range c.ackedCaps {
				ackedList = append(ackedList, k)
			}
			// This ACK resolves the current inflight REQ
			c.capInflight = false
			var nextCap string
			if len(c.capQueue) > 0 {
				nextCap = c.capQueue[0]
				c.capQueue = c.capQueue[1:]
				c.capInflight = true
			}
			queueLen := len(c.capQueue)
			c.mu.Unlock()
			log.Printf("bnc[%s]: CAP ACK, now have: %v (queue remaining=%d)", c.net.ID, ackedList, queueLen)
			c.fanOut(c.capsNotice())

			if nextCap != "" {
				// More caps to request — send next one
				c.sendRaw("CAP REQ :" + nextCap)
			} else {
				c.finishCapNegotiation(useSASL, "")
			}

		case "NAK":
			log.Printf("bnc[%s]: CAP NAK for: %s — retrying individually", c.net.ID, caps)
			nakCaps := strings.Fields(caps)
			if len(nakCaps) > 1 {
				// Bulk NAK — queue remaining caps, send first one now
				c.mu.Lock()
				c.capQueue = append(c.capQueue, nakCaps[1:]...)
				c.capInflight = true
				c.mu.Unlock()
				c.sendRaw("CAP REQ :" + nakCaps[0])
			} else {
				// Single cap rejected
				log.Printf("bnc[%s]: cap %q not supported", c.net.ID, caps)
				if useSASL && strings.Contains(caps, "sasl") {
					c.notice("⚠ Server rejected SASL capability — connected without authentication")
				}
				c.mu.Lock()
				c.capInflight = false
				var nextCap string
				if len(c.capQueue) > 0 {
					nextCap = c.capQueue[0]
					c.capQueue = c.capQueue[1:]
					c.capInflight = true
				}
				c.mu.Unlock()

				if nextCap != "" {
					c.sendRaw("CAP REQ :" + nextCap)
				} else {
					c.finishCapNegotiation(useSASL, " (via NAK)")
				}
			}

		case "NEW":
			// cap-notify: the server now offers more capabilities. Request the
			// ones we want and do not already have.
			newCaps := map[string]bool{}
			for _, cap := range strings.Fields(caps) {
				name, val, _ := strings.Cut(cap, "=")
				name = strings.ToLower(name)
				c.mu.Lock()
				c.serverCaps[name] = true
				c.capValues[name] = val
				c.mu.Unlock()
				newCaps[name] = true
			}
			var req []string
			for _, w := range wantedCaps(newCaps, useSASL) {
				if !c.hasAckedCap(w) && w != "sasl" { // SASL only happens during registration
					req = append(req, w)
				}
			}
			if len(req) > 0 {
				log.Printf("bnc[%s]: CAP NEW, requesting %v", c.net.ID, req)
				c.sendRaw("CAP REQ :" + strings.Join(req, " "))
			}

		case "DEL":
			// The server withdrew capabilities; forget them.
			for _, cap := range strings.Fields(caps) {
				name := strings.ToLower(strings.SplitN(cap, "=", 2)[0])
				c.mu.Lock()
				delete(c.serverCaps, name)
				delete(c.capValues, name)
				delete(c.ackedCaps, name)
				c.mu.Unlock()
			}
		}

	case "AUTHENTICATE":
		payload := ""
		if len(parts) > idx+1 {
			payload = strings.TrimPrefix(parts[idx+1], ":")
		}
		log.Printf("bnc[%s]: AUTHENTICATE payload length %d", c.net.ID, len(payload))
		// Server payloads arrive in chunks of 400 bytes; a shorter chunk or a
		// lone "+" after full chunks ends the message.
		c.mu.Lock()
		if payload != "+" && len(payload) == 400 {
			c.authBuf += payload
			c.mu.Unlock()
			break
		}
		full := c.authBuf
		if payload != "+" {
			full += payload
		}
		c.authBuf = ""
		mech := c.saslMech
		c.mu.Unlock()
		if mech == "" {
			mech = strings.ToUpper(c.net.SASLMechanism)
		}
		c.saslStep(mech, full)

	case "900": // RPL_LOGGEDIN
		c.mu.Lock()
		alreadyDone := c.saslDone
		c.saslDone = true
		c.mu.Unlock()
		if !alreadyDone {
			log.Printf("bnc[%s]: SASL logged in (900)", c.net.ID)
			c.notice("✓ SASL authentication successful")
			c.endCap()
		}

	case "901": // RPL_LOGGEDOUT — shouldn't happen during connect
		break

	case "902", "903", "904", "905", "906", "907":
		// 902 = ERR_NICKLOCKED, 903 = RPL_SASLSUCCESS, 904 = ERR_SASLFAIL
		// 905 = ERR_SASLTOOLONG, 906 = ERR_SASLABORTED, 907 = ERR_SASLALREADY
		if cmd == "903" {
			c.mu.Lock()
			alreadyDone := c.saslDone
			c.saslDone = true
			c.mu.Unlock()
			if !alreadyDone {
				// Some servers send 903 without 900
				log.Printf("bnc[%s]: SASL success (903)", c.net.ID)
				c.notice("✓ SASL authentication successful")
				c.endCap()
			} else {
				log.Printf("bnc[%s]: SASL 903 received (CAP END already sent via 900)", c.net.ID)
			}
		} else {
			msg := ""
			if len(parts) > idx+1 {
				msg = parts[len(parts)-1]
				msg = strings.TrimPrefix(msg, ":")
			}
			log.Printf("bnc[%s]: SASL error %s: %s", c.net.ID, cmd, msg)
			if c.net.RequireSASL {
				c.abortSASL(fmt.Sprintf("SASL failed (%s): %s", cmd, msg))
				break
			}
			c.notice(fmt.Sprintf("⚠ SASL failed (%s): %s, connected without authentication", cmd, msg))
			c.endCap()
		}

	case "421":
		// A server with no CAP support answers CAP LS with 421. There is then
		// nothing to negotiate and no CAP END to send.
		if len(parts) > idx+2 && strings.EqualFold(parts[idx+2], "CAP") {
			c.mu.Lock()
			c.capEnded = true
			c.mu.Unlock()
		}

	case "005":
		if tokens, ok := parseISupportLine(line); ok {
			c.isup.apply(tokens)
			c.fanOut(":*bnc* NOTICE * :isupport:" + c.isup.Summary())
		}

	case "001":
		// Registration complete
		nick := ""
		if len(parts) > idx+1 {
			nick = parts[idx+1]
		}
		c.presence.reset()
		c.mu.Lock()
		c.currentNick = nick
		c.connected = true
		c.backoff = initialBackoff // reset backoff on successful connect
		c.retryCount = 0           // reset retry counter
		// Snapshot dynamic channels joined before this reconnect
		prevChans := make([]string, 0, len(c.joinedChans))
		for ch := range c.joinedChans {
			prevChans = append(prevChans, ch)
		}
		// Re-seed joinedChans from prevChans immediately so that any Subscribe
		// call during the reconnect window (before JOIN confirmations arrive)
		// still announces the full channel list.  JOIN confirmations are
		// idempotent; PART/KICK will correct any channels that fail to rejoin.
		c.joinedChans = make(map[string]bool)
		for _, ch := range prevChans {
			c.joinedChans[ch] = true
		}
		// Clear the server message buffer so replayed welcome/MOTD sequences
		// from a previous connection session don't accumulate alongside the
		// fresh session's messages. Per-channel buffers are preserved.
		c.buffers["__server__"] = newRingBuffer(BufferSize)
		c.mu.Unlock()

		c.store.SetStatus(c.net.ID, networks.StatusConnected, "")
		log.Printf("bnc[%s]: registered on %s as %s", c.net.ID, c.net.Name, nick)
		// Notify all currently-connected browser sessions that the upstream
		// is now connected. Without this, sessions that were open during a
		// BNC reconnect never learn the connection came back up — their UI
		// stays stuck showing "disconnected" even though the WS is alive.
		c.fanOut(fmt.Sprintf(":*bnc* NOTICE * :status:connected"))
		c.fanOut(fmt.Sprintf(":*bnc* NOTICE * :replay-done nick:%s", nick))
		c.publishAvatar(false)

		// Execute OnConnect perform commands, then rejoin all channels.
		// Small initial delay lets the server finish its welcome burst.
		go func() {
			log.Printf("bnc[%s]: auto-join goroutine started, sleeping 500ms", c.net.ID)
			time.Sleep(500 * time.Millisecond)

			// Run perform commands (slash commands like /msg, /oper, etc.)
			c.mu.Lock()
			cmds := make([]string, len(c.net.OnConnect))
			copy(cmds, c.net.OnConnect)
			currentNick := c.currentNick
			c.mu.Unlock()

			for _, cmd := range cmds {
				cmd = strings.TrimSpace(cmd)
				if cmd == "" {
					continue
				}
				raw := performToRaw(cmd, currentNick)
				if raw == "" {
					log.Printf("bnc[%s]: perform: skipping unrecognised command: %q", c.net.ID, cmd)
					continue
				}
				c.sendRaw(raw)
				log.Printf("bnc[%s]: perform: %s", c.net.ID, raw)
			}

			// Brief pause after perform commands before joining channels,
			// giving NickServ/ChanServ time to process authentication.
			if len(cmds) > 0 {
				time.Sleep(800 * time.Millisecond)
			}

			// Build deduplicated join list: configured auto-join + previously
			// joined dynamic channels (e.g. from /join during a prior session).
			seen := make(map[string]bool)
			var chans []string
			addChan := func(ch string) {
				ch = strings.TrimSpace(ch)
				if ch == "" {
					return
				}
				ch = c.withChanPrefix(ch)
				if !seen[ch] {
					seen[ch] = true
					chans = append(chans, ch)
				}
			}
			c.mu.Lock()
			for _, ch := range c.net.AutoJoin {
				addChan(ch)
			}
			c.mu.Unlock()
			for _, ch := range prevChans {
				addChan(ch)
			}

			log.Printf("bnc[%s]: joining %d channel(s): %v", c.net.ID, len(chans), chans)
			for _, ch := range chans {
				c.sendRaw("JOIN " + ch)
			}
		}()

	case "464", "465":
		// ERR_PASSWDMISMATCH / ERR_YOUREBANNEDCREEP: reconnecting will fail
		// the same way and risks a longer ban, so stop and say why.
		msg := "Server rejected the connection password"
		if cmd == "465" {
			msg = "Banned from this server"
		}
		if t := strings.TrimPrefix(parts[len(parts)-1], ":"); len(parts) > idx+1 && t != "" {
			msg += ": " + t
		}
		c.failRegistration(msg)

	case "432":
		// ERR_ERRONEUSNICKNAME: the nick has characters or a length the server
		// refuses. Try the alternate nick once, then give up. After
		// registration it is just the answer to a /nick the user typed.
		if c.isRegistered() {
			break
		}
		c.mu.Lock()
		tried := c.altTried
		c.altTried = true
		alt := c.net.AltNick
		c.mu.Unlock()
		if tried || alt == "" {
			c.failRegistration("Server refused the nickname " + c.net.Nick)
			break
		}
		c.mu.Lock()
		c.currentNick = alt
		c.mu.Unlock()
		c.notice("⚠ Nickname refused, trying " + alt)
		c.sendRaw("NICK " + alt)

	case "433", "436", "437":
		// ERR_NICKNAMEINUSE, ERR_NICKCOLLISION, ERR_UNAVAILRESOURCE
		// 437 is also the reply to joining a channel that is temporarily
		// unavailable, so 436/437 only mean "pick another nick" during
		// registration.
		if cmd != "433" && c.isRegistered() {
			break
		}
		c.mu.Lock()
		c.nickRetries++
		retries := c.nickRetries
		altNick := c.net.AltNick
		baseNick := c.net.Nick
		c.mu.Unlock()

		var next string
		if retries == 1 && altNick != "" {
			next = altNick
		} else {
			next = baseNick + strings.Repeat("_", retries)
		}
		c.mu.Lock()
		c.currentNick = next
		c.mu.Unlock()
		c.sendRaw("NICK " + next)

	case "NICK":
		// Track our own nick changes
		from := ""
		if strings.HasPrefix(parts[0], ":") {
			raw := parts[0][1:]
			if i := strings.Index(raw, "!"); i >= 0 {
				from = raw[:i]
			} else {
				from = raw
			}
		}
		c.mu.Lock()
		if from == c.currentNick && len(parts) > idx+1 {
			c.currentNick = strings.TrimPrefix(parts[idx+1], ":")
		}
		c.mu.Unlock()

	case "JOIN":
		from := nickFrom(parts[0])
		c.mu.Lock()
		me := c.currentNick
		c.mu.Unlock()
		if from == me && len(parts) > idx {
			ch := strings.TrimPrefix(parts[idx+1], ":")
			c.markJoined(ch)
			c.saveJoinedChans()
			// Request server-side scrollback if chathistory is negotiated
			go func() {
				// Small delay to let the server finish sending its JOIN burst (353, 366, etc.)
				time.Sleep(300 * time.Millisecond)
				c.requestHistory(ch)
			}()
		}

	case "PART", "KICK":
		// Track channel membership for reconnect rejoining
		from := nickFrom(parts[0])
		c.mu.Lock()
		me := c.currentNick
		c.mu.Unlock()
		var ch string
		if len(parts) > idx {
			ch = parts[idx+1]
		}
		if cmd == "KICK" && len(parts) > idx+1 {
			// KICK #chan nick :reason — parts[idx+2] is the target
			if len(parts) > idx+2 {
				target := parts[idx+2]
				if target == me {
					c.markParted(ch)
					c.saveJoinedChans()
				}
			}
		} else if from == me {
			c.markParted(ch)
			c.saveJoinedChans()
		}

	case "471", "473", "474", "475", "477", "485":
		// JOIN error numerics — log them so we can diagnose auto-join failures
		// 471=channel full, 473=invite only, 474=banned, 475=key required
		// 477=need registered nick, 485=cannot join (unaffiliated)
		errChan := ""
		if len(parts) > idx+2 {
			errChan = parts[idx+2]
		}
		errMsg := ""
		if len(parts) > idx+3 {
			errMsg = strings.TrimPrefix(parts[len(parts)-1], ":")
		}
		log.Printf("bnc[%s]: JOIN error %s for %s: %s", c.net.ID, cmd, errChan, errMsg)

	case "ERROR":
		log.Printf("bnc[%s]: server ERROR: %s", c.net.ID, line)
		c.store.SetStatus(c.net.ID, networks.StatusError, line)
	}
}

// buffer stores a line in the appropriate ring buffer.
// Channel messages go to the channel buffer, direct messages to a per
// conversation buffer and everything else to __server__.
// Membership events (JOIN/PART/QUIT/KICK/MODE) are not buffered — they are
// ephemeral state changes that have no value when replayed. Replaying them
// causes phantom join/mode events on every browser reconnect with misleading
// timestamps. Message content (PRIVMSG/NOTICE) is what the BNC replay is for.
func (c *Conn) buffer(line string) {
	// Determine target channel (if any) from the line
	// PRIVMSG/NOTICE/JOIN/PART/KICK/TOPIC/MODE lines have a channel target
	chan_ := channelFromLineWith(line, c.isChannel)

	// Stamp @time if the caller has not already, so replayed lines always
	// carry a timestamp.
	line = stampReceiveTime(line)

	c.mu.Lock()
	defer c.mu.Unlock()

	key := "__server__"
	if chan_ != "" {
		key = c.isup.Fold(chan_)
	} else if partner := dmPartner(line, c.currentNick, c.isChannel); partner != "" {
		// Direct messages get their own buffer per conversation so server
		// noise cannot evict them and the 001 reset of __server__ keeps them.
		key = dmKeyPrefix + partner
	}
	if c.buffers[key] == nil {
		c.buffers[key] = newRingBuffer(BufferSize)
	}
	c.buffers[key].Push(line)
}

// isChannel reports whether name is a channel on this network, using the
// server's CHANTYPES once known.
func (c *Conn) isChannel(name string) bool { return c.isup.IsChannel(name) }

// withChanPrefix adds a channel prefix to a bare name ("chat" -> "#chat"),
// leaving names that already start with a channel type untouched.
func (c *Conn) withChanPrefix(name string) string {
	if c.isChannel(name) {
		return name
	}
	return "#" + name
}

// markJoined records a joined channel, replacing any entry that differs only
// by case so "#Foo" and "#foo" are one channel.
func (c *Conn) markJoined(ch string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	f := c.isup.Fold(ch)
	for existing := range c.joinedChans {
		if c.isup.Fold(existing) == f {
			delete(c.joinedChans, existing)
		}
	}
	c.joinedChans[ch] = true
}

// markParted forgets a channel regardless of how its case was spelled.
func (c *Conn) markParted(ch string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	f := c.isup.Fold(ch)
	for existing := range c.joinedChans {
		if c.isup.Fold(existing) == f {
			delete(c.joinedChans, existing)
		}
	}
}

// clampChatHistoryLimit lowers the trailing numeric limit of a CHATHISTORY
// command to max. max <= 0 means no advertised limit.
func clampChatHistoryLimit(line string, max int) string {
	if max <= 0 {
		return line
	}
	idx := strings.LastIndex(line, " ")
	if idx < 0 {
		return line
	}
	n, err := strconv.Atoi(strings.TrimSpace(line[idx+1:]))
	if err != nil || n <= max {
		return line
	}
	return line[:idx+1] + strconv.Itoa(max)
}

// capTimeout bounds how long registration may wait on CAP negotiation (or
// SASL) before the BNC gives up waiting and sends CAP END.
var capTimeout = 20 * time.Second

// desiredCaps are the IRCv3 capabilities the BNC asks for. The frontend
// ignores commands it does not know and reads only the leading channel
// parameter of JOIN, so these are safe to add. userhost-in-names and
// labeled-response are deliberately absent: they change NAMES nick format and
// require label tracking the client does not have.
var desiredCaps = []string{
	"batch",
	"server-time",
	"message-tags",
	"echo-message",
	"chathistory",
	"multi-prefix",
	"account-tag",
	"extended-join",
	"away-notify",
	"chghost",
	"setname",
	"cap-notify",
	"draft/message-redaction",
	metadataNotifyCap,
}

// wantedCaps returns the caps from desiredCaps (plus sasl when useSASL) that
// the server offers, preferring the draft name for chathistory and choosing
// whichever name of the metadata capability the server has.
func wantedCaps(offered map[string]bool, useSASL bool) []string {
	want := append([]string(nil), desiredCaps...)
	if useSASL {
		want = append(want, "sasl")
	}
	var out []string
	for _, cap := range want {
		if offered[cap] {
			out = append(out, cap)
		} else if cap == "chathistory" && offered["draft/chathistory"] {
			out = append(out, "draft/chathistory")
		}
	}
	// Metadata: the current name if the server has it, else the older one.
	if offered[metadataCap] {
		out = append(out, metadataCap)
	} else if offered[metadataCapOld] {
		out = append(out, metadataCapOld)
	}
	return out
}

// chooseSASLMech returns the mechanism to use given the configured one and the
// sasl= value from CAP LS (empty when the server did not list mechanisms, in
// which case the configured one is tried). It returns "" and a reason when the
// server lists mechanisms and the configured one is not among them.
func chooseSASLMech(configured, offered string) (mech, why string) {
	want := strings.ToUpper(configured)
	if strings.TrimSpace(offered) == "" {
		return want, ""
	}
	var list []string
	for _, m := range strings.Split(offered, ",") {
		m = strings.ToUpper(strings.TrimSpace(m))
		if m == want {
			return want, ""
		}
		list = append(list, m)
	}
	return "", fmt.Sprintf("the server does not offer SASL %s (it offers %s)", want, strings.Join(list, ", "))
}

// saslUnavailable handles SASL being impossible for this connection: abort and
// retry when the network requires SASL, otherwise carry on unauthenticated.
func (c *Conn) saslUnavailable(why string) {
	if c.net.RequireSASL {
		c.abortSASL("SASL is required but " + why)
		return
	}
	c.notice("⚠ SASL skipped: " + why)
	c.endCap()
}

// abortSASL drops the connection so the reconnect loop tries again, used when
// the network requires SASL and it did not succeed.
func (c *Conn) abortSASL(msg string) {
	c.mu.Lock()
	tc := c.tcpConn
	c.mu.Unlock()
	log.Printf("bnc[%s]: %s", c.net.ID, msg)
	c.notice("⚠ " + msg + ". Disconnecting and retrying.")
	c.store.SetStatus(c.net.ID, networks.StatusError, msg)
	if tc != nil {
		tc.Close()
	}
}

// tlsConfig builds the client TLS settings for this network.
func (c *Conn) tlsConfig() *tls.Config {
	cfg := &tls.Config{
		ServerName:         c.net.Host,
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: c.net.TLSInsecure,
	}
	if c.net.ClientCert != "" && c.net.ClientKey != "" {
		cert, err := tls.X509KeyPair([]byte(c.net.ClientCert), []byte(c.net.ClientKey))
		if err != nil {
			log.Printf("bnc[%s]: ignoring invalid client certificate: %v", c.net.ID, err)
		} else {
			cfg.Certificates = []tls.Certificate{cert}
		}
	}
	return cfg
}

// sendAuth sends a base64 payload as AUTHENTICATE lines of at most 400 bytes,
// ending with "+" when the payload is empty or a multiple of 400.
func (c *Conn) sendAuth(b64 string) {
	if b64 == "" {
		c.sendRaw("AUTHENTICATE +")
		return
	}
	for len(b64) > 0 {
		n := len(b64)
		if n > 400 {
			n = 400
		}
		c.sendRaw("AUTHENTICATE " + b64[:n])
		b64 = b64[n:]
		if len(b64) == 0 && n == 400 {
			c.sendRaw("AUTHENTICATE +")
		}
	}
}

// endCap sends CAP END once per connection.
func (c *Conn) endCap() {
	c.mu.Lock()
	if c.capEnded {
		c.mu.Unlock()
		return
	}
	c.capEnded = true
	c.mu.Unlock()
	c.sendRaw("CAP END")
}

// finishCapNegotiation runs once every requested capability has been ACKed or
// NAKed: authenticate if SASL was granted, otherwise end negotiation. It does
// nothing after registration, so a later CAP NEW cannot restart SASL.
func (c *Conn) finishCapNegotiation(useSASL bool, via string) {
	c.mu.Lock()
	registered := c.connected
	c.mu.Unlock()
	if registered {
		return
	}
	if useSASL && c.hasAckedCap("sasl") {
		c.mu.Lock()
		offered := c.capValues["sasl"]
		c.mu.Unlock()
		mech, why := chooseSASLMech(c.net.SASLMechanism, offered)
		if mech == "" {
			c.saslUnavailable(why)
			return
		}
		c.mu.Lock()
		c.saslMech = mech
		c.mu.Unlock()
		log.Printf("bnc[%s]: CAP negotiation complete%s, sending AUTHENTICATE %s", c.net.ID, via, mech)
		c.sendRaw("AUTHENTICATE " + mech)
		return
	}
	if useSASL {
		c.saslUnavailable("the server does not offer SASL")
		return
	}
	log.Printf("bnc[%s]: CAP negotiation complete%s, sending CAP END", c.net.ID, via)
	c.endCap()
}

// nickNow returns the nick currently in use on this connection.
func (c *Conn) nickNow() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.currentNick
}

// dmKeyPrefix marks ring buffer keys that hold a direct message conversation.
// Channel names never start with it.
const dmKeyPrefix = "dm:"

// dmPartner returns the lowercased conversation partner of a user-to-user
// PRIVMSG or NOTICE line: the sender for incoming messages, the target for
// our own (echoed) messages. Returns "" for channel messages, server notices
// (prefix without a user host) and everything else.
func dmPartner(line, own string, isChan func(string) bool) string {
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return ""
		}
		line = strings.TrimLeft(line[sp+1:], " ")
	}
	if !strings.HasPrefix(line, ":") {
		return ""
	}
	parts := strings.SplitN(line[1:], " ", 4)
	if len(parts) < 3 {
		return ""
	}
	prefix, cmd, target := parts[0], strings.ToUpper(parts[1]), parts[2]
	if cmd != "PRIVMSG" && cmd != "NOTICE" {
		return ""
	}
	bang := strings.Index(prefix, "!")
	if bang <= 0 || isChan(target) || target == "*" {
		return ""
	}
	sender := prefix[:bang]
	if strings.EqualFold(sender, own) {
		return strings.ToLower(target)
	}
	return strings.ToLower(sender)
}

// isSensitiveDM reports whether an outgoing direct message may carry a
// credential and so must not be echoed, buffered or logged.
func isSensitiveDM(target, text string) bool {
	t := strings.ToLower(target)
	if strings.HasSuffix(t, "serv") || t == "q" || t == "x" || t == "l" {
		return true
	}
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return false
	}
	switch strings.ToUpper(fields[0]) {
	case "IDENTIFY", "ID", "LOGIN", "AUTH", "REGISTER", "GHOST", "RECOVER",
		"RELEASE", "REGAIN", "OPER", "PASS", "PASSWORD", "SENDPASS", "GROUP":
		return true
	}
	return false
}

// servicesCommands are the shortcuts a server turns into a message to a
// services bot (NS identify ..., CS ...). Their text can carry a password.
var servicesCommands = map[string]bool{
	"NS": true, "CS": true, "HS": true, "MS": true, "BS": true, "OS": true,
	"NICKSERV": true, "CHANSERV": true, "HOSTSERV": true, "MEMOSERV": true, "BOTSERV": true, "OPERSERV": true,
	"SQUERY": true, "IDENTIFY": true, "OPER": true, "PASS": true,
}

// redactForLog returns the line with anything that could be a credential
// replaced, for the raw send log. The command and target stay readable.
func redactForLog(line string) string {
	bare := stripTags(line)
	f := strings.Fields(bare)
	if len(f) == 0 {
		return line
	}
	cmd := strings.ToUpper(f[0])
	switch {
	case cmd == "AUTHENTICATE":
		if line == "AUTHENTICATE PLAIN" || line == "AUTHENTICATE *" || line == "AUTHENTICATE +" {
			return line
		}
		return "AUTHENTICATE <redacted>"
	case servicesCommands[cmd]:
		return f[0] + " <redacted>"
	case (cmd == "PRIVMSG" || cmd == "NOTICE") && len(f) >= 3:
		text := strings.TrimPrefix(bare[strings.Index(bare, f[1])+len(f[1]):], " ")
		if isSensitiveDM(f[1], strings.TrimPrefix(text, ":")) {
			return f[0] + " " + f[1] + " :<redacted>"
		}
	}
	return line
}

// fanOut sends a line to all current subscribers.
func (c *Conn) fanOut(line string) {
	c.fanOutCount(line)
}

// fanOutCount is fanOut that says how many sessions the line went to.
func (c *Conn) fanOutCount(line string) int {
	c.mu.Lock()
	subs := make([]*subscriber, 0, len(c.subs))
	for _, s := range c.subs {
		subs = append(subs, s)
	}
	c.mu.Unlock()

	for _, s := range subs {
		s.send(line)
	}
	return len(subs)
}

func (c *Conn) sendRaw(line string) {
	c.mu.Lock()
	tc := c.tcpConn
	c.mu.Unlock()
	if tc == nil {
		return
	}
	// Raw send log. Credentials are never printed.
	if c.ircDebug {
		log.Printf("bnc[%s] → %s", c.net.ID, redactForLog(line))
	}
	// Serialise all writes: the keepalive goroutine and the read-loop's
	// intercept() can both call sendRaw concurrently (e.g. PING vs PONG).
	// Concurrent writes to the same net.Conn can interleave bytes and
	// corrupt the IRC stream, causing the server to ping-timeout us.
	c.wmu.Lock()
	tc.SetWriteDeadline(time.Now().Add(writeTimeout))
	_, err := fmt.Fprintf(tc, "%s\r\n", line)
	c.wmu.Unlock()
	if err != nil {
		log.Printf("bnc[%s]: write error, closing upstream: %v", c.net.ID, err)
		tc.Close() // read loop will detect EOF and trigger reconnect
	}
}

// saveJoinedChans snapshots the current joinedChans map and calls persistChansFn
// asynchronously so the channel list survives restarts. No-op if no persist fn set.
func (c *Conn) saveJoinedChans() {
	if c.persistChansFn == nil {
		return
	}
	c.mu.Lock()
	chans := make([]string, 0, len(c.joinedChans))
	for ch := range c.joinedChans {
		chans = append(chans, ch)
	}
	c.mu.Unlock()
	go c.persistChansFn(chans)
}

// parseBatchLine detects IRCv3 BATCH +/- lines and returns (sign, id, type).
// sign is "+" (open) or "-" (close); returns ("","","") for non-BATCH lines.
func parseBatchLine(line string) (sign, id, batchType string) {
	s := line
	if strings.HasPrefix(s, "@") {
		if sp := strings.Index(s, " "); sp >= 0 {
			s = s[sp+1:]
		}
	}
	if strings.HasPrefix(s, ":") {
		if sp := strings.Index(s, " "); sp >= 0 {
			s = s[sp+1:]
		}
	}
	parts := strings.Fields(s)
	if len(parts) < 2 || !strings.EqualFold(parts[0], "BATCH") {
		return
	}
	ref := parts[1]
	if ref[0] != '+' && ref[0] != '-' {
		return
	}
	sign = string(ref[0])
	id = ref[1:]
	if len(parts) >= 3 {
		batchType = parts[2]
	}
	return
}

// parseBatchTag returns the value of the @batch= tag, or "".
func parseBatchTag(line string) string {
	if !strings.HasPrefix(line, "@") {
		return ""
	}
	sp := strings.Index(line, " ")
	if sp < 0 {
		return ""
	}
	for _, tag := range strings.Split(line[1:sp], ";") {
		if strings.HasPrefix(tag, "batch=") {
			return tag[6:]
		}
	}
	return ""
}

func (c *Conn) notice(text string) {
	line := fmt.Sprintf(":*bnc* NOTICE * :%s", text)
	// BNC meta-notices (connection state, errors) are sent live only — not buffered.
	// Buffering them causes them to replay on every new browser tab as fake
	// "reconnecting"/"connecting" messages even when already connected.
	c.fanOut(line)
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// isMembershipReplayLine returns true for JOIN/PART/QUIT/KICK/MODE lines that
// should be suppressed during ring buffer replay.
//
// All membership events are suppressed unconditionally — even those that carry
// a @time tag. The @time tag in a buffered line is stamped by buffer() itself
// (not necessarily by the server), so its presence does NOT mean the timestamp
// is server-supplied or accurate enough to trust for replay ordering.
//
// Replaying membership events causes duplicate "→ alice joined" / "you joined"
// system messages on reconnect: the replayed JOIN from the ring buffer races
// with the live JOIN that fires when the BNC re-joins the channel after an
// IRC reconnect. PRIVMSG/NOTICE lines are always kept — message history is the
// reason the ring buffer exists.
func isMembershipReplayLine(line string) bool {
	// Strip IRCv3 message tags (present on all ring-buffer lines after buffer() stamps them)
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return false
		}
		line = line[sp+1:]
	}
	parts := strings.SplitN(line, " ", 4)
	idx := 0
	if len(parts) > 0 && strings.HasPrefix(parts[0], ":") {
		idx = 1
	}
	if idx >= len(parts) {
		return false
	}
	cmd := strings.ToUpper(parts[idx])
	switch cmd {
	case "JOIN", "PART", "QUIT", "KICK", "MODE":
		return true
	}
	return false
}

// isChatHistoryText returns true for PRIVMSG and NOTICE lines. Used to
// decide whether a line inside a CHATHISTORY batch should be persisted —
// only actual message content should be logged; membership events (JOIN,
// PART, QUIT, KICK, MODE) should be ignored when they come from history.
func isChatHistoryText(line string) bool {
	// Strip IRCv3 message tags (always present when inside a BATCH)
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return false
		}
		line = line[sp+1:]
	}
	parts := strings.SplitN(line, " ", 4)
	idx := 0
	if len(parts) > 0 && strings.HasPrefix(parts[0], ":") {
		idx = 1
	}
	if idx >= len(parts) {
		return false
	}
	cmd := strings.ToUpper(parts[idx])
	return cmd == "PRIVMSG" || cmd == "NOTICE"
}

// isDuplicateNick returns true if this NICK event is a duplicate of one
// seen within the last 5 seconds — ircd-seven (Libera.chat) broadcasts NICK
// once per shared channel rather than once globally, so we suppress extras.
func (c *Conn) isDuplicateNick(line string) bool {
	// Strip tags
	bare := line
	if strings.HasPrefix(bare, "@") {
		if sp := strings.Index(bare, " "); sp >= 0 {
			bare = strings.TrimLeft(bare[sp+1:], " ")
		} else {
			return false
		}
	}
	parts := strings.SplitN(bare, " ", 4)
	idx := 0
	if len(parts) > 0 && strings.HasPrefix(parts[0], ":") {
		idx = 1
	}
	if idx >= len(parts) || strings.ToUpper(parts[idx]) != "NICK" {
		return false
	}
	from := nickFrom(parts[0])
	if from == "" || idx+1 >= len(parts) {
		return false
	}
	to := strings.TrimPrefix(parts[idx+1], ":")
	key := from + "\x00" + to

	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if t, ok := c.recentNicks[key]; ok && now.Sub(t) < 5*time.Second {
		return true
	}
	c.recentNicks[key] = now
	// Evict stale entries to keep the map small
	for k, t := range c.recentNicks {
		if now.Sub(t) >= 5*time.Second {
			delete(c.recentNicks, k)
		}
	}
	return false
}

func nickFrom(prefix string) string {
	s := strings.TrimPrefix(prefix, ":")
	if i := strings.Index(s, "!"); i >= 0 {
		return s[:i]
	}
	return s
}

// channelFromLine returns the channel name for lines that target a channel,
// or "" for server/global messages.
func channelFromLine(line string) string {
	return channelFromLineWith(line, func(s string) bool {
		return s != "" && strings.IndexByte(defaultChanTypes, s[0]) >= 0
	})
}

// channelFromLineWith extracts the channel a line belongs to, using isChan to
// decide what counts as a channel name.
func channelFromLineWith(line string, isChan func(string) bool) string {
	// Strip IRCv3 message tags
	if strings.HasPrefix(line, "@") {
		if sp := strings.Index(line, " "); sp >= 0 {
			line = strings.TrimLeft(line[sp+1:], " ")
		} else {
			return ""
		}
	}

	// Fast path: skip lines without a channel prefix in the target
	parts := strings.SplitN(line, " ", 4)
	if len(parts) < 3 {
		return ""
	}

	// Strip message prefix
	idx := 0
	if strings.HasPrefix(parts[0], ":") {
		idx = 1
	}
	if len(parts) <= idx+1 {
		return ""
	}

	cmd := strings.ToUpper(parts[idx])
	target := parts[idx+1]

	switch cmd {
	case "PRIVMSG", "NOTICE", "TOPIC":
		target = strings.TrimPrefix(target, ":")
		if isChan(target) {
			return target
		}
	case "JOIN":
		ch := strings.TrimPrefix(parts[idx+1], ":")
		if isChan(ch) {
			return ch
		}
	case "PART", "KICK", "MODE":
		if isChan(target) {
			return target
		}
	case "353": // RPL_NAMREPLY — parts are: me = * #channel :nicks
		// :server 353 me = #channel :nicks
		// After stripping prefix (idx=1): cmd=353, target=me, parts[idx+2]= = or * or @, parts[idx+3]=#chan ...
		// Need a deeper parse
		if len(parts) >= 4 {
			sub := strings.SplitN(parts[3], " ", 3)
			if len(sub) >= 2 && isChan(sub[1]) {
				return sub[1]
			}
		}
	case "366": // RPL_ENDOFNAMES — :server 366 me #channel :End of /NAMES list
		// target is the nick (parts[idx+1]), channel is parts[idx+2]
		if len(parts) >= 4 {
			ch := strings.SplitN(parts[3], " ", 2)[0]
			if isChan(ch) {
				return ch
			}
		}
	}
	return ""
}

// hasAckedCap returns true if the server acknowledged the given capability.
func (c *Conn) hasAckedCap(cap string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ackedCaps[strings.ToLower(cap)]
}

// requestHistory sends a CHATHISTORY LATEST command for the given channel,
// using whichever history capability the server supports.
// Called after joining a channel.
func (c *Conn) requestHistory(ch string) {
	hasCH := c.hasAckedCap("chathistory")
	hasDraft := c.hasAckedCap("draft/chathistory")
	if !hasCH && !hasDraft {
		return // server doesn't support chathistory
	}
	// CHATHISTORY LATEST <target> * <limit>
	// "* " means "from the newest message going back"
	limit := 500
	if max := c.isup.ChatHistoryLimit(); max > 0 && max < limit {
		limit = max
	}
	c.sendRaw(fmt.Sprintf("CHATHISTORY LATEST %s * %d", ch, limit))
	log.Printf("bnc[%s]: requested chathistory for %s", c.net.ID, ch)
}

// performToRaw translates a user-facing slash command (as stored in OnConnect)
// into a raw IRC protocol line ready to send upstream.
// nick is the current nick at connection time (used for /mode nick etc.)
// Returns "" if the command is unrecognised or malformed.
func performToRaw(cmd, nick string) string {
	if !strings.HasPrefix(cmd, "/") {
		// Already a raw command (e.g. "PRIVMSG NickServ :IDENTIFY pass") — send as-is
		return cmd
	}

	// Split into command word and remainder
	rest := ""
	word := cmd[1:] // strip leading /
	if i := strings.Index(word, " "); i >= 0 {
		rest = strings.TrimSpace(word[i+1:])
		word = word[:i]
	}
	word = strings.ToLower(word)
	args := strings.Fields(rest)

	arg := func(n int) string {
		if n < len(args) {
			return args[n]
		}
		return ""
	}
	argRest := func(from int) string {
		if from >= len(args) {
			return ""
		}
		return strings.Join(args[from:], " ")
	}

	switch word {
	case "msg", "query":
		// /msg <nick> <text>  →  PRIVMSG <nick> :<text>
		tgt := arg(0)
		text := argRest(1)
		if tgt == "" || text == "" {
			return ""
		}
		return fmt.Sprintf("PRIVMSG %s :%s", tgt, text)

	case "notice":
		// /notice <nick|#chan> <text>  →  NOTICE <target> :<text>
		tgt := arg(0)
		text := argRest(1)
		if tgt == "" || text == "" {
			return ""
		}
		return fmt.Sprintf("NOTICE %s :%s", tgt, text)

	case "nick":
		// /nick <newnick>  →  NICK <newnick>
		if rest == "" {
			return ""
		}
		return "NICK " + rest

	case "oper":
		// /oper <name> <password>  →  OPER <name> <password>
		name := arg(0)
		pass := argRest(1)
		if name == "" || pass == "" {
			return ""
		}
		return fmt.Sprintf("OPER %s %s", name, pass)

	case "mode":
		// /mode [target] [flags...]  →  MODE <target> [flags...]
		if rest == "" {
			// Default: set mode on self
			return "MODE " + nick
		}
		return "MODE " + rest

	case "join":
		// /join #channel  →  JOIN #channel
		ch := arg(0)
		if ch == "" {
			return ""
		}
		if strings.IndexByte(defaultChanTypes, ch[0]) < 0 {
			ch = "#" + ch
		}
		if key := arg(1); key != "" {
			return fmt.Sprintf("JOIN %s %s", ch, key)
		}
		return "JOIN " + ch

	case "part", "leave":
		// /part #channel [reason]  →  PART #channel :reason
		ch := arg(0)
		if ch == "" {
			return ""
		}
		reason := argRest(1)
		if reason == "" {
			reason = "Leaving"
		}
		return fmt.Sprintf("PART %s :%s", ch, reason)

	case "away":
		// /away [message]  →  AWAY [:message]
		if rest == "" {
			return "AWAY"
		}
		return "AWAY :" + rest

	case "back":
		return "AWAY"

	case "topic":
		// /topic #channel [new topic]  →  TOPIC #channel [:new topic]
		ch := arg(0)
		if ch == "" {
			return ""
		}
		text := argRest(1)
		if text != "" {
			return fmt.Sprintf("TOPIC %s :%s", ch, text)
		}
		return "TOPIC " + ch

	case "invite":
		// /invite <nick> <#channel>  →  INVITE <nick> <#channel>
		target := arg(0)
		ch := arg(1)
		if target == "" || ch == "" {
			return ""
		}
		return fmt.Sprintf("INVITE %s %s", target, ch)

	case "kick":
		// /kick #channel <nick> [reason]  →  KICK #channel <nick> :<reason>
		ch := arg(0)
		target := arg(1)
		if ch == "" || target == "" {
			return ""
		}
		reason := argRest(2)
		if reason == "" {
			reason = "Kicked"
		}
		return fmt.Sprintf("KICK %s %s :%s", ch, target, reason)

	case "ban":
		// /ban #channel <mask>  →  MODE #channel +b <mask>
		ch := arg(0)
		mask := arg(1)
		if ch == "" || mask == "" {
			return ""
		}
		return fmt.Sprintf("MODE %s +b %s", ch, mask)

	case "unban":
		ch := arg(0)
		mask := arg(1)
		if ch == "" || mask == "" {
			return ""
		}
		return fmt.Sprintf("MODE %s -b %s", ch, mask)

	case "whois":
		if rest == "" {
			return ""
		}
		return "WHOIS " + rest

	case "who":
		if rest == "" {
			return ""
		}
		return "WHO " + rest

	case "names":
		if rest == "" {
			return ""
		}
		return "NAMES " + rest

	case "list":
		if rest == "" {
			return "LIST"
		}
		return "LIST " + rest

	case "quote", "raw":
		// /quote <raw IRC>  — pass remainder directly
		return rest

	case "umode":
		// /umode <flags>  →  MODE <nick> <flags>
		if rest == "" {
			return ""
		}
		return fmt.Sprintf("MODE %s %s", nick, rest)

	default:
		return ""
	}
}
