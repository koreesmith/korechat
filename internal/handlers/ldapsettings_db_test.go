package handlers

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/config"
	"github.com/koree/korechat/internal/secrets"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

const settingsKeyHex = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

// settingsFixture is an API with the settings routes, a fake directory maker
// that records what it was asked to build, and an admin and an ordinary person.
type settingsFixture struct {
	t      *testing.T
	a      *API
	router http.Handler
	made   []config.LDAP // every config a client was built from
	admin  *users.User
	user   *users.User
}

func newSettingsFixture(t *testing.T, env config.LDAP, key string) *settingsFixture {
	t.Helper()
	db := testdb.New(t)
	f := &settingsFixture{t: t}
	old := ldapMaker
	ldapMaker = func(c config.LDAP) (Directory, error) {
		f.made = append(f.made, c)
		return newFakeDir(), nil
	}
	t.Cleanup(func() { ldapMaker = old })

	f.a = &API{store: db, jwtSecret: histSecret, limiter: newAttemptLimiter(8, time.Minute), recheckKick: make(chan struct{}, 1)}
	box, err := secrets.New(key)
	if err != nil {
		t.Fatal(err)
	}
	if env.UserFilter == "" { // what Load() fills in
		env.UserFilter, env.UsernameAttr, env.DisplayAttr, env.StartTLS, env.RecheckEvery = "(uid={username})", "uid", "cn", true, time.Hour
	}
	if err := f.a.SetLDAPSettings(env, box); err != nil {
		t.Fatalf("applying the starting settings: %v", err)
	}
	f.admin, _ = db.CreateUser(&users.User{Username: "root", Role: users.RoleAdmin, PasswordHash: "x"})
	f.user, _ = db.CreateUser(&users.User{Username: "plain", Role: users.RoleUser, PasswordHash: "x"})

	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Group(func(r chi.Router) {
			r.Use(auth.RequireAdmin)
			r.Get("/s", f.a.AdminLDAPSettings)
			r.Put("/s", f.a.AdminLDAPSave)
			r.Delete("/s", f.a.AdminLDAPReset)
			r.Post("/s/test", f.a.AdminLDAPTestSettings)
			r.Post("/s/browse", f.a.AdminLDAPBrowse)
		})
	})
	f.router = r
	return f
}

func (f *settingsFixture) do(method, path string, body interface{}, as *users.User) (int, map[string]interface{}, string) {
	f.t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	rec := httptest.NewRecorder()
	issue := httptest.NewRecorder()
	if err := auth.IssueToken(issue, httptest.NewRequest("GET", "/", nil), histSecret, as.ID, as.Username, as.Username, string(as.Role)); err != nil {
		f.t.Fatal(err)
	}
	req.AddCookie(issue.Result().Cookies()[0])
	f.router.ServeHTTP(rec, req)
	var out map[string]interface{}
	json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out, rec.Body.String()
}

func TestOnlyAdminsMaySeeOrChangeTheSettings(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	for _, c := range []struct{ method, path string }{{"GET", "/s"}, {"PUT", "/s"}, {"DELETE", "/s"}, {"POST", "/s/test"}, {"POST", "/s/browse"}} {
		if code, _, _ := f.do(c.method, c.path, map[string]string{"url": "ldaps://x"}, f.user); code != 403 {
			t.Errorf("%s %s as an ordinary person = %d, want 403", c.method, c.path, code)
		}
	}
	if _, ok, _ := f.a.store.GetSetting(settingLDAP); ok {
		t.Error("something was saved by someone who is not an admin")
	}
}

