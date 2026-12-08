package bnc

import (
	"strings"
	"sync"
	"time"
)

// presenceMaxAge is how long a remembered answer is trusted.
const presenceMaxAge = 3 * time.Minute

// presence remembers whether nicks were last seen online, from ISON replies
// and MONITOR notices, so a message held "until they are back" can be sent
// when the other person appears. It learns from every such reply on the
// connection, whoever asked (the page or the scheduler).
type presence struct {
	mu    sync.Mutex
	nicks map[string]presenceEntry
	asked [][]string // nicks of each ISON sent, oldest first; a 303 answers the first
}

type presenceEntry struct {
	online bool
	at     time.Time
}

func (p *presence) set(nick string, online bool, at time.Time) {
	if nick == "" {
		return
	}
	if p.nicks == nil {
		p.nicks = map[string]presenceEntry{}
	}
	p.nicks[strings.ToLower(nick)] = presenceEntry{online: online, at: at}
}

// noteISON records the nicks of an ISON line that is being sent.
func (p *presence) noteISON(line string) {
	f := strings.Fields(strings.TrimPrefix(strings.TrimSpace(line), ":"))
	if len(f) < 2 {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.asked) >= 64 { // an answer was lost; do not grow without end
		p.asked = p.asked[1:]
	}
	p.asked = append(p.asked, f[1:])
}

// reset forgets everything, when the connection is made again.
func (p *presence) reset() {
	p.mu.Lock()
	p.nicks, p.asked = nil, nil
	p.mu.Unlock()
}

// handle reads a numeric that says who is online. trailing is the last
// parameter without its colon.
func (p *presence) handle(cmd, trailing string, now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch cmd {
	case "303": // RPL_ISON: the nicks that are online, answering the oldest ISON
		on := map[string]bool{}
		for _, n := range strings.Fields(trailing) {
			on[strings.ToLower(n)] = true
		}
		var asked []string
		if len(p.asked) > 0 {
			asked, p.asked = p.asked[0], p.asked[1:]
		}
		for _, n := range asked {
			p.set(n, on[strings.ToLower(n)], now)
		}
		for n := range on {
			p.set(n, true, now)
		}
	case "730", "731": // RPL_MONONLINE, RPL_MONOFFLINE: nick!user@host,nick2,...
		for _, e := range strings.Split(trailing, ",") {
			n := strings.TrimSpace(e)
			if i := strings.IndexByte(n, '!'); i >= 0 {
				n = n[:i]
			}
			p.set(n, cmd == "730", now)
		}
	}
}

// lookup says whether a nick is online. known is false when nothing recent is
// remembered.
func (p *presence) lookup(nick string, now time.Time) (online, known bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	e, ok := p.nicks[strings.ToLower(nick)]
	if !ok || now.Sub(e.at) > presenceMaxAge {
		return false, false
	}
	return e.online, true
}

// NickPresence says whether a nick on a network was last seen online.
// known is false when nothing recent is remembered (ask with ProbeNick).
func (m *Manager) NickPresence(networkID, nick string) (online, known bool) {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()
	if !ok {
		return false, false
	}
	return c.presence.lookup(nick, time.Now())
}

// ProbeNick asks the server whether a nick is online. The answer is picked up
// by NickPresence a moment later.
func (m *Manager) ProbeNick(networkID, nick string) {
	m.mu.RLock()
	c, ok := m.conns[networkID]
	m.mu.RUnlock()
	if ok && nick != "" && !strings.ContainsAny(nick, " \r\n") {
		c.Send("ISON " + nick)
	}
}
