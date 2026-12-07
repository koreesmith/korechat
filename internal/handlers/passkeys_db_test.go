package handlers

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/passkey"
	"github.com/koree/korechat/internal/passkey/passkeytest"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

const pkSite = "https://chat.example.org"
const pkPassword = "correct horse battery"

type pkFixture struct {
	t      *testing.T
	a      *API
	db     *store.DB
	router http.Handler
	alice  *users.User
	bob    *users.User
}

func newPKFixture(t *testing.T, on bool) *pkFixture {
	t.Helper()
	db := testdb.New(t)
	f := &pkFixture{t: t, db: db}
	f.a = &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute), recheckKick: make(chan struct{}, 1)}
	if on {
		svc, err := passkey.New("KoreChat", pkSite)
		if err != nil {
			t.Fatal(err)
		}
		f.a.SetPasskeys(svc)
	}
	mk := func(name string) *users.User {
		u := &users.User{Username: name, DisplayName: strings.ToUpper(name[:1]) + name[1:]}
		if err := u.SetPassword(pkPassword); err != nil {
			t.Fatal(err)
		}
		c, err := db.CreateUser(u)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	f.alice, f.bob = mk("alice"), mk("bob")
	r := chi.NewRouter()
	r.Get("/auth/passkeys/config", f.a.PasskeyConfig)
	r.Post("/auth/passkeys/login/begin", f.a.PasskeyLoginBegin)
	r.Post("/auth/passkeys/login/finish", f.a.PasskeyLoginFinish)
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/profile/passkeys", f.a.ListPasskeys)
		r.Post("/profile/passkeys/begin", f.a.PasskeyRegisterBegin)
		r.Post("/profile/passkeys/finish", f.a.PasskeyRegisterFinish)
		r.Patch("/profile/passkeys/{id}", f.a.RenamePasskey)
		r.Delete("/profile/passkeys/{id}", f.a.DeletePasskey)
		r.Get("/auth/me", f.a.Me)
	})
	f.router = r
	return f
}

type pkResp struct {
	code   int
	body   map[string]interface{}
	cookie *http.Cookie
}

func (f *pkFixture) send(method, path string, body []byte, as *users.User) pkResp {
	f.t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.RemoteAddr = "203.0.113.7:4000"
	if as != nil {
		issue := httptest.NewRecorder()
		if err := auth.IssueToken(issue, httptest.NewRequest("GET", "/", nil), histSecret, as.ID, as.Username, as.DisplayName, string(as.Role)); err != nil {
			f.t.Fatal(err)
		}
		req.AddCookie(issue.Result().Cookies()[0])
	}
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	out := pkResp{code: rec.Code}
	json.Unmarshal(rec.Body.Bytes(), &out.body)
	if cs := rec.Result().Cookies(); len(cs) > 0 {
		out.cookie = cs[0]
	}
	return out
}

func (f *pkFixture) json(method, path string, v interface{}, as *users.User) pkResp {
	b, _ := json.Marshal(v)
	return f.send(method, path, b, as)
}

func challenge(t *testing.T, opts interface{}) string {
	t.Helper()
	b, _ := json.Marshal(opts)
	var o struct {
		PublicKey struct {
			Challenge string `json:"challenge"`
		} `json:"publicKey"`
	}
	json.Unmarshal(b, &o)
	if o.PublicKey.Challenge == "" {
		t.Fatalf("no challenge in %s", b)
	}
	return o.PublicKey.Challenge
}

func bodyOf(r *http.Request) []byte { b, _ := io.ReadAll(r.Body); return b }

// addPasskey registers key for u through the endpoints, as the page would.
func (f *pkFixture) addPasskey(u *users.User, key *passkeytest.SoftKey, name string) pkResp {
	f.t.Helper()
	begin := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, u)
	if begin.code != 200 {
		f.t.Fatalf("begin: %d %v", begin.code, begin.body)
	}
	return f.send("POST", "/profile/passkeys/finish?name="+url.QueryEscape(name), bodyOf(key.Create(challenge(f.t, begin.body["options"]), nil)), u)
}