func TestSavingSettingsTurnsDirectorySignInOnWithoutARestart(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(log.Writer())
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	if f.a.DirectoryEnabled() {
		t.Fatal("the directory is on with nothing configured")
	}
	_, view, _ := f.do("GET", "/s", nil, f.admin)
	if view["enabled"] != false || view["can_save_password"] != true {
		t.Fatalf("starting view: %v", view)
	}

	const secret = "lookup-secret-7391"
	code, view, raw := f.do("PUT", "/s", map[string]interface{}{
		"url": "ldaps://ldap.example.org:636", "bind_dn": "cn=reader,dc=example,dc=org", "bind_password": secret,
		"user_base": "ou=people,dc=example,dc=org", "admin_filter": "(cn=admins)", "recheck_seconds": 1800,
	}, f.admin)
	if code != 200 {
		t.Fatalf("save = %d %s", code, raw)
	}
	if strings.Contains(raw, secret) {
		t.Error("the response contains the lookup password")
	}
	if view["enabled"] != true || view["bind_password_set"] != true || view["bind_password_from"] != "saved" || view["saved_by"] != "root" {
		t.Errorf("view after save: %v", view)
	}
	if !f.a.DirectoryEnabled() {
		t.Fatal("directory sign-in did not switch on")
	}
	got := f.made[len(f.made)-1]
	if got.URL != "ldaps://ldap.example.org:636" || got.BindPassword != secret || got.AdminFilter != "(cn=admins)" || got.UserFilter != "(uid={username})" {
		t.Errorf("the client was built from %+v", got)
	}
	if f.a.recheckInterval() != 30*time.Minute {
		t.Errorf("re-check interval = %v, want 30m", f.a.recheckInterval())
	}

	// The password is sealed in the database; nothing there or in the log has it.
	for _, k := range []string{settingLDAP, settingLDAPPass} {
		row, ok, _ := f.a.store.GetSetting(k)
		if !ok || strings.Contains(row.Value, secret) {
			t.Errorf("%s: saved=%v, contains the plain password=%v", k, ok, strings.Contains(row.Value, secret))
		}
	}
	if strings.Contains(logs.String(), secret) {
		t.Error("the log contains the lookup password")
	}
	if !strings.Contains(logs.String(), "settings saved by root") {
		t.Errorf("the change was not logged: %q", logs.String())
	}

	// A restart (a fresh API on the same database) comes up the same.
	again := &API{store: f.a.store, recheckKick: make(chan struct{}, 1)}
	box, _ := secrets.New(settingsKeyHex)
	if err := again.SetLDAPSettings(config.LDAP{UserFilter: "(uid={username})", UsernameAttr: "uid", DisplayAttr: "cn", StartTLS: true, RecheckEvery: time.Hour}, box); err != nil {
		t.Fatal(err)
	}
	if !again.DirectoryEnabled() || f.made[len(f.made)-1].BindPassword != secret {
		t.Error("the saved settings were not used after a restart")
	}
}

func TestSavingRefusesSettingsThatCannotWorkAndKeepsTheOldOnes(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	good := map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=people,dc=example,dc=org"}
	if code, _, raw := f.do("PUT", "/s", good, f.admin); code != 200 {
		t.Fatalf("first save = %d %s", code, raw)
	}
	built := len(f.made)

	for name, body := range map[string]map[string]interface{}{
		"plain ldap without TLS":      {"url": "ldap://ldap.example.org", "user_base": "ou=p", "starttls": false},
		"a filter without the name":   {"url": "ldaps://ldap.example.org", "user_base": "ou=p", "user_filter": "(uid=x)"},
		"no search base":              {"url": "ldaps://ldap.example.org"},
		"a password without a name":   {"url": "ldaps://ldap.example.org", "user_base": "ou=p", "bind_password": "pw"},
		"unbalanced filter brackets":  {"url": "ldaps://ldap.example.org", "user_base": "ou=p", "allow_filter": "(cn=a"},
		"an address that is not ldap": {"url": "http://ldap.example.org", "user_base": "ou=p"},
		"a too frequent re-check":     {"url": "ldaps://ldap.example.org", "user_base": "ou=p", "recheck_seconds": 5},
	} {
		if code, _, raw := f.do("PUT", "/s", body, f.admin); code != 400 {
			t.Errorf("%s: got %d %s, want 400", name, code, raw)
		}
	}
	if len(f.made) != built {
		t.Error("a client was built from settings that were refused")
	}
	row, _, _ := f.a.store.GetSetting(settingLDAP)
	if !strings.Contains(row.Value, "ldap.example.org") || !f.a.DirectoryEnabled() {
		t.Error("a refused save changed the saved settings or switched the directory off")
	}
}

