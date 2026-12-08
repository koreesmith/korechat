package bnc

import (
	"regexp"
	"strings"
	"time"
)

// PushEvent is a live direct message or channel line which arrived while no
// browser was attached to receive it. Mention says whether it names the person.
type PushEvent struct {
	UserID      string
	NetworkID   string
	NetworkName string
	Window      string // the channel, or the other person's nick for a direct message
	Nick        string // who wrote it
	Text        string
	DM          bool
	Mention     bool
	At          time.Time
}

// PushFunc is told about such messages. It must not block.
type PushFunc func(PushEvent)

// SetPushFn registers the callback for messages nobody was attached to see.
func (m *Manager) SetPushFn(fn PushFunc) {
	m.mu.Lock()
	m.pushFn = fn
	m.mu.Unlock()
}

func (m *Manager) pushFunc() PushFunc {
	if m == nil {
		return nil
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.pushFn
}

// staleAfter: a line stamped earlier than this is history being replayed, not
// something that just happened.
const pushStaleAfter = 2 * time.Minute

// pushEventFor decides whether a live line is worth telling the person about.
// ok is false for everything else: other people's traffic, our own messages,
// server notices, replayed history.
func (c *Conn) pushEventFor(line string, now time.Time) (PushEvent, bool) {
	tags, rest := splitTags(line)
	if !strings.HasPrefix(rest, ":") {
		return PushEvent{}, false // no sender: a server line
	}
	sp := strings.IndexByte(rest, ' ')
	if sp < 0 {
		return PushEvent{}, false
	}
	prefix := rest[1:sp]
	fields := strings.SplitN(strings.TrimSpace(rest[sp+1:]), " ", 3)
	if len(fields) < 3 {
		return PushEvent{}, false
	}
	cmd, target, text := strings.ToUpper(fields[0]), fields[1], strings.TrimPrefix(fields[2], ":")
	if cmd != "PRIVMSG" && cmd != "NOTICE" {
		return PushEvent{}, false
	}
	bang := strings.IndexByte(prefix, '!')
	if bang < 0 {
		return PushEvent{}, false // a server, not a person
	}
	from := prefix[:bang]
	me := c.nickNow()
	if me == "" || strings.EqualFold(from, me) {
		return PushEvent{}, false
	}
	if t, ok := tags["time"]; ok {
		if ts, err := time.Parse(time.RFC3339Nano, t); err == nil && now.Sub(ts) > pushStaleAfter {
			return PushEvent{}, false
		}
	}
	// Other people's channel-wide notices from services are not for us.
	text = stripAction(text)

	ev := PushEvent{UserID: c.net.UserID, NetworkID: c.net.ID, NetworkName: c.net.Name, Nick: from, Text: text, At: now}
	if strings.EqualFold(target, me) {
		ev.DM, ev.Window, ev.Mention = true, from, true
		return ev, true
	}
	if target == "" || !strings.ContainsRune("#&!+", rune(target[0])) {
		return PushEvent{}, false
	}
	ev.Window = target
	ev.Mention = mentionsNick(text, me)
	// A channel line that does not name the person can still matter: they may
	// have set a keyword for it. The push service decides.
	return ev, true
}

// splitTags separates "@a=b;c=d " from the rest of a line.
func splitTags(line string) (map[string]string, string) {
	tags := map[string]string{}
	if !strings.HasPrefix(line, "@") {
		return tags, line
	}
	sp := strings.IndexByte(line, ' ')
	if sp < 0 {
		return tags, ""
	}
	for _, kv := range strings.Split(line[1:sp], ";") {
		k, v, _ := strings.Cut(kv, "=")
		tags[k] = v
	}
	return tags, strings.TrimLeft(line[sp+1:], " ")
}

func stripAction(text string) string {
	if strings.HasPrefix(text, "\x01ACTION ") {
		return strings.TrimSuffix(strings.TrimPrefix(text, "\x01ACTION "), "\x01")
	}
	return text
}

// mentionsNick is true when text names nick as a whole word. Nick characters
// beyond letters and digits count as part of the word, so "bob" does not
// match "bobby" or "bob_away". Same rule as the page.
func mentionsNick(text, nick string) bool {
	if text == "" || nick == "" {
		return false
	}
	const word = "A-Za-z0-9_\\[\\]\\\\`^{|}\\-"
	re, err := regexp.Compile("(?i)(?:^|[^" + word + "])" + regexp.QuoteMeta(nick) + "(?:[^" + word + "]|$)")
	return err == nil && re.MatchString(text)
}
