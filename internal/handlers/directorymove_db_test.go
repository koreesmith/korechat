package handlers

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/ldapauth"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

type moveFixture struct {
	t       *testing.T
	db      *store.DB
	a       *API
	dir     *fakeDir
	router  http.Handler
	revoked []string
	mu      sync.Mutex
}

const localPW = "local-pass-1"

func newMoveFixture(t *testing.T) *moveFixture {
	t.Helper()
	db := testdb.New(t)
	f := &moveFixture{t: t, db: db, dir: newFakeDir()}
	f.a = &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, 10*time.Minute), recheckKick: make(chan struct{}, 1)}
	f.a.SetDirectory(f.dir)
	f.a.SetSessionHooks(SessionHooks{Revoke: func(id string) { f.mu.Lock(); f.revoked = append(f.revoked, id); f.mu.Unlock() }})
	r := chi.NewRouter()
	r.Post("/login", f.a.Login)
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/offer", f.a.MoveOffer)
		r.Post("/offer", f.a.MoveMine)
		r.Group(func(r chi.Router) {
			r.Use(auth.RequireAdmin)
			r.Get("/move", f.a.AdminMovePreview)
			r.Post("/move", f.a.AdminMove)
		})
	})
	f.router = r
	return f
}

// local makes a local account with a password and, as people have, a network.
func (f *moveFixture) local(name string, role users.Role) *users.User {
	f.t.Helper()
	u := &users.User{Username: name, DisplayName: "Local " + name, Role: role}
	if err := u.SetPassword(localPW); err != nil {
		f.t.Fatal(err)
	}
	c, err := f.db.CreateUser(u)
	if err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.db.CreateNetwork(c.ID, &networks.Network{Name: "Libera " + name, Host: "irc.libera.chat", Port: 6697, TLS: true, Nick: name}); err != nil {
		f.t.Fatal(err)
	}
	return c
}

// known makes the directory know a person under the same name.
func (f *moveFixture) known(name, display string, admin bool) {
	f.dir.pw[name] = name + "-dirpass"
	f.dir.ident[name] = &ldapauth.Identity{Username: name, DisplayName: display, Admin: admin}
}

func (f *moveFixture) do(method, path string, body interface{}, as *users.User) (int, map[string]interface{}, *httptest.ResponseRecorder) {
	f.t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	req.RemoteAddr = "10.0.0.9:4000"
	if as != nil {
		issue := httptest.NewRecorder()
		if err := auth.IssueToken(issue, httptest.NewRequest("GET", "/", nil), histSecret, as.ID, as.Username, as.Username, string(as.Role)); err != nil {
			f.t.Fatal(err)
		}
		req.AddCookie(issue.Result().Cookies()[0])
	}
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	var out map[string]interface{}
	json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out, rec
}

func (f *moveFixture) mine(u *users.User, local, dir string) (int, map[string]interface{}, *httptest.ResponseRecorder) {
	return f.do("POST", "/offer", map[string]string{"local_password": local, "directory_password": dir}, u)
}

func (f *moveFixture) unchanged(u *users.User, why string) {
	f.t.Helper()
	got, err := f.db.GetUserByID(u.ID)
	if err != nil || got.FromDirectory() || !got.CheckPassword(localPW) || got.Role != u.Role {
		f.t.Errorf("%s: the account changed: %+v, %v", why, got, err)
	}
}

