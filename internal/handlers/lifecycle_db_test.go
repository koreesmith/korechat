package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/ldapauth"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

// ─── the session cache, with no database ─────────────────────────────────────

func TestSessionCacheVerdicts(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 30, 500_000_000, time.UTC)
	st := auth.SessionState{Exists: true, Role: "user"}
	var loads int
	var loadErr error
	c := auth.NewSessionCache(func(id string) (auth.SessionState, error) {
		loads++
		if loadErr != nil {
			return auth.SessionState{}, loadErr
		}
		return st, nil
	}, time.Minute)

	issued := now.Add(-time.Hour).Truncate(time.Second)
	if role, v := c.Check("u1", issued); v != auth.SessionOK || role != "user" {
		t.Fatalf("ordinary session: %q %v", role, v)
	}
	c.Check("u1", issued)
	if loads != 1 {
		t.Errorf("%d loads for two checks, want the second to come from memory", loads)
	}

	st = auth.SessionState{Exists: true, Role: "admin"}
	if role, _ := c.Check("u1", issued); role != "user" {
		t.Error("a change was seen before Forget or the lifetime ran out")
	}
	c.Forget("u1")
	if role, v := c.Check("u1", issued); v != auth.SessionOK || role != "admin" {
		t.Errorf("after Forget: %q %v, want the new role", role, v)
	}

	for name, s := range map[string]auth.SessionState{
		"switched off":  {Exists: true, Disabled: true, Role: "user"},
		"deleted":       {Exists: false},
		"ended earlier": {Exists: true, Role: "user", ValidFrom: issued},                // issued in the same second: refused
		"ended later":   {Exists: true, Role: "user", ValidFrom: issued.Add(time.Hour)}, // issued before: refused
	} {
		st = s
		c.Forget("u1")
		if _, v := c.Check("u1", issued); v != auth.SessionRevoked {
			t.Errorf("%s: verdict %v, want revoked", name, v)
		}
	}
	st = auth.SessionState{Exists: true, Role: "user", ValidFrom: issued.Add(-time.Hour)}
	c.Forget("u1")
	if _, v := c.Check("u1", issued); v != auth.SessionOK {
		t.Error("a session issued after the cut-off was refused")
	}

	// Database trouble: keep going on what is known, but never invent a yes.
	loadErr = errors.New("db down")
	if _, v := c.Check("u1", issued); v != auth.SessionUnknown && v != auth.SessionOK {
		t.Errorf("with a stale answer: %v", v)
	}
	if _, v := c.Check("never-seen", issued); v != auth.SessionUnknown {
		t.Errorf("unknown person during an outage: %v, want unknown (503), not allowed", v)
	}
}

// ─── the middleware, with a database ─────────────────────────────────────────

func TestSessionsEndWhenAnAccountIsSwitchedOffOrDeleted(t *testing.T) {
	db := testdb.New(t)
	u, err := db.CreateUser(&users.User{Username: "carol", AuthSource: users.SourceLDAP})
	if err != nil {
		t.Fatal(err)
	}
	cache := auth.NewSessionCache(db.SessionState, time.Hour) // long: only Forget can make changes show
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, cache))
		r.Get("/who", func(w http.ResponseWriter, r *http.Request) {
			c, _ := auth.ClaimsFromCtx(r.Context())
			w.Write([]byte(c.Role))
		})
	})
	get := func(c *http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/who", nil)
		req.AddCookie(c)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	old := cookieFor(t, u.ID, "carol")

	if w := get(old); w.Code != 200 || w.Body.String() != "user" {
		t.Fatalf("a good session: %d %q", w.Code, w.Body.String())
	}

	// A role changed in the database shows on the next request, not at expiry.
	db.UpdateUser(u.ID, &users.User{Role: users.RoleAdmin})
	cache.Forget(u.ID)
	if w := get(old); w.Body.String() != "admin" {
		t.Errorf("role after promotion = %q, the cookie's old role must not win", w.Body.String())
	}

	if err := db.DisableUser(u.ID); err != nil {
		t.Fatal(err)
	}
	cache.Forget(u.ID)
	w := get(old)
	if w.Code != 401 {
		t.Fatalf("switched off: %d, want 401", w.Code)
	}
	cleared := false
	for _, c := range w.Result().Cookies() {
		if c.MaxAge < 0 {
			cleared = true
		}
	}
	if !cleared {
		t.Error("the dead session cookie was not cleared")
	}

	// Switching back on does not revive sessions that were ended.
	db.EnableUser(u.ID)
	cache.Forget(u.ID)
	if w := get(old); w.Code != 401 {
		t.Errorf("an ended session came back after the account was re-enabled: %d", w.Code)
	}
	time.Sleep(1100 * time.Millisecond) // tokens carry whole seconds
	if w := get(cookieFor(t, u.ID, "carol")); w.Code != 200 {
		t.Errorf("a new sign-in after re-enabling: %d, want 200", w.Code)
	}

	db.DeleteUser(u.ID)
	cache.Forget(u.ID)
	if w := get(cookieFor(t, u.ID, "carol")); w.Code != 401 {
		t.Errorf("a deleted account's session: %d, want 401", w.Code)
	}
}

