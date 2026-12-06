package handlers

import (
	"context"
	"log"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/users"
)

// SessionHooks lets the API reach the parts of the server that hold live
// connections. Any of them may be nil (tests).
type SessionHooks struct {
	Revoke  func(userID string) // close the person's open browser connections
	Suspend func(userID string) // stop their upstream IRC connections
	Resume  func(userID string) // start those connections again
}

func (h SessionHooks) revoke(id string) {
	if h.Revoke != nil {
		h.Revoke(id)
	}
}
func (h SessionHooks) suspend(id string) {
	if h.Suspend != nil {
		h.Suspend(id)
	}
}
func (h SessionHooks) resume(id string) {
	if h.Resume != nil {
		h.Resume(id)
	}
}

// SetSessions gives the API the cache the middleware uses, so a change made
// here takes effect on the very next request.
func (a *API) SetSessions(c *auth.SessionCache) { a.sessions = c }

// SetRecheckInterval sets how often the directory is re-checked (0 turns the
// schedule off) and wakes the schedule so the change applies at once.
func (a *API) SetRecheckInterval(d time.Duration) {
	a.recheckMu.Lock()
	a.recheckEvery = d
	a.recheckMu.Unlock()
	select {
	case a.recheckKick <- struct{}{}:
	default:
	}
}

func (a *API) recheckInterval() time.Duration {
	a.recheckMu.Lock()
	defer a.recheckMu.Unlock()
	return a.recheckEvery
}

// SetSessionHooks connects the API to live connections.
func (a *API) SetSessionHooks(h SessionHooks) { a.hooks = h }

// RecheckReport is the outcome of one pass over the directory accounts.
type RecheckReport struct {
	At          time.Time `json:"at"`
	Checked     int       `json:"checked"`
	Confirmed   int       `json:"confirmed"`
	Disabled    []string  `json:"disabled"`      // switched off in this pass
	Enabled     []string  `json:"enabled"`       // switched back on: found and allowed again
	WouldHold   []string  `json:"would_disable"` // the pass stopped short of switching these off
	Held        bool      `json:"held"`          // too many at once, so none were switched off
	Unavailable bool      `json:"unavailable"`   // the directory could not be asked; nothing changed
	Unsure      int       `json:"unsure"`        // people the directory gave no clear answer for
}

type recheckState struct {
	mu   sync.Mutex // one pass at a time
	last *RecheckReport
}

// A pass that would switch off at least this many people, and more than half
// of everyone it checked, is treated as a probable mistake (a changed search
// base, a filter typo, a half-restored directory) and holds.
const holdMinPeople = 3

