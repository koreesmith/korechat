package bnc

import (
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// defaultChanTypes is assumed until the server's 005 says otherwise. It is the
// union of the channel prefixes defined by RFC 2811 so channels such as !abc
// (IRCnet) and +abc are recognised even before ISUPPORT has been seen.
const defaultChanTypes = "#&!+"

// isupport holds the RPL_ISUPPORT (005) tokens that matter to the BNC. It is
// reset on every new upstream connection because a server may advertise
// different limits after a reconnect.
type isupport struct {
	mu          sync.RWMutex
	seen        bool
	chanTypes   string
	caseMapping string
	network     string
	prefix      string
	hasMonitor  bool
	chatHistory int // CHATHISTORY limit; 0 when absent or unlimited
}

func newISupport() *isupport {
	s := &isupport{}
	s.reset()
	return s
}

func (s *isupport) reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seen = false
	s.chanTypes = defaultChanTypes
	s.caseMapping = "rfc1459"
	s.network = ""
	s.prefix = "(ov)@+"
	s.hasMonitor = false
	s.chatHistory = 0
}

var isupportEscape = regexp.MustCompile(`\\x([0-9A-Fa-f]{2})`)

// unescapeISupport decodes the \xHH escapes servers use in token values.
func unescapeISupport(v string) string {
	return isupportEscape.ReplaceAllStringFunc(v, func(m string) string {
		n, err := strconv.ParseUint(m[2:], 16, 8)
		if err != nil {
			return m
		}
		return string(rune(n))
	})
}

// parseISupportLine extracts the tokens of a 005 line. ok is false for any
// other line.
func parseISupportLine(line string) (tokens []string, ok bool) {
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return nil, false
		}
		line = strings.TrimLeft(line[sp+1:], " ")
	}
	if strings.HasPrefix(line, ":") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return nil, false
		}
		line = strings.TrimLeft(line[sp+1:], " ")
	}
	if i := strings.Index(line, " :"); i >= 0 {
		line = line[:i] // drop the "are supported by this server" trailing text
	}
	fields := strings.Fields(line)
	if len(fields) < 3 || fields[0] != "005" {
		return nil, false
	}
	return fields[2:], true // fields[1] is our nick
}

// apply folds a batch of tokens into the state. "-TOKEN" removes a token,
// restoring its default.
func (s *isupport) apply(tokens []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seen = true
	for _, tok := range tokens {
		if tok == "" {
			continue
		}
		neg := strings.HasPrefix(tok, "-")
		tok = strings.TrimPrefix(tok, "-")
		name, val, _ := strings.Cut(tok, "=")
		val = unescapeISupport(val)
		switch strings.ToUpper(name) {
		case "CHANTYPES":
			if neg {
				s.chanTypes = defaultChanTypes
			} else {
				// An empty value means the server has no channels at all.
				s.chanTypes = val
			}
		case "CASEMAPPING":
			if neg || val == "" {
				s.caseMapping = "rfc1459"
			} else {
				s.caseMapping = strings.ToLower(val)
			}
		case "NETWORK":
			if neg {
				s.network = ""
			} else {
				s.network = val
			}
		case "PREFIX":
			if neg {
				s.prefix = "(ov)@+"
			} else {
				s.prefix = val
			}
		case "MONITOR":
			s.hasMonitor = !neg
		case "CHATHISTORY":
			if neg {
				s.chatHistory = 0
			} else if n, err := strconv.Atoi(val); err == nil && n > 0 {
				s.chatHistory = n
			}
		}
	}
}

// Seen reports whether any 005 line has been processed on this connection.
func (s *isupport) Seen() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.seen
}

// IsChannel reports whether name starts with one of the server's channel
// prefixes.
func (s *isupport) IsChannel(name string) bool {
	if name == "" {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return strings.IndexByte(s.chanTypes, name[0]) >= 0
}

// Fold normalises a channel or nick for comparison per CASEMAPPING.
func (s *isupport) Fold(name string) string {
	s.mu.RLock()
	m := s.caseMapping
	s.mu.RUnlock()
	return foldCase(m, name)
}

// HasMonitor reports whether the server advertised MONITOR.
func (s *isupport) HasMonitor() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.hasMonitor
}

// ChatHistoryLimit returns the server's CHATHISTORY maximum, 0 if none.
func (s *isupport) ChatHistoryLimit() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.chatHistory
}

// Summary renders the values exposed to browser sessions, as space separated
// KEY=value pairs.
func (s *isupport) Summary() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	parts := []string{
		"CHANTYPES=" + s.chanTypes,
		"CASEMAPPING=" + s.caseMapping,
		"PREFIX=" + s.prefix,
	}
	if s.network != "" {
		parts = append(parts, "NETWORK="+strings.ReplaceAll(s.network, " ", "_"))
	}
	if s.hasMonitor {
		parts = append(parts, "MONITOR=1")
	}
	if s.chatHistory > 0 {
		parts = append(parts, "CHATHISTORY="+strconv.Itoa(s.chatHistory))
	}
	return strings.Join(parts, " ")
}

// foldCase lowercases s according to an IRC CASEMAPPING value.
func foldCase(mapping, s string) string {
	extra := 0 // how many of the bracket pairs fold: 0 none, 3 strict-rfc1459, 4 rfc1459
	switch mapping {
	case "ascii":
	case "strict-rfc1459":
		extra = 3
	default: // rfc1459 and anything unknown
		extra = 4
	}
	b := []byte(s)
	for i, ch := range b {
		switch {
		case ch >= 'A' && ch <= 'Z':
			b[i] = ch + 32
		case extra >= 3 && ch == '[':
			b[i] = '{'
		case extra >= 3 && ch == ']':
			b[i] = '}'
		case extra >= 3 && ch == '\\':
			b[i] = '|'
		case extra >= 4 && ch == '~':
			b[i] = '^'
		}
	}
	return string(b)
}