func TestMovingMyAccountKeepsEverythingAndNeedsBothPasswords(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(log.Writer())
	f := newMoveFixture(t)
	f.known("koree", "Koree Smith", false)
	koree := f.local("koree", users.RoleUser)
	if _, err := f.db.AddPasskey(&store.Passkey{UserID: koree.ID, CredentialID: []byte("c1"), PublicKey: []byte("k"), Name: "Phone"}); err != nil {
		t.Fatal(err)
	}

	t.Run("each proof is needed, and a refusal changes nothing", func(t *testing.T) {
		for name, c := range map[string]struct {
			local, dir string
			want       int
		}{
			"only the directory password (someone else with that name)": {"wrong", "koree-dirpass", 403},
			"only the local password":                                   {localPW, "wrong", 403},
			"no passwords":                                              {"", "", 400},
			"no directory password":                                     {localPW, "", 400},
		} {
			code, body, _ := f.mine(koree, c.local, c.dir)
			if code != c.want {
				t.Errorf("%s = %d %v, want %d", name, code, body, c.want)
			}
			f.unchanged(koree, name)
		}
		f.dir.down = true
		if code, _, _ := f.mine(koree, localPW, "koree-dirpass"); code != 503 {
			t.Errorf("with the directory down = %d, want 503", code)
		}
		f.dir.down = false
		f.unchanged(koree, "directory down")
		if len(f.revoked) != 0 {
			t.Error("sessions were ended by a refused move")
		}
	})

	t.Run("then it moves, ends sessions and keeps the account", func(t *testing.T) {
		code, body, rec := f.mine(koree, localPW, "koree-dirpass")
		if code != 200 || body["status"] != "moved" {
			t.Fatalf("move = %d %v", code, body)
		}
		got, _ := f.db.GetUserByID(koree.ID)
		if !got.FromDirectory() || got.PasswordHash != "" || got.CheckPassword(localPW) || got.DisplayName != "Koree Smith" || got.Role != users.RoleUser {
			t.Errorf("after the move: %+v", got)
		}
		if pks, _ := f.db.UserPasskeys(koree.ID); len(pks) != 0 {
			t.Errorf("%d passkeys left on a directory account", len(pks))
		}
		if nets, _ := f.db.ListNetworks(koree.ID); len(nets) != 1 || nets[0].Name != "Libera koree" {
			t.Errorf("networks after the move: %+v", nets)
		}
		cleared := false
		for _, c := range rec.Result().Cookies() {
			if c.MaxAge < 0 || c.Value == "" {
				cleared = true
			}
		}
		if !cleared {
			t.Error("the session cookie was not cleared")
		}
		if len(f.revoked) != 1 || f.revoked[0] != koree.ID {
			t.Errorf("browser connections ended for %v", f.revoked)
		}
		if st, _ := f.db.SessionState(koree.ID); st.ValidFrom.IsZero() {
			t.Error("old sessions were not ended")
		}
		if strings.Contains(logs.String(), localPW) || strings.Contains(logs.String(), "koree-dirpass") || !strings.Contains(logs.String(), `"koree" moved from a local account`) {
			t.Errorf("log: %s", logs.String())
		}
	})

	t.Run("afterwards only the directory password signs in, as the same account", func(t *testing.T) {
		post := func(pass string) (int, users.User) {
			b, _ := json.Marshal(map[string]string{"username": "koree", "password": pass})
			req := httptest.NewRequest("POST", "/login", bytes.NewReader(b))
			req.RemoteAddr = "10.0.0.8:1"
			rec := httptest.NewRecorder()
			f.router.ServeHTTP(rec, req)
			var u users.User
			json.Unmarshal(rec.Body.Bytes(), &u)
			return rec.Code, u
		}
		if code, _ := post(localPW); code != 401 {
			t.Errorf("the old local password signs in: %d", code)
		}
		code, u := post("koree-dirpass")
		if code != 200 || u.ID != koree.ID {
			t.Errorf("directory sign-in = %d, id %q want %q", code, u.ID, koree.ID)
		}
	})

	t.Run("it cannot be moved twice", func(t *testing.T) {
		if code, _, _ := f.mine(koree, localPW, "koree-dirpass"); code != 409 {
			t.Errorf("moving a directory account = %d, want 409", code)
		}
	})
}

func TestADirectoryNameThatIsNotTheSameIsRefused(t *testing.T) {
	f := newMoveFixture(t)
	f.dir.pw["zed"] = "zed-dirpass"
	f.dir.ident["zed"] = &ldapauth.Identity{Username: "zedd", DisplayName: "Someone Else"}
	zed := f.local("zed", users.RoleUser)
	if code, _, _ := f.mine(zed, localPW, "zed-dirpass"); code != 409 {
		t.Errorf("= %d, want 409", code)
	}
	f.unchanged(zed, "different directory name")
}

func TestMovingNeverTakesTheLastAdminAway(t *testing.T) {
	f := newMoveFixture(t)
	f.dir.roles = true
	f.known("boss", "Boss", false) // the directory says: not an admin
	boss := f.local("boss", users.RoleAdmin)
	code, body, _ := f.mine(boss, localPW, "boss-dirpass")
	if code != 409 || !strings.Contains(body["error"].(string), "only administrator") {
		t.Fatalf("= %d %v", code, body)
	}
	f.unchanged(boss, "last admin")

	// With another administrator the same move goes ahead, and the role follows the directory.
	f.local("other", users.RoleAdmin)
	if code, _, _ := f.mine(boss, localPW, "boss-dirpass"); code != 200 {
		t.Fatalf("with another admin = %d", code)
	}
	if got, _ := f.db.GetUserByID(boss.ID); got.Role != users.RoleUser {
		t.Errorf("role after the move: %s, want user", got.Role)
	}
}

