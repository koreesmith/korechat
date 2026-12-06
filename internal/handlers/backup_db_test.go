package handlers

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/secrets"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

type backupFixture struct {
	t         *testing.T
	a         *API
	db        *store.DB
	router    http.Handler
	admin     *users.User
	alice     *users.User
	bob       *users.User
	connected []string
}

func newBackupFixture(t *testing.T) *backupFixture {
	t.Helper()
	db := testdb.New(t)
	f := &backupFixture{t: t, db: db}
	box, _ := secrets.New(settingsKeyHex)
	f.a = &API{store: db, jwtSecret: histSecret, box: box, limiter: newAttemptLimiter(8, time.Minute), recheckKick: make(chan struct{}, 1)}
	old := connectNew
	connectNew = func(_ *API, n *networks.Network) { f.connected = append(f.connected, n.ID) }
	t.Cleanup(func() { connectNew = old })

	mk := func(name string, role users.Role) *users.User {
		u, err := db.CreateUser(&users.User{Username: name, Role: role, PasswordHash: "x"})
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	f.admin, f.alice, f.bob = mk("root", users.RoleAdmin), mk("alice", users.RoleUser), mk("bob", users.RoleUser)
	for _, u := range []*users.User{f.alice, f.bob} {
		n, err := db.CreateNetwork(u.ID, &networks.Network{Name: "Libera", Host: "irc.libera.chat", Port: 6697, TLS: true, Nick: u.Username, Password: "pw-" + u.Username})
		if err != nil {
			t.Fatal(err)
		}
		db.RawDB().Exec(`INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid) VALUES ($1,$2,'Libera','#a','x','PRIVMSG',$3,NOW(),$4)`,
			u.ID, n.ID, "secret of "+u.Username, "m-"+u.Username)
	}

	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Post("/b/export", f.a.ExportMyBackup)
		r.Post("/b/restore", f.a.RestoreMyBackup)
		r.Group(func(r chi.Router) {
			r.Use(auth.RequireAdmin)
			r.Post("/ab/export", f.a.AdminExportBackup)
			r.Post("/ab/restore", f.a.AdminRestoreBackup)
		})
	})
	f.router = r
	return f
}

func (f *backupFixture) send(req *http.Request, as *users.User) *httptest.ResponseRecorder {
	f.t.Helper()
	issue := httptest.NewRecorder()
	if err := auth.IssueToken(issue, httptest.NewRequest("GET", "/", nil), histSecret, as.ID, as.Username, as.Username, string(as.Role)); err != nil {
		f.t.Fatal(err)
	}
	req.AddCookie(issue.Result().Cookies()[0])
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	return rec
}

func (f *backupFixture) export(path string, body map[string]interface{}, as *users.User) *httptest.ResponseRecorder {
	b, _ := json.Marshal(body)
	return f.send(httptest.NewRequest("POST", path, bytes.NewReader(b)), as)
}

func (f *backupFixture) upload(path string, fields map[string]string, file []byte, as *users.User) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for k, v := range fields {
		w.WriteField(k, v)
	}
	if file != nil {
		fw, _ := w.CreateFormFile("file", "backup.gz")
		fw.Write(file)
	}
	w.Close()
	req := httptest.NewRequest("POST", path, &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	return f.send(req, as)
}

func TestBackupRoutesArePermissioned(t *testing.T) {
	f := newBackupFixture(t)
	for _, p := range []string{"/ab/export", "/ab/restore"} {
		if rec := f.export(p, map[string]interface{}{"passphrase": "long enough passphrase"}, f.alice); rec.Code != 403 {
			t.Errorf("%s as an ordinary person = %d, want 403", p, rec.Code)
		}
	}
	// No cookie at all.
	req := httptest.NewRequest("POST", "/b/export", strings.NewReader("{}"))
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	if rec.Code != 401 {
		t.Errorf("signed out = %d, want 401", rec.Code)
	}
}

