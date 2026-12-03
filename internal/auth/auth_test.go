package auth

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"
)

func issue(t *testing.T, r *http.Request) *http.Cookie {
	t.Helper()
	w := httptest.NewRecorder()
	if err := IssueToken(w, r, "s3cret-s3cret-s3cret-s3cret-s3cret", "u1", "alice", "Alice", "user"); err != nil {
		t.Fatal(err)
	}
	cs := w.Result().Cookies()
	if len(cs) != 1 {
		t.Fatalf("got %d cookies", len(cs))
	}
	return cs[0]
}

func TestSecureFlag(t *testing.T) {
	t.Cleanup(func() { SetCookieSecure("auto") })

	plain := httptest.NewRequest("GET", "http://chat.example.com/", nil)
	proxied := httptest.NewRequest("GET", "http://chat.example.com/", nil)
	proxied.Header.Set("X-Forwarded-Proto", "https")
	chain := httptest.NewRequest("GET", "http://chat.example.com/", nil)
	chain.Header.Set("X-Forwarded-Proto", "https, http")
	direct := httptest.NewRequest("GET", "https://chat.example.com/", nil)
	direct.TLS = &tls.ConnectionState{}

	cases := []struct {
		mode string
		r    *http.Request
		want bool
	}{
		{"auto", plain, false},
		{"auto", proxied, true},
		{"auto", chain, true},
		{"auto", direct, true},
		{"true", plain, true},
		{"false", direct, false},
		{"false", proxied, false},
	}
	for i, tc := range cases {
		SetCookieSecure(tc.mode)
		c := issue(t, tc.r)
		if c.Secure != tc.want {
			t.Errorf("case %d (%s): Secure = %v, want %v", i, tc.mode, c.Secure, tc.want)
		}
		if !c.HttpOnly || c.SameSite != http.SameSiteLaxMode {
			t.Errorf("case %d: HttpOnly/SameSite regressed", i)
		}
	}
}

func TestClearTokenMatchesSecureFlag(t *testing.T) {
	SetCookieSecure("auto")
	r := httptest.NewRequest("POST", "http://x/", nil)
	r.Header.Set("X-Forwarded-Proto", "https")
	w := httptest.NewRecorder()
	ClearToken(w, r)
	c := w.Result().Cookies()[0]
	if !c.Secure || c.MaxAge >= 0 {
		t.Errorf("cleared cookie: Secure=%v MaxAge=%d", c.Secure, c.MaxAge)
	}
}