// signIn runs a whole sign-in with key. It returns the begin and finish answers.
func (f *pkFixture) signIn(key *passkeytest.SoftKey, mutate func([]byte, *[]byte)) pkResp {
	f.t.Helper()
	begin := f.send("POST", "/auth/passkeys/login/begin", nil, nil)
	if begin.code != 200 {
		return begin
	}
	return f.send("POST", "/auth/passkeys/login/finish?session="+begin.body["session"].(string),
		bodyOf(key.Assert(challenge(f.t, begin.body["options"]), nil, mutate)), nil)
}

func (f *pkFixture) key(u *users.User) *passkeytest.SoftKey {
	return passkeytest.New(f.t, "chat.example.org", pkSite, []byte(u.ID))
}

func TestPasskeyRegisterAndSignInThroughTheEndpoints(t *testing.T) {
	f := newPKFixture(t, true)
	if c := f.send("GET", "/auth/passkeys/config", nil, nil); c.code != 200 || c.body["available"] != true {
		t.Errorf("config: %d %v", c.code, c.body)
	}
	key := f.key(f.alice)
	added := f.addPasskey(f.alice, key, "Work laptop")
	if added.code != 201 || added.body["name"] != "Work laptop" || added.body["id"] == "" {
		t.Fatalf("added: %d %v", added.code, added.body)
	}
	for _, secret := range []string{"public_key", "publicKey", "credential_id", "sign_count"} {
		if _, leaked := added.body[secret]; leaked {
			t.Errorf("the answer carries %q", secret)
		}
	}
	list := f.send("GET", "/profile/passkeys", nil, f.alice)
	if list.code != 200 || len(list.body["passkeys"].([]interface{})) != 1 || list.body["allowed"] != true || list.body["available"] != true {
		t.Fatalf("list: %d %v", list.code, list.body)
	}

	key.Counter = 1
	in := f.signIn(key, nil)
	if in.code != 200 || in.body["username"] != "alice" || in.cookie == nil || in.cookie.Value == "" {
		t.Fatalf("sign-in: %d %v cookie=%v", in.code, in.body, in.cookie)
	}
	if _, has := in.body["password_hash"]; has {
		t.Error("the answer carries the password hash")
	}
	// The cookie it gave is a working session for the same person.
	req := httptest.NewRequest("GET", "/auth/me", nil)
	req.AddCookie(in.cookie)
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"alice"`) {
		t.Errorf("session from a passkey: %d %s", rec.Code, rec.Body.String())
	}
	// The counter and the time of use were kept.
	p, _ := f.db.PasskeyByCredential(key.CredID)
	if p.SignCount != 1 || p.LastUsedAt == nil {
		t.Errorf("after use: count %d, last used %v", p.SignCount, p.LastUsedAt)
	}
}

func TestPasskeysAreOffWithoutASiteAddress(t *testing.T) {
	f := newPKFixture(t, false)
	if c := f.send("GET", "/auth/passkeys/config", nil, nil); c.body["available"] != false {
		t.Errorf("config: %v", c.body)
	}
	for _, c := range []struct{ m, p string }{{"POST", "/auth/passkeys/login/begin"}, {"POST", "/auth/passkeys/login/finish"}} {
		if r := f.send(c.m, c.p, nil, nil); r.code != 404 {
			t.Errorf("%s %s: %d", c.m, c.p, r.code)
		}
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, f.alice); r.code != 404 {
		t.Errorf("register begin: %d", r.code)
	}
	if r := f.send("GET", "/profile/passkeys", nil, f.alice); r.code != 200 || r.body["available"] != false {
		t.Errorf("list: %d %v", r.code, r.body)
	}
}

func TestAddingAPasskeyNeedsThePassword(t *testing.T) {
	f := newPKFixture(t, true)
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "wrong"}, f.alice); r.code != 403 {
		t.Errorf("wrong password: %d", r.code)
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{}, f.alice); r.code != 403 {
		t.Errorf("no password: %d", r.code)
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, nil); r.code != 401 {
		t.Errorf("not signed in: %d", r.code)
	}
	// Guessing is slowed: after a few wrong tries even the right one waits.
	for i := 0; i < 8; i++ {
		f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "guess"}, f.alice)
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, f.alice); r.code != 429 {
		t.Errorf("after many wrong passwords: %d, want 429", r.code)
	}
}

func TestOnlyTheSessionOwnerCanFinishARegistration(t *testing.T) {
	f := newPKFixture(t, true)
	begin := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, f.alice)
	ch := challenge(t, begin.body["options"])
	bobsKey := f.key(f.bob)
	// Bob answers Alice's challenge with his own device: he has no ceremony.
	if r := f.send("POST", "/profile/passkeys/finish", bodyOf(bobsKey.Create(ch, nil)), f.bob); r.code != 409 {
		t.Errorf("bob finishing alice's: %d", r.code)
	}
	if list, _ := f.db.UserPasskeys(f.bob.ID); len(list) != 0 {
		t.Error("bob got a passkey")
	}
	// Alice can, once.
	k := f.key(f.alice)
	body := bodyOf(k.Create(ch, nil))
	if r := f.send("POST", "/profile/passkeys/finish", body, f.alice); r.code != 201 {
		t.Errorf("alice's own: %d %v", r.code, r.body)
	}
	if r := f.send("POST", "/profile/passkeys/finish", body, f.alice); r.code != 409 {
		t.Errorf("the same answer twice: %d", r.code)
	}
}

func TestADeviceCannotBeRegisteredTwice(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	if r := f.addPasskey(f.alice, key, "one"); r.code != 201 {
		t.Fatalf("first: %d", r.code)
	}
	// The same credential offered by someone else is refused: it is already taken.
	begin := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, f.bob)
	stolen := *key
	stolen.Handle = []byte(f.bob.ID)
	if r := f.send("POST", "/profile/passkeys/finish", bodyOf(stolen.Create(challenge(t, begin.body["options"]), nil)), f.bob); r.code != 409 {
		t.Errorf("a credential already registered to alice: %d %v", r.code, r.body)
	}
	if list, _ := f.db.UserPasskeys(f.bob.ID); len(list) != 0 {
		t.Error("bob holds alice's credential")
	}
}

func TestSignInRefusals(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	f.addPasskey(f.alice, key, "k")
	key.Counter = 1

	// Forged answers.
	evil := *key
	evil.Origin = "https://evil.example.net"
	if r := f.signIn(&evil, nil); r.code != 401 {
		t.Errorf("another origin: %d", r.code)
	}
	noUV := *key
	noUV.UV = false
	if r := f.signIn(&noUV, nil); r.code != 401 {
		t.Errorf("no user verification: %d", r.code)
	}
	if r := f.signIn(f.key(f.alice), nil); r.code != 401 {
		t.Errorf("a passkey nobody registered: %d", r.code)
	}
	// The answers never say which part was wrong.
	r := f.signIn(&evil, nil)
	if r.body["error"] != "passkey sign-in failed" {
		t.Errorf("error text: %v", r.body)
	}

	// A made-up or reused ceremony id.
	if r := f.send("POST", "/auth/passkeys/login/finish?session=nope", bodyOf(key.Assert("x", nil, nil)), nil); r.code != 401 {
		t.Errorf("made-up ceremony: %d", r.code)
	}
	if r := f.send("POST", "/auth/passkeys/login/finish", bodyOf(key.Assert("x", nil, nil)), nil); r.code != 401 {
		t.Errorf("no ceremony: %d", r.code)
	}
	// The real one still works after all that.
	if r := f.signIn(key, nil); r.code != 200 {
		t.Errorf("a good sign-in after the refusals: %d %v", r.code, r.body)
	}
}

func TestAReplayedSignInIsRefused(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	f.addPasskey(f.alice, key, "k")
	key.Counter = 1
	begin := f.send("POST", "/auth/passkeys/login/begin", nil, nil)
	id := begin.body["session"].(string)
	answer := bodyOf(key.Assert(challenge(t, begin.body["options"]), nil, nil))
	if r := f.send("POST", "/auth/passkeys/login/finish?session="+id, answer, nil); r.code != 200 {
		t.Fatalf("first: %d", r.code)
	}
	if r := f.send("POST", "/auth/passkeys/login/finish?session="+id, answer, nil); r.code != 401 {
		t.Errorf("replay: %d, want 401", r.code)
	}
}

func TestACopiedPasskeyIsRefusedAndTheRealCounterKept(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	f.addPasskey(f.alice, key, "k")
	key.Counter = 10
	if r := f.signIn(key, nil); r.code != 200 {
		t.Fatalf("first: %d", r.code)
	}
	key.Counter = 4 // a copy that is behind
	if r := f.signIn(key, nil); r.code != 401 {
		t.Errorf("a counter that went backwards: %d, want 401", r.code)
	}
	if p, _ := f.db.PasskeyByCredential(key.CredID); p.SignCount != 10 {
		t.Errorf("the stored counter became %d", p.SignCount)
	}
	key.Counter = 11 // the real device carries on
	if r := f.signIn(key, nil); r.code != 200 {
		t.Errorf("the real device afterwards: %d", r.code)
	}
}

func TestDisabledAccountsCannotUsePasskeys(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	f.addPasskey(f.alice, key, "k")
	key.Counter = 1
	if err := f.db.DisableUser(f.alice.ID); err != nil {
		t.Fatal(err)
	}
	if r := f.signIn(key, nil); r.code != 401 {
		t.Errorf("a disabled account: %d", r.code)
	}
	f.db.EnableUser(f.alice.ID)
	if r := f.signIn(key, nil); r.code != 200 {
		t.Errorf("switched back on: %d", r.code)
	}
}

// A directory person: no KoreChat password, so adding a passkey is confirmed
// with the directory password, and every passkey sign-in asks the directory.
type dirPK struct {
	*pkFixture
	dir   *fakeDir
	carol *users.User
	key   *passkeytest.SoftKey
}

func newDirPK(t *testing.T) *dirPK {
	t.Helper()
	f := newPKFixture(t, true)
	d := &dirPK{pkFixture: f, dir: newFakeDir()}
	f.a.SetDirectory(d.dir)
	c, err := f.db.CreateUser(&users.User{Username: "carol", DisplayName: "Carol Jones", AuthSource: users.SourceLDAP, Role: users.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	d.carol = c
	d.key = f.key(c)
	begin := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "carol-pass"}, c)
	if begin.code != 200 {
		t.Fatalf("adding with the directory password: %d %v", begin.code, begin.body)
	}
	if r := f.send("POST", "/profile/passkeys/finish?name=phone", bodyOf(d.key.Create(challenge(t, begin.body["options"]), nil)), c); r.code != 200 && r.code != 201 {
		t.Fatalf("finishing: %d %v", r.code, r.body)
	}
	return d
}

func (d *dirPK) signInNow() int {
	d.key.Counter++
	return d.signIn(d.key, nil).code
}

func TestDirectoryAccountsAddAPasskeyWithTheirDirectoryPassword(t *testing.T) {
	f := newPKFixture(t, true)
	dir := newFakeDir()
	f.a.SetDirectory(dir)
	carol, _ := f.db.CreateUser(&users.User{Username: "carol", AuthSource: users.SourceLDAP, Role: users.RoleUser})
	if r := f.send("GET", "/profile/passkeys", nil, carol); r.body["allowed"] != true {
		t.Errorf("a directory account is offered passkeys while the directory is on: %v", r.body)
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "wrong"}, carol); r.code != 403 {
		t.Errorf("a wrong directory password: %d", r.code)
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": pkPassword}, carol); r.code != 403 {
		t.Errorf("a local password for a directory account: %d", r.code)
	}
	dir.down = true
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "carol-pass"}, carol); r.code != 503 {
		t.Errorf("directory down: %d, want 503", r.code)
	}
	dir.down = false
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "carol-pass"}, carol); r.code != 200 {
		t.Errorf("the right directory password: %d", r.code)
	}
	f.a.SetDirectory(nil)
	if r := f.send("GET", "/profile/passkeys", nil, carol); r.body["allowed"] != false {
		t.Errorf("with no directory a directory account is not offered passkeys: %v", r.body)
	}
	if r := f.json("POST", "/profile/passkeys/begin", map[string]string{"password": "carol-pass"}, carol); r.code != 503 {
		t.Errorf("no directory: %d, want 503", r.code)
	}
}

func TestDirectoryPasskeySignInAsksTheDirectoryEveryTime(t *testing.T) {
	d := newDirPK(t)
	if code := d.signInNow(); code != 200 {
		t.Fatalf("a listed, allowed person: %d", code)
	}
	if states, _ := d.db.UserStates(); states[d.carol.ID].CheckedAt == nil {
		t.Error("the sign-in did not record that the directory confirmed the person")
	}
	for name, change := range map[string]func(on bool){
		"left the directory":    func(on bool) { d.dir.gone["carol"] = on },
		"no longer allowed in":  func(on bool) { d.dir.notAllowed["carol"] = on },
		"an unclear answer":     func(on bool) { d.dir.unsure["carol"] = on },
		"the directory is down": func(on bool) { d.dir.down = on },
	} {
		change(true)
		if code := d.signInNow(); code != 401 {
			t.Errorf("%s: %d, want 401", name, code)
		}
		change(false)
		if code := d.signInNow(); code != 200 {
			t.Errorf("%s, then back to normal: %d, want 200", name, code)
		}
	}
	d.a.SetDirectory(nil)
	if code := d.signInNow(); code != 401 {
		t.Errorf("with the directory switched off: %d, want 401", code)
	}
}

func TestDirectoryPasskeySignInSwitchesBackOnOnlyWhatTheDirectoryStillLists(t *testing.T) {
	d := newDirPK(t)
	if err := d.db.DisableUser(d.carol.ID); err != nil {
		t.Fatal(err)
	}
	d.dir.gone["carol"] = true
	if code := d.signInNow(); code != 401 {
		t.Errorf("switched off and gone from the directory: %d", code)
	}
	if st, _ := d.db.SessionState(d.carol.ID); !st.Disabled {
		t.Error("the account was switched on although the directory does not list the person")
	}
	d.dir.gone["carol"] = false
	if code := d.signInNow(); code != 200 {
		t.Errorf("back in the directory: %d", code)
	}
	if st, _ := d.db.SessionState(d.carol.ID); st.Disabled {
		t.Error("the account stayed off although the directory lists the person")
	}
}

func TestDirectoryPasskeySignInFollowsTheAdminFilter(t *testing.T) {
	d := newDirPK(t)
	d.dir.roles = true
	d.dir.ident["carol"].Admin = true
	if code := d.signInNow(); code != 200 {
		t.Fatalf("sign-in: %d", code)
	}
	if u, _ := d.db.GetUserByID(d.carol.ID); u.Role != users.RoleAdmin {
		t.Errorf("role after the directory said admin: %s", u.Role)
	}
	d.dir.ident["carol"].Admin = false
	if code := d.signInNow(); code != 200 {
		t.Fatalf("sign-in: %d", code)
	}
	if u, _ := d.db.GetUserByID(d.carol.ID); u.Role != users.RoleUser {
		t.Errorf("role after the directory said not admin: %s", u.Role)
	}
	// With no admin filter the role is left as an administrator set it.
	d.dir.roles = false
	d.db.UpdateUser(d.carol.ID, &users.User{Role: users.RoleAdmin})
	if code := d.signInNow(); code != 200 {
		t.Fatalf("sign-in: %d", code)
	}
	if u, _ := d.db.GetUserByID(d.carol.ID); u.Role != users.RoleAdmin {
		t.Errorf("a role set by hand was changed: %s", u.Role)
	}
}

func TestRemovingAPasskeyEndsItsSignIn(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	id := f.addPasskey(f.alice, key, "k").body["id"].(string)
	key.Counter = 1
	if r := f.signIn(key, nil); r.code != 200 {
		t.Fatalf("before: %d", r.code)
	}
	// Bob cannot touch it.
	if r := f.send("DELETE", "/profile/passkeys/"+id, nil, f.bob); r.code != 404 {
		t.Errorf("bob deleting: %d", r.code)
	}
	if r := f.json("PATCH", "/profile/passkeys/"+id, map[string]string{"name": "mine"}, f.bob); r.code != 404 {
		t.Errorf("bob renaming: %d", r.code)
	}
	if r := f.send("GET", "/profile/passkeys", nil, f.bob); len(r.body["passkeys"].([]interface{})) != 0 {
		t.Error("bob sees alice's passkeys")
	}
	if r := f.send("DELETE", "/profile/passkeys/"+id, nil, f.alice); r.code != 200 {
		t.Fatalf("alice deleting: %d", r.code)
	}
	key.Counter = 2
	if r := f.signIn(key, nil); r.code != 401 {
		t.Errorf("after removal: %d", r.code)
	}
	if r := f.send("DELETE", "/profile/passkeys/"+id, nil, f.alice); r.code != 404 {
		t.Errorf("deleting twice: %d", r.code)
	}
}

func TestPasskeyNames(t *testing.T) {
	f := newPKFixture(t, true)
	id := f.addPasskey(f.alice, f.key(f.alice), "").body["id"].(string)
	if l := f.send("GET", "/profile/passkeys", nil, f.alice); l.body["passkeys"].([]interface{})[0].(map[string]interface{})["name"] != "Passkey" {
		t.Errorf("default name: %v", l.body)
	}
	long := strings.Repeat("é", 100)
	for in, want := range map[string]string{"Phone": "Phone", "  spaced  ": "spaced", "a\r\nb\x00c": "abc", long: strings.Repeat("é", 40), "\n\t ": "Passkey", "<b>x</b>": "<b>x</b>"} {
		r := f.json("PATCH", "/profile/passkeys/"+id, map[string]string{"name": in}, f.alice)
		if r.code != 200 || r.body["name"] != want {
			t.Errorf("rename %q: %d %v, want %q", in, r.code, r.body, want)
		}
	}
}

func TestStartingSignInsIsLimitedPerAddress(t *testing.T) {
	f := newPKFixture(t, true)
	ok := 0
	var last int
	for i := 0; i < 40; i++ {
		last = f.send("POST", "/auth/passkeys/login/begin", nil, nil).code
		if last == 200 {
			ok++
		}
	}
	if ok != 30 || last != 429 {
		t.Errorf("%d starts allowed, last answer %d; want 30 then 429", ok, last)
	}
}

func TestFailedPasskeySignInsAreLimitedPerAddress(t *testing.T) {
	f := newPKFixture(t, true)
	key := f.key(f.alice)
	f.addPasskey(f.alice, key, "k")
	key.Counter = 1
	bad := f.key(f.alice) // a device that is not registered
	for i := 0; i < 10; i++ {
		f.signIn(bad, nil)
	}
	if r := f.signIn(key, nil); r.code != 429 {
		t.Errorf("after many failures even a good sign-in waits: %d", r.code)
	}
}

func TestOversizedAnswersAreRefused(t *testing.T) {
	f := newPKFixture(t, true)
	begin := f.send("POST", "/auth/passkeys/login/begin", nil, nil)
	big := bytes.Repeat([]byte("a"), maxPasskeyBody+10)
	if r := f.send("POST", "/auth/passkeys/login/finish?session="+begin.body["session"].(string), big, nil); r.code != 401 {
		t.Errorf("oversized: %d", r.code)
	}
}