// RecheckDirectory asks the directory about every directory account and
// switches off the ones it no longer finds or allows, ending their sessions
// and stopping their IRC connections. People it finds again are switched back
// on. Nothing changes when the directory cannot be asked, and a passing
// outage never signs anyone out. With force the "too many at once" hold is
// skipped.
func (a *API) RecheckDirectory(ctx context.Context, force bool) RecheckReport {
	a.recheck.mu.Lock()
	defer a.recheck.mu.Unlock()
	rep := RecheckReport{At: time.Now().UTC(), Disabled: []string{}, Enabled: []string{}, WouldHold: []string{}}
	defer func() { a.recheck.last = &rep }()
	if !a.hasDirectory() {
		return rep
	}
	// Can the directory be asked at all? If not, say nothing about anyone.
	if probe := a.directory().Test(ctx, ""); !probe.Connected || !probe.Bound {
		rep.Unavailable = true
		log.Printf("ldap: re-check skipped, directory not reachable")
		return rep
	}
	people, err := a.store.DirectoryUsers()
	if err != nil {
		rep.Unavailable = true
		log.Printf("ldap: re-check could not list accounts: %v", err)
		return rep
	}
	states, _ := a.store.UserStates()

	type verdict struct {
		u    *users.User
		gone bool
		role users.Role // "" when the directory does not manage roles
	}
	var gone, kept []verdict
	for _, u := range people {
		if ctx.Err() != nil {
			rep.Unavailable = true
			return rep
		}
		rep.Checked++
		res := a.directory().Test(ctx, u.Username)
		switch {
		case !res.Connected || !res.Bound:
			rep.Unavailable = true // lost the directory part way through
			return rep
		case res.Found != nil && !*res.Found,
			res.Found != nil && *res.Found && res.Allowed != nil && !*res.Allowed:
			gone = append(gone, verdict{u: u, gone: true})
		case res.Error != "" || res.Found == nil:
			rep.Unsure++ // an ambiguous or failed lookup is not a reason to act
		default:
			v := verdict{u: u}
			if res.Admin != nil {
				v.role = users.RoleUser
				if *res.Admin {
					v.role = users.RoleAdmin
				}
			}
			kept = append(kept, v)
		}
	}

	// A mistake in the settings looks like everyone leaving at once.
	if !force && len(gone) >= holdMinPeople && len(gone)*2 > rep.Checked {
		rep.Held = true
		for _, v := range gone {
			rep.WouldHold = append(rep.WouldHold, v.u.Username)
		}
		sort.Strings(rep.WouldHold)
		log.Printf("ldap: re-check held: %d of %d people look removed; check the directory settings (or force the re-check)", len(gone), rep.Checked)
		gone = nil
	}

	for _, v := range kept {
		rep.Confirmed++
		_ = a.store.MarkDirectoryChecked(v.u.ID)
		changed := false
		if v.role != "" && v.role != v.u.Role {
			if _, err := a.store.UpdateUser(v.u.ID, &users.User{Role: v.role}); err == nil {
				changed = true
				log.Printf("ldap: %q is now %s", v.u.Username, v.role)
			}
		}
		if st := states[v.u.ID]; st.DisabledAt != nil {
			if err := a.store.EnableUser(v.u.ID); err == nil {
				rep.Enabled = append(rep.Enabled, v.u.Username)
				a.hooks.resume(v.u.ID)
				changed = true
				log.Printf("ldap: %q is back in the directory; account switched on", v.u.Username)
			}
		}
		if changed && a.sessions != nil {
			a.sessions.Forget(v.u.ID)
		}
	}
	for _, v := range gone {
		if states[v.u.ID].DisabledAt != nil {
			continue // already off
		}
		if err := a.store.DisableUser(v.u.ID); err != nil {
			log.Printf("ldap: could not switch off %q: %v", v.u.Username, err)
			continue
		}
		rep.Disabled = append(rep.Disabled, v.u.Username)
		if a.sessions != nil {
			a.sessions.Forget(v.u.ID)
		}
		a.hooks.suspend(v.u.ID)
		a.hooks.revoke(v.u.ID)
		log.Printf("ldap: %q is no longer in the directory (or not allowed); account switched off, sessions ended", v.u.Username)
	}
	sort.Strings(rep.Disabled)
	sort.Strings(rep.Enabled)
	return rep
}

// RunRecheck checks the directory accounts on the schedule set by
// SetRecheckInterval until ctx ends. A change to the interval restarts the wait.
func (a *API) RunRecheck(ctx context.Context) {
	for {
		var tick <-chan time.Time
		if d := a.recheckInterval(); d > 0 {
			tick = time.After(d)
		}
		select {
		case <-ctx.Done():
			return
		case <-a.recheckKick:
			continue
		case <-tick:
			cctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
			a.RecheckDirectory(cctx, false)
			cancel()
		}
	}
}

// AdminLDAPRecheck POST /api/v1/admin/ldap/recheck[?force=1]
func (a *API) AdminLDAPRecheck(w http.ResponseWriter, r *http.Request) {
	if !a.hasDirectory() {
		writeErr(w, http.StatusConflict, "directory sign-in is not turned on")
		return
	}
	rep := a.RecheckDirectory(r.Context(), r.URL.Query().Get("force") == "1")
	writeJSON(w, http.StatusOK, rep)
}

// lastRecheck is the most recent pass, for the status page.
func (a *API) lastRecheck() *RecheckReport {
	a.recheck.mu.Lock()
	defer a.recheck.mu.Unlock()
	return a.recheck.last
}
