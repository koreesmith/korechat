package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/config"
	"github.com/koree/korechat/internal/ldapauth"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

// fakeDir stands in for the directory. It knows a few people and counts how
// often it is asked.
type fakeDir struct {
	mu    sync.Mutex
	calls int
	down  bool
	roles bool // an admin filter is set
	pw    map[string]string
	ident map[string]*ldapauth.Identity

	gone       map[string]bool // removed from the directory
	notAllowed map[string]bool // still there, but the allow filter now refuses them
	unsure     map[string]bool // the lookup gives no clear answer
}

func newFakeDir() *fakeDir {
	return &fakeDir{
		gone: map[string]bool{}, notAllowed: map[string]bool{}, unsure: map[string]bool{},
		pw: map[string]string{"carol": "carol-pass", "dave": "dave-pass", "robert": "robert-pass"},
		ident: map[string]*ldapauth.Identity{
			"carol":  {Username: "carol", DisplayName: "Carol Jones"},
			"dave":   {Username: "dave", DisplayName: "Dave Admin", Admin: true},
			"robert": {Username: "bob", DisplayName: "Robert (is bob)"}, // directory name matches a local account
		},
	}
}

func (f *fakeDir) Authenticate(_ context.Context, name, pass string) (*ldapauth.Identity, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	if f.down {
		return nil, fmt.Errorf("%w: connection refused", ldapauth.ErrUnavailable)
	}
	want, ok := f.pw[strings.ToLower(name)]
	if !ok || pass == "" || pass != want {
		return nil, ldapauth.ErrInvalidCredentials
	}
	id := *f.ident[strings.ToLower(name)]
	id.RoleManaged = f.roles
	return &id, nil
}
func (f *fakeDir) Test(_ context.Context, name string) *ldapauth.TestResult {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.down {
		return &ldapauth.TestResult{Error: "could not connect: connection refused"}
	}
	r := &ldapauth.TestResult{Connected: true, Bound: true}
	if name == "" {
		return r
	}
	key := strings.ToLower(name)
	yes, no := true, false
	if f.gone[key] || f.ident[key] == nil {
		r.Found = &no
		return r
	}
	if f.unsure[key] {
		r.Error = "more than one entry matches"
		return r
	}
	r.Found = &yes
	if f.notAllowed[key] {
		r.Allowed = &no
	}
	if f.roles {
		admin := f.ident[key].Admin
		r.Admin = &admin
	}
	return r
}
func (f *fakeDir) Describe() ldapauth.Info { return ldapauth.Info{Enabled: true, URL: "ldaps://fake"} }
func (f *fakeDir) Browse(context.Context) (*ldapauth.Browse, error) {
	if f.down {
		return nil, errors.New("could not connect: refused")
	}
	return &ldapauth.Browse{
		Groups: []ldapauth.Group{{DN: "cn=irc,ou=Group,dc=x", Name: "irc", Members: 3}, {DN: "cn=ircadmin,ou=Group,dc=x", Name: "ircadmin", Members: 1}},
		Fields: []string{"cn", "mail", "uid"}, SampleSize: 3, GroupBase: "dc=x",
	}, nil
}