func TestMoveOffer(t *testing.T) {
	f := newMoveFixture(t)
	f.dir.roles = true
	f.known("ann", "Ann", true)
	f.known("cy", "Cy", false)
	f.dir.notAllowed["cy"] = true
	ann := f.local("ann", users.RoleUser)
	ben := f.local("ben", users.RoleUser) // not in the directory
	cy := f.local("cy", users.RoleUser)
	if _, err := f.db.AddPasskey(&store.Passkey{UserID: ann.ID, CredentialID: []byte("a1"), PublicKey: []byte("k"), Name: "x"}); err != nil {
		t.Fatal(err)
	}
	offer := func(u *users.User) map[string]interface{} {
		code, body, _ := f.do("GET", "/offer", nil, u)
		if code != 200 {
			t.Fatalf("offer for %s = %d", u.Username, code)
		}
		return body
	}
	if o := offer(ann); o["available"] != true || o["role_after"] != "admin" || o["role_changes"] != true || o["passkeys"] != float64(1) {
		t.Errorf("ann: %v", o)
	}
	if o := offer(ben); o["available"] != false || o["reason"] != "not_found" {
		t.Errorf("ben: %v", o)
	}
	if o := offer(cy); o["available"] != false || o["reason"] != "not_allowed" {
		t.Errorf("cy: %v", o)
	}

	// The answer is kept for a minute, but "the directory is down" is not.
	f.dir.gone["ann"] = true
	if o := offer(ann); o["available"] != true {
		t.Errorf("the offer was not kept: %v", o)
	}
	f.dir.down = true
	if o := offer(ben); o["available"] != false {
		t.Errorf("ben with the directory down: %v", o)
	}
	f.dir.down = false
	f.local("dee", users.RoleUser)
	dee, _ := f.db.GetUserByUsername("dee")
	f.dir.down = true
	if o := offer(dee); o["reason"] != "unavailable" {
		t.Errorf("dee with the directory down: %v", o)
	}
	f.dir.down = false
	f.known("dee", "Dee", false)
	if o := offer(dee); o["available"] != true {
		t.Errorf("a down directory was remembered: %v", o)
	}

	// Nothing to offer when it is off or the account is already a directory one.
	f.a.SetDirectory(nil)
	if o := offer(ann); o["reason"] != "off" {
		t.Errorf("directory off: %v", o)
	}
	f.a.SetDirectory(f.dir)
	f.mine(dee, localPW, "dee-dirpass")
	d2, _ := f.db.GetUserByID(dee.ID)
	if o := offer(d2); o["reason"] != "already" {
		t.Errorf("already moved: %v", o)
	}
}

func TestAdminPreviewChangesNothingAndMoveNeedsConfirmation(t *testing.T) {
	f := newMoveFixture(t)
	f.known("ann", "Ann", false)
	f.known("cy", "Cy", false)
	f.dir.notAllowed["cy"] = true
	admin := f.local("root", users.RoleAdmin)
	ann := f.local("ann", users.RoleUser)
	f.local("ben", users.RoleUser)
	f.local("cy", users.RoleUser)
	member := f.local("plain", users.RoleUser)

	if code, _, _ := f.do("GET", "/move", nil, member); code != 403 {
		t.Errorf("preview as an ordinary person = %d", code)
	}
	if code, _, _ := f.do("POST", "/move", map[string]interface{}{"user_ids": []string{ann.ID}, "confirm": true}, member); code != 403 {
		t.Errorf("move as an ordinary person = %d", code)
	}

	code, body, _ := f.do("GET", "/move", nil, admin)
	if code != 200 {
		t.Fatalf("preview = %d", code)
	}
	status := map[string]string{}
	flags := map[string]map[string]interface{}{}
	for _, x := range body["accounts"].([]interface{}) {
		row := x.(map[string]interface{})
		status[row["username"].(string)] = row["status"].(string)
		flags[row["username"].(string)] = row
	}
	want := map[string]string{"ann": "found", "ben": "not_found", "cy": "not_allowed", "plain": "not_found", "root": "not_found"}
	for k, v := range want {
		if status[k] != v {
			t.Errorf("preview %s = %q, want %q", k, status[k], v)
		}
	}
	if flags["root"]["self"] != true || flags["root"]["last_local_admin"] != true {
		t.Errorf("root's flags: %v", flags["root"])
	}
	if all, _ := f.db.LocalUsers(); len(all) != 5 {
		t.Errorf("the preview moved someone: %d local accounts left", len(all))
	}

	if code, _, _ := f.do("POST", "/move", map[string]interface{}{"user_ids": []string{ann.ID}}, admin); code != 400 {
		t.Errorf("a move without confirmation = %d, want 400", code)
	}
	f.unchanged(ann, "no confirmation")
	if code, _, _ := f.do("POST", "/move", map[string]interface{}{"user_ids": []string{}, "confirm": true}, admin); code != 400 {
		t.Errorf("a move of nobody = %d, want 400", code)
	}
}