// ─── re-checking the directory ───────────────────────────────────────────────

type hookLog struct {
	mu                        sync.Mutex
	revoked, stopped, resumed []string
}

func (h *hookLog) hooks() SessionHooks {
	add := func(l *[]string) func(string) {
		return func(id string) { h.mu.Lock(); *l = append(*l, id); h.mu.Unlock() }
	}
	return SessionHooks{Revoke: add(&h.revoked), Suspend: add(&h.stopped), Resume: add(&h.resumed)}
}

func recheckFixture(t *testing.T, names ...string) (*API, *fakeDir, *hookLog, map[string]*users.User) {
	t.Helper()
	db := testdb.New(t)
	dir := newFakeDir()
	for _, n := range names {
		dir.ident[n] = &ldapauth.Identity{Username: n}
		dir.pw[n] = n + "-pass"
	}
	a := &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute)}
	a.SetDirectory(dir)
	cache := auth.NewSessionCache(db.SessionState, time.Hour)
	a.SetSessions(cache)
	hl := &hookLog{}
	a.SetSessionHooks(hl.hooks())
	people := map[string]*users.User{}
	for _, n := range names {
		u, err := db.CreateUser(&users.User{Username: n, AuthSource: users.SourceLDAP})
		if err != nil {
			t.Fatal(err)
		}
		people[n] = u
	}
	return a, dir, hl, people
}

func disabled(t *testing.T, a *API, u *users.User) bool {
	t.Helper()
	st, err := a.store.SessionState(u.ID)
	if err != nil {
		t.Fatal(err)
	}
	return st.Disabled
}