func TestMyBackupHoldsOnlyMyData(t *testing.T) {
	f := newBackupFixture(t)
	if rec := f.export("/b/export", map[string]interface{}{"history": true, "passphrase": "short"}, f.alice); rec.Code != 400 {
		t.Errorf("a short passphrase = %d, want 400", rec.Code)
	}
	rec := f.export("/b/export", map[string]interface{}{"history": true}, f.alice)
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Disposition"), "korechat-alice-") || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("export: %d %v", rec.Code, rec.Header())
	}
	text := gunzipForTest(t, rec.Body.Bytes())
	if !strings.Contains(text, "secret of alice") || strings.Contains(text, "bob") || strings.Contains(text, "pw-alice") {
		t.Error("the file holds the wrong things")
	}
}

func TestRestoreMyBackupThroughTheUpload(t *testing.T) {
	f := newBackupFixture(t)
	file := f.export("/b/export", map[string]interface{}{"history": true, "passphrase": "a long passphrase"}, f.alice).Body.Bytes()

	// Preview: nothing changes and nothing connects.
	rec := f.upload("/b/restore", map[string]string{"passphrase": "a long passphrase", "history": "true", "dry_run": "true", "apply_settings": "true"}, file, f.bob)
	if rec.Code != 200 {
		t.Fatalf("preview: %d %s", rec.Code, rec.Body)
	}
	var rep map[string]interface{}
	json.Unmarshal(rec.Body.Bytes(), &rep)
	if rep["dry_run"] != true || rep["networks_matched"].(float64) != 1 {
		t.Errorf("preview report: %v", rep)
	}
	if len(f.connected) != 0 {
		t.Error("a preview started connections")
	}
	var n int
	f.db.RawDB().QueryRow(`SELECT COUNT(*) FROM message_logs WHERE user_id=$1`, f.bob.ID).Scan(&n)
	if n != 1 {
		t.Errorf("a preview changed bob's history: %d rows", n)
	}

	// Wrong passphrase.
	if rec := f.upload("/b/restore", map[string]string{"passphrase": "not the one!!"}, file, f.bob); rec.Code != 400 || !strings.Contains(rec.Body.String(), "passphrase") {
		t.Errorf("wrong passphrase: %d %s", rec.Code, rec.Body)
	}
	// Not a backup.
	if rec := f.upload("/b/restore", nil, []byte("hello"), f.bob); rec.Code != 400 {
		t.Errorf("garbage: %d", rec.Code)
	}
	// No file.
	if rec := f.upload("/b/restore", map[string]string{"passphrase": "x"}, nil, f.bob); rec.Code != 400 {
		t.Errorf("no file: %d", rec.Code)
	}
	// An instance backup is the wrong kind here.
	inst := f.export("/ab/export", map[string]interface{}{"passphrase": "a long passphrase"}, f.admin).Body.Bytes()
	if rec := f.upload("/b/restore", map[string]string{"passphrase": "a long passphrase"}, inst, f.bob); rec.Code != 400 || !strings.Contains(rec.Body.String(), "different purpose") {
		t.Errorf("instance file as own backup: %d %s", rec.Code, rec.Body)
	}

	// For real, into bob: alice's history arrives under bob, bob's own stays.
	rec = f.upload("/b/restore", map[string]string{"passphrase": "a long passphrase", "history": "true", "apply_settings": "true"}, file, f.bob)
	if rec.Code != 200 {
		t.Fatalf("restore: %d %s", rec.Code, rec.Body)
	}
	f.db.RawDB().QueryRow(`SELECT COUNT(*) FROM message_logs WHERE user_id=$1`, f.bob.ID).Scan(&n)
	if n != 2 {
		t.Errorf("bob has %d messages, want 2", n)
	}
	f.db.RawDB().QueryRow(`SELECT COUNT(*) FROM message_logs WHERE user_id=$1`, f.alice.ID).Scan(&n)
	if n != 1 {
		t.Errorf("alice has %d messages after bob restored her file", n)
	}
}

