package auth

import (
	"sync"
	"time"
)

// SessionState is what the server knows about a person right now.
type SessionState struct {
	Exists    bool
	Disabled  bool
	Role      string
	ValidFrom time.Time // sessions issued at or before this are refused; zero means no limit
}

// Verdict is the answer to "may this session carry on?".
type Verdict int

const (
	SessionOK Verdict = iota
	SessionRevoked
	SessionUnknown // the answer could not be found (database trouble); not a refusal
)

// Sessions decides whether a signed session is still good. A session is a
// signed cookie, so on its own it stays valid until it expires and would keep
// working for someone who was removed or switched off.
type Sessions interface {
	// Check returns the person's current role and a verdict for a session
	// issued at the given time.
	Check(userID string, issued time.Time) (role string, v Verdict)
}

// SessionCache is a Sessions that asks a loader and remembers the answer for
// a short while, so each request does not hit the database. Forget drops the
// answer at once, which is how a revoke takes effect immediately in this
// process; the short lifetime covers any other process.
type SessionCache struct {
	load func(userID string) (SessionState, error)
	ttl  time.Duration
	now  func() time.Time
	mu   sync.Mutex
	m    map[string]cacheEntry
}

type cacheEntry struct {
	st SessionState
	at time.Time
}

// NewSessionCache builds a cache around a loader.
func NewSessionCache(load func(userID string) (SessionState, error), ttl time.Duration) *SessionCache {
	return &SessionCache{load: load, ttl: ttl, now: time.Now, m: map[string]cacheEntry{}}
}

// Forget drops what is remembered about a person.
func (c *SessionCache) Forget(userID string) {
	c.mu.Lock()
	delete(c.m, userID)
	c.mu.Unlock()
}

// Check implements Sessions.
func (c *SessionCache) Check(userID string, issued time.Time) (string, Verdict) {
	st, err := c.state(userID)
	if err != nil {
		return "", SessionUnknown
	}
	if !st.Exists || st.Disabled {
		return "", SessionRevoked
	}
	// Tokens carry whole seconds, so compare at that precision.
	if !st.ValidFrom.IsZero() && !issued.After(st.ValidFrom.Truncate(time.Second)) {
		return "", SessionRevoked
	}
	return st.Role, SessionOK
}

func (c *SessionCache) state(userID string) (SessionState, error) {
	c.mu.Lock()
	e, ok := c.m[userID]
	c.mu.Unlock()
	if ok && c.now().Sub(e.at) < c.ttl {
		return e.st, nil
	}
	st, err := c.load(userID)
	if err != nil {
		if ok {
			return e.st, nil // database trouble: keep going on the last answer
		}
		return SessionState{}, err
	}
	c.mu.Lock()
	c.m[userID] = cacheEntry{st: st, at: c.now()}
	c.mu.Unlock()
	return st, nil
}