func TestRecheckSwitchesOffPeopleWhoLeft(t *testing.T) {
	ctx := context.Background()
	a, dir, hl, p := recheckFixture(t, "ann", "ben", "cat", "dan", "eve")
	local := &users.User{Username: "localadmin", Role: users.RoleAdmin}
	local.SetPassword("local-pass-1")
	local, _ = a.store.CreateUser(local)

	t.Run("everyone still there: nobody changes, all are confirmed", func(t *testing.T) {
		rep := a.RecheckDirectory(ctx, false)
		if rep.Checked != 5 || rep.Confirmed != 5 || len(rep.Disabled) != 0 || rep.Unavailable {
			t.Errorf("report %+v", rep)
		}
		got, _ := a.store.UserStates()
		if got[p["ann"].ID].CheckedAt == nil {
			t.Error("the confirmation time was not recorded")
		}
		if got[local.ID].CheckedAt != nil {
			t.Error("a local account was sent to the directory")
		}
	})

	t.Run("an outage changes nothing and signs nobody out", func(t *testing.T) {
		dir.down = true
		dir.gone["ann"] = true // would be removed, but the directory cannot say so
		rep := a.RecheckDirectory(ctx, false)
		dir.down = false
		if !rep.Unavailable || len(rep.Disabled) != 0 || disabled(t, a, p["ann"]) || len(hl.revoked) != 0 {
			t.Errorf("outage report %+v revoked=%v", rep, hl.revoked)
		}
	})

	t.Run("someone who left is switched off, signed out and disconnected", func(t *testing.T) {
		rep := a.RecheckDirectory(ctx, false) // ann is still gone
		if len(rep.Disabled) != 1 || rep.Disabled[0] != "ann" || rep.Held {
			t.Fatalf("report %+v", rep)
		}
		if !disabled(t, a, p["ann"]) || disabled(t, a, p["ben"]) {
			t.Error("the wrong accounts were switched off")
		}
		if len(hl.stopped) != 1 || hl.stopped[0] != p["ann"].ID || len(hl.revoked) != 1 || hl.revoked[0] != p["ann"].ID {
			t.Errorf("hooks: stopped=%v revoked=%v", hl.stopped, hl.revoked)
		}
		if _, v := a.sessions.Check(p["ann"].ID, time.Now()); v != auth.SessionRevoked {
			t.Error("her sessions still count")
		}
		if _, err := a.store.GetUserByID(p["ann"].ID); err != nil {
			t.Error("the account itself was deleted; it must stay")
		}
		if again := a.RecheckDirectory(ctx, false); len(again.Disabled) != 0 || len(hl.stopped) != 1 {
			t.Errorf("a second pass switched her off again: %+v stopped=%v", again, hl.stopped)
		}
	})

	t.Run("an unclear answer is not a reason to act", func(t *testing.T) {
		dir.unsure["ben"] = true
		rep := a.RecheckDirectory(ctx, false)
		delete(dir.unsure, "ben")
		if rep.Unsure != 1 || disabled(t, a, p["ben"]) {
			t.Errorf("report %+v", rep)
		}
	})

	t.Run("no longer allowed counts as leaving", func(t *testing.T) {
		dir.notAllowed["cat"] = true
		rep := a.RecheckDirectory(ctx, false)
		if len(rep.Disabled) != 1 || rep.Disabled[0] != "cat" || !disabled(t, a, p["cat"]) {
			t.Errorf("report %+v", rep)
		}
	})

	t.Run("coming back switches the account on again", func(t *testing.T) {
		delete(dir.gone, "ann")
		rep := a.RecheckDirectory(ctx, false)
		if len(rep.Enabled) != 1 || rep.Enabled[0] != "ann" || disabled(t, a, p["ann"]) {
			t.Fatalf("report %+v", rep)
		}
		if len(hl.resumed) != 1 || hl.resumed[0] != p["ann"].ID {
			t.Errorf("her IRC connections were not resumed: %v", hl.resumed)
		}
		// Her old sessions stay ended: she signs in again.
		if _, v := a.sessions.Check(p["ann"].ID, time.Now().Add(-time.Hour)); v != auth.SessionRevoked {
			t.Error("an old session came back with the account")
		}
	})

	t.Run("signing in with a working password also brings someone back", func(t *testing.T) {
		if !disabled(t, a, p["cat"]) {
			t.Fatal("setup: cat should still be off")
		}
		delete(dir.notAllowed, "cat")
		a.signInDirectoryForTest(t, "cat", "cat-pass")
		if disabled(t, a, p["cat"]) {
			t.Error("cat signed in successfully but stays switched off")
		}
	})
}

func TestRecheckHoldsWhenMostPeopleLookGone(t *testing.T) {
	ctx := context.Background()
	a, dir, hl, p := recheckFixture(t, "ann", "ben", "cat", "dan")
	for _, n := range []string{"ann", "ben", "cat"} {
		dir.gone[n] = true // a wrong search base looks exactly like this
	}
	rep := a.RecheckDirectory(ctx, false)
	if !rep.Held || len(rep.Disabled) != 0 || len(rep.WouldHold) != 3 {
		t.Fatalf("report %+v", rep)
	}
	for _, n := range []string{"ann", "ben", "cat", "dan"} {
		if disabled(t, a, p[n]) {
			t.Errorf("%s was switched off during a hold", n)
		}
	}
	if len(hl.revoked) != 0 {
		t.Errorf("connections were closed during a hold: %v", hl.revoked)
	}
	forced := a.RecheckDirectory(ctx, true)
	if forced.Held || len(forced.Disabled) != 3 || !disabled(t, a, p["ann"]) || disabled(t, a, p["dan"]) {
		t.Errorf("forced report %+v", forced)
	}

	// One person leaving from a small instance is not a mass removal.
	a2, dir2, _, p2 := recheckFixture(t, "solo", "duo")
	dir2.gone["solo"] = true
	if rep := a2.RecheckDirectory(ctx, false); rep.Held || !disabled(t, a2, p2["solo"]) {
		t.Errorf("a single departure was held: %+v", rep)
	}
}