func TestDirectorySignIn(t *testing.T) {
	db := testdb.New(t)
	local := &users.User{Username: "bob", Role: users.RoleAdmin}
	if err := local.SetPassword("local-pass-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateUser(local); err != nil {
		t.Fatal(err)
	}
	dir := newFakeDir()
	a := &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, 10*time.Minute)}
	a.SetDirectory(dir)

	r := chi.NewRouter()
	r.Post("/login", a.Login)
	login := func(user, pass string) (int, *users.User, *http.Cookie) {
		b, _ := json.Marshal(map[string]string{"username": user, "password": pass})
		req := httptest.NewRequest("POST", "/login", bytes.NewReader(b))
		req.RemoteAddr = "10.0.0.7:5555"
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var u users.User
		json.Unmarshal(w.Body.Bytes(), &u)
		var c *http.Cookie
		for _, ck := range w.Result().Cookies() {
			c = ck
		}
		return w.Code, &u, c
	}

	t.Run("a first sign-in creates the account without a stored password", func(t *testing.T) {
		code, u, c := login("carol", "carol-pass")
		if code != 200 || c == nil || u.Username != "carol" || u.AuthSource != "ldap" || u.DisplayName != "Carol Jones" || u.Role != users.RoleUser {
			t.Fatalf("login = %d %+v cookie=%v", code, u, c != nil)
		}
		stored, err := db.GetUserByUsername("carol")
		if err != nil || stored.PasswordHash != "" || !stored.FromDirectory() {
			t.Errorf("stored = %+v, %v", stored, err)
		}
		if stored.CheckPassword("") || stored.CheckPassword("carol-pass") {
			t.Error("a directory account can sign in locally")
		}
	})

	t.Run("signing in again reuses the account and follows the directory name", func(t *testing.T) {
		before, _ := db.GetUserByUsername("carol")
		dir.ident["carol"].DisplayName = "Carol J. Jones"
		code, u, _ := login("CAROL", "carol-pass") // typed in other case
		if code != 200 || u.ID != before.ID || u.DisplayName != "Carol J. Jones" {
			t.Errorf("login = %d %+v, want the same account renamed", code, u)
		}
		all, _ := db.ListUsers()
		n := 0
		for _, x := range all {
			if strings.EqualFold(x.Username, "carol") {
				n++
			}
		}
		if n != 1 {
			t.Errorf("%d carol accounts, want 1", n)
		}
	})

	t.Run("roles are left alone unless the directory manages them", func(t *testing.T) {
		login("dave", "dave-pass")
		d, _ := db.GetUserByUsername("dave")
		if d.Role != users.RoleUser {
			t.Errorf("dave is %s without an admin filter, want user", d.Role)
		}
		db.UpdateUser(d.ID, &users.User{Role: users.RoleAdmin}) // an admin promoted him by hand
		login("dave", "dave-pass")
		if d, _ = db.GetUserByUsername("dave"); d.Role != users.RoleAdmin {
			t.Errorf("a hand-set role was overwritten: %s", d.Role)
		}
	})

	t.Run("an admin filter sets and removes the admin role", func(t *testing.T) {
		dir.roles = true
		defer func() { dir.roles = false }()
		login("dave", "dave-pass")
		if d, _ := db.GetUserByUsername("dave"); d.Role != users.RoleAdmin {
			t.Errorf("dave is %s, want admin", d.Role)
		}
		dir.ident["dave"].Admin = false
		login("dave", "dave-pass")
		if d, _ := db.GetUserByUsername("dave"); d.Role != users.RoleUser {
			t.Errorf("dave is still %s after leaving the group", d.Role)
		}
		dir.ident["dave"].Admin = true
		login("carol", "carol-pass")
		if c, _ := db.GetUserByUsername("carol"); c.Role != users.RoleUser {
			t.Errorf("carol is %s, want user", c.Role)
		}
	})

	t.Run("a local account never goes to the directory", func(t *testing.T) {
		before := dir.calls
		if code, u, _ := login("bob", "local-pass-1"); code != 200 || u.AuthSource != "local" || u.Role != users.RoleAdmin {
			t.Errorf("local login = %d %+v", code, u)
		}
		if code, _, _ := login("bob", "wrong"); code != 401 {
			t.Errorf("wrong local password = %d", code)
		}
		if code, _, _ := login("BOB", "local-pass-1"); code != 200 {
			t.Errorf("local login in other case = %d", code)
		}
		if dir.calls != before {
			t.Errorf("the directory was asked %d times for a local account", dir.calls-before)
		}
	})

	t.Run("a directory name that matches a local account cannot take it over", func(t *testing.T) {
		code, _, c := login("robert", "robert-pass")
		if code != 401 || c != nil {
			t.Errorf("login = %d, cookie=%v; want 401 and no session", code, c != nil)
		}
		if b, _ := db.GetUserByUsername("bob"); b.Role != users.RoleAdmin || b.FromDirectory() || b.DisplayName == "Robert (is bob)" {
			t.Errorf("the local account was changed: %+v", b)
		}
	})

	t.Run("wrong and empty passwords are refused", func(t *testing.T) {
		for _, c := range [][2]string{{"carol", "nope"}, {"carol", ""}, {"nobody", "x"}, {"", ""}, {"*", "x"}, {"carol)(uid=*", "x"}} {
			if code, _, ck := login(c[0], c[1]); code != 401 || ck != nil {
				t.Errorf("login(%q, %q) = %d", c[0], c[1], code)
			}
		}
	})

	t.Run("a directory outage stops directory people but not local ones", func(t *testing.T) {
		dir.down = true
		defer func() { dir.down = false }()
		if code, _, _ := login("carol", "carol-pass"); code != 503 {
			t.Errorf("directory person during outage = %d, want 503", code)
		}
		if code, _, _ := login("newperson", "x"); code != 503 {
			t.Errorf("new person during outage = %d, want 503", code)
		}
		if code, _, _ := login("bob", "local-pass-1"); code != 200 {
			t.Errorf("local admin during outage = %d, want 200", code)
		}
	})

	t.Run("repeated failures are slowed down and a success clears them", func(t *testing.T) {
		a.limiter = newAttemptLimiter(3, 10*time.Minute)
		for i := 0; i < 3; i++ {
			login("carol", "bad")
		}
		before := dir.calls
		if code, _, _ := login("carol", "carol-pass"); code != 429 {
			t.Errorf("after 3 failures = %d, want 429", code)
		}
		if dir.calls != before {
			t.Error("the directory was asked while the person was locked out")
		}
		a.limiter = newAttemptLimiter(3, 10*time.Minute)
		login("carol", "bad")
		login("carol", "bad")
		login("carol", "carol-pass") // clears the count
		login("carol", "bad")
		login("carol", "bad")
		if code, _, _ := login("carol", "carol-pass"); code != 200 {
			t.Errorf("a good sign-in did not clear the failures: %d", code)
		}
	})

	t.Run("with no directory configured unknown people are simply refused", func(t *testing.T) {
		off := &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute)}
		r2 := chi.NewRouter()
		r2.Post("/login", off.Login)
		b, _ := json.Marshal(map[string]string{"username": "carol", "password": "carol-pass"})
		w := httptest.NewRecorder()
		r2.ServeHTTP(w, httptest.NewRequest("POST", "/login", bytes.NewReader(b)))
		if w.Code != 401 {
			t.Errorf("= %d, want 401 (carol exists as a directory account but there is no directory)", w.Code)
		}
	})
}

