package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/testdb"
)

type republished struct {
	user  string
	force bool
}

func TestPublishedAvatarAddress(t *testing.T) {
	db := testdb.New(t)
	dir := t.TempDir()
	a := &API{store: db, avatarDir: dir}
	u := testdb.User(t, db, "alice")

	if got := a.PublishedAvatarURL(u.ID); got != "" {
		t.Errorf("no public address set: %q", got)
	}
	a.SetPublicURL("https://chat.example.org/")
	if got := a.PublishedAvatarURL(u.ID); got != "" {
		t.Errorf("no avatar: %q", got)
	}

	if _, err := db.SetAvatarURL(u.ID, "/avatars/"+u.ID+".png"); err != nil {
		t.Fatal(err)
	}
	if got := a.PublishedAvatarURL(u.ID); got != "" {
		t.Errorf("the picture file is missing, but %q was offered", got)
	}
	file := filepath.Join(dir, u.ID+".png")
	if err := os.WriteFile(file, []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := a.PublishedAvatarURL(u.ID)
	if !strings.HasPrefix(got, "https://chat.example.org/avatars/"+u.ID+".png?v=") || strings.Contains(got, "org//") {
		t.Errorf("address = %q", got)
	}
	// A new picture at the same address gets a new version.
	os.Chtimes(file, mustTime(1700000000), mustTime(1700000000))
	v1 := a.PublishedAvatarURL(u.ID)
	os.Chtimes(file, mustTime(1700000100), mustTime(1700000100))
	if v2 := a.PublishedAvatarURL(u.ID); v1 == v2 || !strings.HasSuffix(v2, "?v=1700000100") {
		t.Errorf("the version did not follow the file: %q then %q", v1, v2)
	}

	// Anything that is not one of our own avatar files is never published.
	db.SetAvatarURL(u.ID, "https://elsewhere.example/x.png")
	if got := a.PublishedAvatarURL(u.ID); got != "" {
		t.Errorf("someone else's address was published: %q", got)
	}
	db.SetAvatarURL(u.ID, "/avatars/"+u.ID+".png")

	if err := db.SetAvatarShared(u.ID, false); err != nil {
		t.Fatal(err)
	}
	if got := a.PublishedAvatarURL(u.ID); got != "" {
		t.Errorf("sharing is off but %q was offered", got)
	}
	if got := a.PublishedAvatarURL("no-such-user"); got != "" {
		t.Errorf("unknown person: %q", got)
	}
}

func TestAvatarSharingSettingAndRefreshes(t *testing.T) {
	db := testdb.New(t)
	dir := t.TempDir()
	a := &API{store: db, avatarDir: dir}
	var seen []republished
	a.SetAvatarRepublisher(func(u string, f bool) { seen = append(seen, republished{u, f}) })
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")

	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(histSecret, nil))
		r.Get("/sharing", a.GetAvatarSharing)
		r.Put("/sharing", a.PutAvatarSharing)
		r.Post("/avatar", a.UploadAvatar)
	})
	ac := cookieFor(t, alice.ID, "alice")
	do := func(method, path string, body interface{}) (int, map[string]interface{}) {
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(b))
		req.AddCookie(ac)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	// Without a public address the feature is reported as unavailable and nothing refreshes.
	if code, v := do("GET", "/sharing", nil); code != 200 || v["available"] != false || v["share"] != true {
		t.Errorf("without PUBLIC_URL: %d %v", code, v)
	}
	do("PUT", "/sharing", map[string]bool{"share": false})
	if len(seen) != 0 {
		t.Errorf("refreshed without a public address: %v", seen)
	}
	do("PUT", "/sharing", map[string]bool{"share": true})

	a.SetPublicURL("https://chat.example.org")
	if code, v := do("GET", "/sharing", nil); code != 200 || v["available"] != true || v["share"] != true {
		t.Errorf("with PUBLIC_URL: %d %v", code, v)
	}
	if code, v := do("PUT", "/sharing", map[string]bool{"share": false}); code != 200 || v["share"] != false {
		t.Errorf("switch off: %d %v", code, v)
	}
	if on, _ := db.AvatarShared(alice.ID); on {
		t.Error("not saved")
	}
	if on, _ := db.AvatarShared(bob.ID); !on {
		t.Error("someone else's setting changed")
	}
	if len(seen) != 1 || seen[0] != (republished{alice.ID, true}) {
		t.Errorf("switching off must clear the avatar we set: %v", seen)
	}
	do("PUT", "/sharing", map[string]bool{"share": true})
	if len(seen) != 2 || seen[1] != (republished{alice.ID, false}) {
		t.Errorf("switching on must publish without clearing: %v", seen)
	}
	if code, _ := do("PUT", "/sharing", map[string]string{"share": "yes"}); code != 400 {
		t.Errorf("bad value = %d, want 400", code)
	}
	if code, _ := do("PUT", "/sharing", map[string]interface{}{}); code != 400 {
		t.Errorf("empty = %d, want 400", code)
	}

	// Uploading a picture refreshes the published one.
	seen = nil
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", `form-data; name="avatar"; filename="me.png"`)
	h.Set("Content-Type", "image/png")
	part, _ := mw.CreatePart(h)
	part.Write([]byte("\x89PNG not really"))
	mw.Close()
	req := httptest.NewRequest("POST", "/avatar", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(ac)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("upload = %d %s", w.Code, w.Body.String())
	}
	if len(seen) != 1 || seen[0] != (republished{alice.ID, false}) {
		t.Errorf("an upload must refresh the published avatar: %v", seen)
	}
	if got := a.PublishedAvatarURL(alice.ID); !strings.HasPrefix(got, fmt.Sprintf("https://chat.example.org/avatars/%s.png?v=", alice.ID)) {
		t.Errorf("after upload: %q", got)
	}

	// Signed out people get nothing.
	for _, m := range []string{"GET", "PUT"} {
		req := httptest.NewRequest(m, "/sharing", strings.NewReader(`{"share":false}`))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Errorf("%s without signing in = %d", m, w.Code)
		}
	}
}

func mustTime(unix int64) time.Time { return time.Unix(unix, 0) }
