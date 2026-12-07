package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/ldapauth"
	"github.com/koree/korechat/internal/users"
)

// Directory is the part of the LDAP client the API uses. Tests supply a fake.
type Directory interface {
	Authenticate(ctx context.Context, username, password string) (*ldapauth.Identity, error)
	Test(ctx context.Context, username string) *ldapauth.TestResult
	Describe() ldapauth.Info
	Browse(ctx context.Context) (*ldapauth.Browse, error)
}

// SetDirectory turns on directory sign-in. Call it once at start.
func (a *API) SetDirectory(d Directory) {
	a.dirMu.Lock()
	a.dir = d
	a.dirMu.Unlock()
}

// directory returns the directory now in use. It is never nil: with none
// configured it answers as a directory that knows nobody, so a setting changed
// from the admin panel while a request is running cannot cause a crash.
func (a *API) directory() Directory {
	a.dirMu.RLock()
	d := a.dir
	a.dirMu.RUnlock()
	if d == nil {
		return offDirectory{}
	}
	return d
}

// DirectoryEnabled reports whether directory sign-in is on right now.
func (a *API) DirectoryEnabled() bool { return a.hasDirectory() }

func (a *API) hasDirectory() bool {
	a.dirMu.RLock()
	defer a.dirMu.RUnlock()
	return a.dir != nil
}

type offDirectory struct{}

func (offDirectory) Authenticate(context.Context, string, string) (*ldapauth.Identity, error) {
	return nil, ldapauth.ErrInvalidCredentials
}
func (offDirectory) Test(context.Context, string) *ldapauth.TestResult {
	return &ldapauth.TestResult{Error: "directory sign-in is not configured"}
}
func (offDirectory) Describe() ldapauth.Info { return ldapauth.Info{} }
func (offDirectory) Browse(context.Context) (*ldapauth.Browse, error) {
	return nil, errors.New("directory sign-in is not configured")
}

// attemptLimiter slows down guessing: a name and address that fail too often
// are refused for a while, without asking the directory again.
type attemptLimiter struct {
	mu     sync.Mutex
	fails  map[string][]time.Time
	max    int
	window time.Duration
	now    func() time.Time
}

func newAttemptLimiter(max int, window time.Duration) *attemptLimiter {
	return &attemptLimiter{fails: map[string][]time.Time{}, max: max, window: window, now: time.Now}
}

func (l *attemptLimiter) recent(key string) []time.Time {
	cut := l.now().Add(-l.window)
	kept := l.fails[key][:0]
	for _, t := range l.fails[key] {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	if len(kept) == 0 {
		delete(l.fails, key)
		return nil
	}
	l.fails[key] = kept
	return kept
}

// Allow reports whether another attempt may be made.
func (l *attemptLimiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.recent(key)) < l.max
}

// Fail records a failed attempt.
func (l *attemptLimiter) Fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.fails) > 10000 { // a flood of made-up names must not grow memory without bound
		l.fails = map[string][]time.Time{}
	}
	l.fails[key] = append(l.recent(key), l.now())
}

// Reset forgets a key after a good sign-in.
func (l *attemptLimiter) Reset(key string) {
	l.mu.Lock()
	delete(l.fails, key)
	l.mu.Unlock()
}

// loginKey identifies who is trying: the name typed and the address the
// request came from. Behind a proxy the address is the proxy's, so this then
// limits per name only.
func loginKey(r *http.Request, username string) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	return strings.ToLower(strings.TrimSpace(username)) + "|" + host
}