func TestRestoreConnectsNewNetworksButNotForSwitchedOffAccounts(t *testing.T) {
	f := newBackupFixture(t)
	file := f.export("/b/export", map[string]interface{}{}, f.alice).Body.Bytes()
	// A person with no networks: the network in the file is new for them.
	carol, _ := f.db.CreateUser(&users.User{Username: "carol", PasswordHash: "x"})
	if rec := f.upload("/b/restore", map[string]string{}, file, carol); rec.Code != 200 {
		t.Fatalf("restore: %d %s", rec.Code, rec.Body)
	}
	if len(f.connected) != 1 {
		t.Fatalf("%d connections started, want 1", len(f.connected))
	}
	if n, err := f.db.GetNetwork(carol.ID, f.connected[0]); err != nil || n.Name != "Libera" {
		t.Errorf("the connected network is not carol's: %v", err)
	}
	// Again: nothing new, nothing connects.
	f.connected = nil
	f.upload("/b/restore", map[string]string{}, file, carol)
	if len(f.connected) != 0 {
		t.Error("a repeat restore connected something")
	}
	// A switched off account is restored but not connected.
	dana, _ := f.db.CreateUser(&users.User{Username: "dana", PasswordHash: "x"})
	f.db.DisableUser(dana.ID)
	f.upload("/b/restore", map[string]string{}, file, dana)
	if len(f.connected) != 0 {
		t.Error("a switched off account was connected")
	}
}

func TestAdminBackupRoundTripAndTheLookupPassword(t *testing.T) {
	f := newBackupFixture(t)
	// A saved directory configuration with a sealed lookup password.
	f.db.PutSetting(settingLDAP, `{"url":"ldaps://ldap.example.org","user_base":"ou=people,dc=example,dc=org"}`, "root")
	sealed, _ := f.a.box.Seal("lookup-secret", sealContext)
	f.db.PutSetting(settingLDAPPass, sealed, "root")

	if rec := f.export("/ab/export", map[string]interface{}{}, f.admin); rec.Code != 400 {
		t.Errorf("an instance backup with no passphrase = %d, want 400", rec.Code)
	}
	rec := f.export("/ab/export", map[string]interface{}{"history": true, "passphrase": "instance pass phrase"}, f.admin)
	if rec.Code != 200 {
		t.Fatalf("export: %d %s", rec.Code, rec.Body)
	}
	text := gunzipForTest(t, rec.Body.Bytes())
	for _, s := range []string{"lookup-secret", "pw-alice", "pw-bob"} {
		if strings.Contains(text, s) {
			t.Errorf("the file holds %q in the clear", s)
		}
	}
	file := rec.Body.Bytes()

	// A fresh instance with a different key restores everything, resealing the password.
	g := newBackupFixture2(t)
	rec = g.upload("/ab/restore", map[string]string{"passphrase": "instance pass phrase", "history": "true", "apply_settings": "true"}, file, g.admin)
	if rec.Code != 200 {
		t.Fatalf("restore: %d %s", rec.Code, rec.Body)
	}
	var rep map[string]interface{}
	json.Unmarshal(rec.Body.Bytes(), &rep)
	// root, alice and bob already exist in g under the same names: they are skipped by default.
	if rep["accounts_skipped"].(float64) != 3 || rep["accounts_created"].(float64) != 0 {
		t.Errorf("report: %v", rep)
	}
	if rep["directory_settings_applied"] != true {
		t.Errorf("directory settings not applied: %v", rep)
	}
	row, ok, _ := g.db.GetSetting(settingLDAPPass)
	if !ok {
		t.Fatal("the lookup password was not restored")
	}
	if plain, err := g.a.box.Open(row.Value, sealContext); err != nil || plain != "lookup-secret" {
		t.Errorf("the lookup password reads back as %q, %v", plain, err)
	}
	if bad := g.upload("/ab/restore", map[string]string{"existing_users": "overwrite"}, file, g.admin); bad.Code != 400 {
		t.Errorf("an unknown existing_users value = %d, want 400", bad.Code)
	}
}

func newBackupFixture2(t *testing.T) *backupFixture { return newBackupFixture(t) }

func TestOneBackupAtATime(t *testing.T) {
	f := newBackupFixture(t)
	f.a.backupMu.Lock()
	defer f.a.backupMu.Unlock()
	if rec := f.export("/b/export", map[string]interface{}{}, f.alice); rec.Code != 409 {
		t.Errorf("export while another runs = %d, want 409", rec.Code)
	}
	if rec := f.upload("/b/restore", map[string]string{}, []byte("x"), f.alice); rec.Code != 409 {
		t.Errorf("restore while another runs = %d, want 409", rec.Code)
	}
}

func gunzipForTest(t *testing.T, b []byte) string {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}