func TestPasswordsCannotBeSavedWithoutAKey(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, "") // no SETTINGS_KEY
	body := map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=p", "bind_dn": "cn=r", "bind_password": "pw"}
	code, _, raw := f.do("PUT", "/s", body, f.admin)
	if code != 409 || !strings.Contains(raw, "SETTINGS_KEY") {
		t.Fatalf("save = %d %s, want 409 naming SETTINGS_KEY", code, raw)
	}
	if _, ok, _ := f.a.store.GetSetting(settingLDAP); ok {
		t.Error("settings were saved although the password could not be")
	}
	delete(body, "bind_password") // the rest is fine without it
	if code, _, raw := f.do("PUT", "/s", body, f.admin); code != 200 {
		t.Errorf("save without a password = %d %s", code, raw)
	}
}

func TestPasswordIsKeptReplacedOrCleared(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	base := func() map[string]interface{} {
		return map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=p", "bind_dn": "cn=r"}
	}
	body := base()
	body["bind_password"] = "first"
	f.do("PUT", "/s", body, f.admin)
	pwNow := func() string { return f.made[len(f.made)-1].BindPassword }
	if pwNow() != "first" {
		t.Fatalf("password = %q", pwNow())
	}
	body = base()
	body["user_filter"] = "(mail={username})" // another change, password left blank
	f.do("PUT", "/s", body, f.admin)
	if pwNow() != "first" {
		t.Errorf("a blank password replaced the saved one with %q", pwNow())
	}
	body = base()
	body["bind_password"] = "second"
	f.do("PUT", "/s", body, f.admin)
	if pwNow() != "second" {
		t.Errorf("password after replacing = %q", pwNow())
	}
	body = base()
	body["clear_bind_password"] = true
	code, view, _ := f.do("PUT", "/s", body, f.admin)
	if code != 200 || pwNow() != "" || view["bind_password_set"] != false {
		t.Errorf("after clearing: %d password=%q view=%v", code, pwNow(), view["bind_password_set"])
	}
	if _, ok, _ := f.a.store.GetSetting(settingLDAPPass); ok {
		t.Error("the cleared password is still stored")
	}
}

func TestEnvironmentWinsAndIsShownAsLocked(t *testing.T) {
	env := config.LDAP{URL: "ldaps://env.example.org", BindDN: "cn=env", BindPassword: "env-pw", UserBase: "ou=env", Locked: map[string]bool{"url": true, "bind_dn": true, "bind_password": true, "user_base": true}}
	f := newSettingsFixture(t, env, settingsKeyHex)
	_, view, _ := f.do("GET", "/s", nil, f.admin)
	if view["bind_password_from"] != "environment" || view["url"] != "ldaps://env.example.org" {
		t.Errorf("view: %v", view)
	}
	locked, _ := view["locked"].(map[string]interface{})
	if locked["url"] != true || locked["bind_password"] != true || locked["user_filter"] == true {
		t.Errorf("locked = %v", locked)
	}

	code, view, raw := f.do("PUT", "/s", map[string]interface{}{
		"url": "ldaps://attacker.example.net", "user_base": "ou=other", "bind_password": "other-pw", "user_filter": "(mail={username})",
	}, f.admin)
	if code != 200 {
		t.Fatalf("save = %d %s", code, raw)
	}
	got := f.made[len(f.made)-1]
	if got.URL != "ldaps://env.example.org" || got.UserBase != "ou=env" || got.BindPassword != "env-pw" {
		t.Errorf("a locked setting was overridden: %+v", got)
	}
	if got.UserFilter != "(mail={username})" {
		t.Errorf("an open setting was not saved: %+v", got)
	}
	if _, ok, _ := f.a.store.GetSetting(settingLDAPPass); ok {
		t.Error("a password was saved although the environment sets it")
	}
}

func TestTestingSettingsTriesThemWithoutSavingAnything(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	body := map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=p", "bind_dn": "cn=r", "bind_password": "try-pw", "username": "carol"}
	code, res, raw := f.do("POST", "/s/test", body, f.admin)
	if code != 200 || res["bound"] != true || res["found"] != true {
		t.Fatalf("test = %d %s", code, raw)
	}
	if got := f.made[len(f.made)-1]; got.BindPassword != "try-pw" || got.URL != "ldaps://ldap.example.org" {
		t.Errorf("the test did not use the proposed settings: %+v", got)
	}
	if f.a.DirectoryEnabled() {
		t.Error("testing switched the directory on")
	}
	for _, k := range []string{settingLDAP, settingLDAPPass} {
		if _, ok, _ := f.a.store.GetSetting(k); ok {
			t.Errorf("testing saved %s", k)
		}
	}
	if code, _, _ := f.do("POST", "/s/test", map[string]interface{}{"url": "ldap://x", "user_base": "ou=p", "starttls": false}, f.admin); code != 400 {
		t.Errorf("testing settings that cannot work = %d, want 400", code)
	}
	if code, _, _ := f.do("POST", "/s/test", map[string]interface{}{}, f.admin); code != 400 {
		t.Errorf("testing with no address = %d, want 400", code)
	}
}