func TestAdminMovesTheChosenOnesAndSkipsTheRest(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(log.Writer())
	f := newMoveFixture(t)
	f.dir.roles = true
	f.known("ann", "Ann", false)
	f.known("cy", "Cy", false)
	f.known("root", "Root", true)
	f.known("sue", "Sue", false)
	f.dir.notAllowed["cy"] = true
	root := f.local("root", users.RoleAdmin)
	ann := f.local("ann", users.RoleUser)
	ben := f.local("ben", users.RoleUser)
	cy := f.local("cy", users.RoleUser)
	sue := f.local("sue", users.RoleUser)
	gone := f.local("gone", users.RoleUser)
	if _, err := f.db.AddPasskey(&store.Passkey{UserID: ann.ID, CredentialID: []byte("a1"), PublicKey: []byte("k"), Name: "x"}); err != nil {
		t.Fatal(err)
	}

	// The preview is old: sue has since left the directory. The move looks again.
	f.dir.gone["sue"] = true
	code, body, _ := f.do("POST", "/move", map[string]interface{}{
		"user_ids": []string{ann.ID, ben.ID, cy.ID, sue.ID, root.ID, "usr_nobody", ann.ID, gone.ID}, "confirm": true}, root)
	if code != 200 {
		t.Fatalf("move = %d %v", code, body)
	}
	moved := map[string]bool{}
	for _, m := range body["moved"].([]interface{}) {
		moved[m.(string)] = true
	}
	if len(moved) != 1 || !moved["ann"] {
		t.Errorf("moved %v, want only ann", body["moved"])
	}
	reasons := map[string]string{}
	for _, s := range body["skipped"].([]interface{}) {
		row := s.(map[string]interface{})
		reasons[row["username"].(string)] = row["reason"].(string)
	}
	for who, part := range map[string]string{
		"ben": "not found", "cy": "does not let", "sue": "not found", "root": "your own account",
		"usr_nobody": "no such account", "gone": "not found",
	} {
		if !strings.Contains(reasons[who], part) {
			t.Errorf("%s skipped because %q, want it to mention %q", who, reasons[who], part)
		}
	}

	if got, _ := f.db.GetUserByID(ann.ID); !got.FromDirectory() || got.PasswordHash != "" {
		t.Errorf("ann after the move: %+v", got)
	}
	if pks, _ := f.db.UserPasskeys(ann.ID); len(pks) != 0 {
		t.Error("ann kept a passkey")
	}
	if nets, _ := f.db.ListNetworks(ann.ID); len(nets) != 1 {
		t.Errorf("ann's networks: %v", nets)
	}
	for _, u := range []*users.User{ben, cy, sue, gone, root} {
		f.unchanged(u, u.Username+" was skipped")
	}
	if len(f.revoked) != 1 || f.revoked[0] != ann.ID {
		t.Errorf("sessions ended for %v", f.revoked)
	}
	if !strings.Contains(logs.String(), `"ann" moved from a local account to the directory by root`) {
		t.Errorf("log: %s", logs.String())
	}

	// A second admin who is also in the directory may be moved, but never the last local one.
	other := f.local("zoe", users.RoleAdmin)
	f.known("zoe", "Zoe", true)
	_, body, _ = f.do("POST", "/move", map[string]interface{}{"user_ids": []string{other.ID}, "confirm": true}, root)
	if len(body["moved"].([]interface{})) != 1 {
		t.Errorf("a second local admin was not moved: %v", body)
	}
	// root is now the last local admin; moving root is refused even by another admin.
	zoe, _ := f.db.GetUserByID(other.ID)
	_, body, _ = f.do("POST", "/move", map[string]interface{}{"user_ids": []string{root.ID}, "confirm": true}, zoe)
	skipped := body["skipped"].([]interface{})
	if len(body["moved"].([]interface{})) != 0 || len(skipped) != 1 || !strings.Contains(skipped[0].(map[string]interface{})["reason"].(string), "last local administrator") {
		t.Errorf("the last local admin was not protected: %v", body)
	}
	f.unchanged(root, "last local admin")
}

func TestMoveToDirectoryIsAtomicAndOnlyForLocalAccounts(t *testing.T) {
	db := testdb.New(t)
	u, _ := db.CreateUser(&users.User{Username: "x", PasswordHash: "h", Role: users.RoleUser})
	if _, err := db.MoveToDirectory(u.ID, "X Person", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := db.MoveToDirectory(u.ID, "", ""); err != store.ErrNotLocal {
		t.Errorf("moving twice: %v", err)
	}
	if _, err := db.MoveToDirectory("usr_missing", "", ""); err == nil {
		t.Error("a missing account was moved")
	}
	if n, _ := db.LocalAdminCount(); n != 0 {
		t.Errorf("local admins: %d", n)
	}
}