func TestDirectoryPeopleAndTheirPasswords(t *testing.T) {
	db := testdb.New(t)
	dir := newFakeDir()
	a := &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute)}
	a.SetDirectory(dir)
	carol, err := db.CreateUser(&users.User{Username: "carol", AuthSource: users.SourceLDAP})
	if err != nil {
		t.Fatal(err)
	}
	admin := &users.User{Username: "root", Role: users.RoleAdmin}
	admin.SetPassword("root-password")
	admin, _ = db.CreateUser(admin)

	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Patch("/profile", a.UpdateProfile)
		r.Delete("/profile", a.DeleteAccount)
		r.Patch("/admin/users/{id}", a.AdminUpdateUser)
		r.Get("/admin/ldap", a.AdminLDAPStatus)
		r.Post("/admin/ldap/test", a.AdminLDAPTest)
	})
	do := func(method, path string, body interface{}, c *http.Cookie) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(b))
		req.AddCookie(c)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	cc := cookieFor(t, carol.ID, "carol")

	if w := do("PATCH", "/profile", map[string]string{"current_password": "carol-pass", "new_password": "brand-new-pass"}, cc); w.Code != 403 {
		t.Errorf("changing a directory password = %d, want 403", w.Code)
	}
	if w := do("PATCH", "/profile", map[string]string{"display_name": "Caz"}, cc); w.Code != 200 {
		t.Errorf("other profile changes = %d, want 200", w.Code)
	}
	if w := do("PATCH", "/admin/users/"+carol.ID, map[string]string{"password": "admin-set-pass"}, cookieFor(t, admin.ID, "root")); w.Code != 409 {
		t.Errorf("admin setting a directory password = %d, want 409", w.Code)
	}
	if got, _ := db.GetUserByID(carol.ID); got.PasswordHash != "" {
		t.Error("a password was stored for a directory account")
	}

	if w := do("GET", "/admin/ldap", nil, cookieFor(t, admin.ID, "root")); w.Code != 200 || !strings.Contains(w.Body.String(), `"enabled":true`) || strings.Contains(w.Body.String(), "password") {
		t.Errorf("status = %d %s", w.Code, w.Body.String())
	}
	if w := do("POST", "/admin/ldap/test", map[string]string{"username": "carol"}, cookieFor(t, admin.ID, "root")); w.Code != 200 || !strings.Contains(w.Body.String(), `"bound":true`) {
		t.Errorf("test = %d %s", w.Code, w.Body.String())
	}

	// Deleting the account asks the directory to confirm the password.
	if w := do("DELETE", "/profile", map[string]string{"password": "wrong"}, cc); w.Code != 403 {
		t.Errorf("delete with a wrong password = %d, want 403", w.Code)
	}
	dir.down = true
	if w := do("DELETE", "/profile", map[string]string{"password": "carol-pass"}, cc); w.Code != 503 {
		t.Errorf("delete during an outage = %d, want 503", w.Code)
	}
	dir.down = false
	if _, err := db.GetUserByID(carol.ID); err != nil {
		t.Fatal("the account was deleted without a confirmed password")
	}
}