// signInDirectory handles a login for anyone who is not a local account.
func (a *API) signInDirectory(w http.ResponseWriter, r *http.Request, typed, password string) {
	if !a.hasDirectory() {
		writeErr(w, http.StatusUnauthorized, "invalid username or password")
		return
	}
	key := loginKey(r, typed)
	if !a.limiter.Allow(key) {
		writeErr(w, http.StatusTooManyRequests, "too many failed attempts, try again in a few minutes")
		return
	}
	id, err := a.directory().Authenticate(r.Context(), typed, password)
	switch {
	case errors.Is(err, ldapauth.ErrUnavailable):
		// The cause can name servers and accounts; it goes to the log only.
		log.Printf("ldap: sign-in for %q could not reach a verdict: %v", typed, err)
		writeErr(w, http.StatusServiceUnavailable, "directory sign-in is unavailable right now; local accounts still work")
		return
	case err != nil:
		if err != ldapauth.ErrInvalidCredentials { // a wrapped error carries a reason worth logging
			log.Printf("ldap: sign-in for %q refused: %v", typed, err)
		}
		a.limiter.Fail(key)
		writeErr(w, http.StatusUnauthorized, "invalid username or password")
		return
	}

	u, err := a.store.GetUserByUsername(id.Username)
	switch {
	case err == nil && !u.FromDirectory():
		// The directory name matches a local account (the typed name differs
		// only in how it is written). A directory login must never become
		// that account.
		log.Printf("ldap: %q is also a local account; directory sign-in refused", id.Username)
		a.limiter.Fail(key)
		writeErr(w, http.StatusUnauthorized, "invalid username or password")
		return
	case err != nil:
		u, err = a.store.CreateUser(&users.User{
			Username: id.Username, DisplayName: id.DisplayName, AuthSource: users.SourceLDAP, Role: roleFor(id, ""),
		})
		if err != nil {
			// A second sign-in for a new person can win the race to create them.
			if again, e2 := a.store.GetUserByUsername(id.Username); e2 == nil && again.FromDirectory() {
				u = again
			} else {
				log.Printf("ldap: could not create %q: %v", id.Username, err)
				writeErr(w, http.StatusInternalServerError, "could not create your account")
				return
			}
		}
	default:
		// Someone switched off because they had left the directory, who now
		// signs in with a working password, is back (the directory has just
		// confirmed them, allow filter included).
		if st, err := a.store.SessionState(u.ID); err == nil && st.Disabled {
			if err := a.store.EnableUser(u.ID); err == nil {
				a.hooks.resume(u.ID)
				log.Printf("ldap: %q signed in again; account switched on", u.Username)
			}
		}
		_ = a.store.MarkDirectoryChecked(u.ID)
		// Keep the name and, when an admin filter is set, the role in step
		// with the directory.
		patch := &users.User{DisplayName: id.DisplayName}
		if role := roleFor(id, u.Role); role != u.Role {
			patch.Role = role
		}
		if patch.DisplayName != "" || patch.Role != "" {
			if updated, err := a.store.UpdateUser(u.ID, patch); err == nil {
				u = updated
			}
		}
	}

	a.limiter.Reset(key)
	if err := auth.IssueToken(w, r, a.jwtSecret, u.ID, u.Username, u.DisplayName, string(u.Role)); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not issue session")
		return
	}
	writeJSON(w, http.StatusOK, u.Safe())
}

// roleFor decides the role of a directory person. Without an admin filter the
// role is left as it is (new people are ordinary users).
func roleFor(id *ldapauth.Identity, current users.Role) users.Role {
	if !id.RoleManaged {
		if current == "" {
			return users.RoleUser
		}
		return current
	}
	if id.Admin {
		return users.RoleAdmin
	}
	return users.RoleUser
}

// verifyPassword checks a password for someone already signed in, as when
// they confirm deleting their account. Directory people are checked by the
// directory.
func (a *API) verifyPassword(r *http.Request, u *users.User, password string) (ok bool, status int) {
	if !u.FromDirectory() {
		return u.CheckPassword(password), http.StatusForbidden
	}
	if !a.hasDirectory() {
		return false, http.StatusServiceUnavailable
	}
	key := loginKey(r, u.Username)
	if !a.limiter.Allow(key) {
		return false, http.StatusTooManyRequests
	}
	_, err := a.directory().Authenticate(r.Context(), u.Username, password)
	switch {
	case err == nil:
		a.limiter.Reset(key)
		return true, 0
	case errors.Is(err, ldapauth.ErrUnavailable):
		return false, http.StatusServiceUnavailable
	default:
		a.limiter.Fail(key)
		return false, http.StatusForbidden
	}
}

// ─── Admin: directory status and test ─────────────────────────────────────────

// AdminLDAPStatus GET /api/v1/admin/ldap
func (a *API) AdminLDAPStatus(w http.ResponseWriter, r *http.Request) {
	if !a.hasDirectory() {
		writeJSON(w, http.StatusOK, ldapauth.Info{Enabled: false})
		return
	}
	writeJSON(w, http.StatusOK, struct {
		ldapauth.Info
		RecheckSeconds int            `json:"recheck_seconds"` // 0 means never
		LastRecheck    *RecheckReport `json:"last_recheck"`
	}{a.directory().Describe(), int(a.recheckInterval().Seconds()), a.lastRecheck()})
}

// AdminLDAPTest POST /api/v1/admin/ldap/test  {username?}
func (a *API) AdminLDAPTest(w http.ResponseWriter, r *http.Request) {
	if !a.hasDirectory() {
		writeErr(w, http.StatusConflict, "directory sign-in is not configured")
		return
	}
	var body struct {
		Username string `json:"username"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body)
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	writeJSON(w, http.StatusOK, a.directory().Test(ctx, strings.TrimSpace(body.Username)))
}