func TestRemovingSavedSettingsFallsBackToTheEnvironment(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	f.do("PUT", "/s", map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=p", "bind_dn": "cn=r", "bind_password": "pw"}, f.admin)
	if !f.a.DirectoryEnabled() {
		t.Fatal("setup: directory should be on")
	}
	code, view, _ := f.do("DELETE", "/s", nil, f.admin)
	if code != 200 || f.a.DirectoryEnabled() || view["enabled"] != false || view["has_saved_settings"] == true {
		t.Errorf("after removing: %d enabled=%v view=%v", code, f.a.DirectoryEnabled(), view)
	}
	for _, k := range []string{settingLDAP, settingLDAPPass} {
		if _, ok, _ := f.a.store.GetSetting(k); ok {
			t.Errorf("%s was not removed", k)
		}
	}
	if f.a.recheckInterval() != 0 {
		t.Errorf("re-checks still scheduled: %v", f.a.recheckInterval())
	}
}

func TestAPasswordThatCannotBeOpenedDoesNotBreakStart(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	f.do("PUT", "/s", map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=p", "bind_dn": "cn=r", "bind_password": "pw"}, f.admin)

	// A different key on the next start (a mistake, or a rotated key).
	other, _ := secrets.New(strings.Repeat("ab", 32))
	again := &API{store: f.a.store, recheckKick: make(chan struct{}, 1)}
	if err := again.SetLDAPSettings(config.LDAP{UserFilter: "(uid={username})", UsernameAttr: "uid", DisplayAttr: "cn", StartTLS: true}, other); err != nil {
		t.Fatalf("start failed: %v", err)
	}
	if got := f.made[len(f.made)-1]; got.BindPassword != "" || got.URL != "ldaps://ldap.example.org" {
		t.Errorf("settings with an unreadable password: %+v", got)
	}
	// And with no key at all.
	none := &API{store: f.a.store, recheckKick: make(chan struct{}, 1)}
	nobox, _ := secrets.New("")
	if err := none.SetLDAPSettings(config.LDAP{UserFilter: "(uid={username})", UsernameAttr: "uid", DisplayAttr: "cn", StartTLS: true}, nobox); err != nil {
		t.Fatalf("start without a key failed: %v", err)
	}
}

func TestBrowsingListsGroupsAndFieldsWithoutSavingAnything(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	body := map[string]interface{}{"url": "ldaps://ldap.example.org", "user_base": "ou=people,dc=x", "bind_dn": "cn=r", "bind_password": "try-pw"}
	code, res, raw := f.do("POST", "/s/browse", body, f.admin)
	if code != 200 {
		t.Fatalf("browse = %d %s", code, raw)
	}
	groups, _ := res["groups"].([]interface{})
	fields, _ := res["fields"].([]interface{})
	if len(groups) != 2 || len(fields) != 3 || groups[0].(map[string]interface{})["name"] != "irc" {
		t.Errorf("browse gave %s", raw)
	}
	if got := f.made[len(f.made)-1]; got.BindPassword != "try-pw" {
		t.Errorf("browsing did not use the proposed settings: %+v", got)
	}
	if f.a.DirectoryEnabled() {
		t.Error("browsing switched the directory on")
	}
	for _, k := range []string{settingLDAP, settingLDAPPass} {
		if _, ok, _ := f.a.store.GetSetting(k); ok {
			t.Errorf("browsing saved %s", k)
		}
	}
	if code, _, _ := f.do("POST", "/s/browse", map[string]interface{}{}, f.admin); code != 400 {
		t.Errorf("browsing with no address = %d, want 400", code)
	}
	if code, _, _ := f.do("POST", "/s/browse", map[string]interface{}{"url": "ldap://x", "user_base": "ou=p", "starttls": false}, f.admin); code != 400 {
		t.Errorf("browsing settings that cannot work = %d, want 400", code)
	}
}