func TestStatusAndTestWithoutADirectory(t *testing.T) {
	a := &API{}
	w := httptest.NewRecorder()
	a.AdminLDAPStatus(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"enabled":false`) {
		t.Errorf("status = %d %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	a.AdminLDAPTest(w, httptest.NewRequest("POST", "/", strings.NewReader("{}")))
	if w.Code != 409 {
		t.Errorf("test = %d, want 409", w.Code)
	}
}

func TestAttemptLimiterWindow(t *testing.T) {
	now := time.Unix(1000, 0)
	l := newAttemptLimiter(2, time.Minute)
	l.now = func() time.Time { return now }
	l.Fail("k")
	l.Fail("k")
	if l.Allow("k") {
		t.Error("allowed after reaching the limit")
	}
	if !l.Allow("other") {
		t.Error("another key was blocked")
	}
	now = now.Add(61 * time.Second)
	if !l.Allow("k") {
		t.Error("still blocked after the window")
	}
}

// The whole path against a real directory (start it with
// internal/ldapauth/testdata/run-ldap.sh). Skipped unless TEST_LDAP_URL is set.
func TestSignInThroughARealDirectory(t *testing.T) {
	url := os.Getenv("TEST_LDAP_URL")
	if url == "" {
		t.Skip("TEST_LDAP_URL not set")
	}
	client, err := ldapauth.New(config.LDAP{
		URL: url, BindDN: "cn=admin,dc=example,dc=org", BindPassword: "admin-pass",
		UserBase: "ou=people,dc=example,dc=org", UserFilter: "(uid={username})", UsernameAttr: "uid", DisplayAttr: "cn",
		GroupBase: "ou=groups,dc=example,dc=org", AllowFilter: "(&(cn=chat-users)(member={dn}))",
		AdminFilter: "(&(cn=chat-admins)(member={dn}))", AllowPlaintext: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	db := testdb.New(t)
	a := &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute)}
	a.SetDirectory(client)
	r := chi.NewRouter()
	r.Post("/login", a.Login)
	login := func(user, pass string) (int, users.User) {
		b, _ := json.Marshal(map[string]string{"username": user, "password": pass})
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("POST", "/login", bytes.NewReader(b)))
		var u users.User
		json.Unmarshal(w.Body.Bytes(), &u)
		return w.Code, u
	}

	if code, u := login("alice", "alice-pass"); code != 200 || u.Role != users.RoleAdmin || u.DisplayName != "Alice Admin" || u.AuthSource != "ldap" {
		t.Errorf("alice = %d %+v, want an admin from the directory", code, u)
	}
	if code, u := login("bob", "bob-pass"); code != 200 || u.Role != users.RoleUser {
		t.Errorf("bob = %d %+v, want an ordinary user", code, u)
	}
	if code, _ := login("carol", "carol-pass"); code != 401 {
		t.Errorf("carol (right password, not in the group) = %d, want 401", code)
	}
	if code, _ := login("alice", "wrong"); code != 401 {
		t.Errorf("wrong password = %d, want 401", code)
	}
	if code, _ := login("*)(uid=*", "alice-pass"); code != 401 {
		t.Errorf("injection = %d, want 401", code)
	}
	if got, err := db.GetUserByUsername("carol"); err == nil {
		t.Errorf("carol was given an account: %+v", got)
	}
}