func TestRecheckKeepsRolesInStepWhenTheDirectoryManagesThem(t *testing.T) {
	a, dir, _, p := recheckFixture(t, "ann", "ben")
	dir.roles = true
	dir.ident["ann"].Admin = true
	a.RecheckDirectory(context.Background(), false)
	if got, _ := a.store.GetUserByID(p["ann"].ID); got.Role != users.RoleAdmin {
		t.Errorf("ann is %s, the directory says admin", got.Role)
	}
	a.store.UpdateUser(p["ben"].ID, &users.User{Role: users.RoleAdmin}) // hand-set, but the directory says no
	a.RecheckDirectory(context.Background(), false)
	if got, _ := a.store.GetUserByID(p["ben"].ID); got.Role != users.RoleUser {
		t.Errorf("ben is %s, the directory says user", got.Role)
	}
}

func TestAdminSeesWhoIsOffAndCanRecheck(t *testing.T) {
	a, dir, _, p := recheckFixture(t, "ann", "ben")
	root := &users.User{Username: "root", Role: users.RoleAdmin}
	root.SetPassword("root-password")
	root, _ = a.store.CreateUser(root)
	a.SetRecheckInterval(time.Hour)
	dir.gone["ann"] = true

	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, a.sessions))
		r.Get("/admin/users", a.AdminListUsers)
		r.Get("/admin/ldap", a.AdminLDAPStatus)
		r.Post("/admin/ldap/recheck", a.AdminLDAPRecheck)
	})
	do := func(method, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.AddCookie(cookieFor(t, root.ID, "root"))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	if w := do("POST", "/admin/ldap/recheck"); w.Code != 200 {
		t.Fatalf("recheck = %d %s", w.Code, w.Body.String())
	}
	var list []users.User
	json.Unmarshal(do("GET", "/admin/users").Body.Bytes(), &list)
	seen := map[string]users.User{}
	for _, u := range list {
		seen[u.Username] = u
	}
	if seen["ann"].DisabledAt == nil || seen["ben"].DisabledAt != nil || seen["ben"].DirectoryCheckedAt == nil || seen["root"].DirectoryCheckedAt != nil {
		t.Errorf("admin list did not show the states: %+v", seen)
	}
	var st struct {
		Seconds int            `json:"recheck_seconds"`
		Last    *RecheckReport `json:"last_recheck"`
	}
	json.Unmarshal(do("GET", "/admin/ldap").Body.Bytes(), &st)
	if st.Seconds != 3600 || st.Last == nil || len(st.Last.Disabled) != 1 {
		t.Errorf("status = %+v", st)
	}
	_ = p
}

func TestDeletingAnAccountEndsItsConnections(t *testing.T) {
	a, _, hl, p := recheckFixture(t, "ann")
	root := &users.User{Username: "root", Role: users.RoleAdmin}
	root.SetPassword("root-password")
	root, _ = a.store.CreateUser(root)
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, a.sessions))
		r.Delete("/admin/users/{id}", a.AdminDeleteUser)
	})
	req := httptest.NewRequest("DELETE", "/admin/users/"+p["ann"].ID, nil)
	req.AddCookie(cookieFor(t, root.ID, "root"))
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != 204 || len(hl.stopped) != 1 || len(hl.revoked) != 1 {
		t.Errorf("delete = %d stopped=%v revoked=%v", w.Code, hl.stopped, hl.revoked)
	}
}

// signInDirectoryForTest signs in through the real login handler.
func (a *API) signInDirectoryForTest(t *testing.T, name, pass string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": name, "password": pass})
	req := httptest.NewRequest("POST", "/login", bytes.NewReader(body))
	req.RemoteAddr = "10.0.0.9:1234"
	w := httptest.NewRecorder()
	a.Login(w, req)
	if w.Code != 200 {
		t.Fatalf("sign-in for %s = %d %s", name, w.Code, w.Body.String())
	}
}
