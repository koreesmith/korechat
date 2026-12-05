package ws

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/koree/korechat/internal/auth"
)

func TestGateChecksWhoOwnsTheNetwork(t *testing.T) {
	const secret = "test-secret"
	owners := map[string]string{"net-1": "alice", "net-2": "bob"}
	owns := func(user, net string) bool { return owners[net] == user }
	reached := 0
	h := Gate(secret, owns, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached++ }))

	cookieFor := func(user string) *http.Cookie {
		rec := httptest.NewRecorder()
		if err := auth.IssueToken(rec, httptest.NewRequest("GET", "/", nil), secret, user, user, user, "user"); err != nil {
			t.Fatal(err)
		}
		return rec.Result().Cookies()[0]
	}
	try := func(cookie *http.Cookie, url string) int {
		req := httptest.NewRequest("GET", url, nil)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}

	alice, bob := cookieFor("alice"), cookieFor("bob")
	cases := []struct {
		name   string
		cookie *http.Cookie
		url    string
		want   int
	}{
		{"owner attaches to their network", alice, "/ws?network=net-1", 200},
		{"another person cannot attach to it", bob, "/ws?network=net-1", 404},
		{"the other way round too", alice, "/ws?network=net-2", 404},
		{"an id that does not exist looks the same", alice, "/ws?network=net-99", 404},
		{"signed out is refused", nil, "/ws?network=net-1", 401},
		{"a forged cookie is refused", &http.Cookie{Name: alice.Name, Value: "nonsense"}, "/ws?network=net-1", 401},
		{"no network named (the hub) needs only a sign-in", bob, "/ws", 200},
	}
	for _, c := range cases {
		before := reached
		if got := try(c.cookie, c.url); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
		if (c.want == 200) != (reached == before+1) {
			t.Errorf("%s: handler reached = %v", c.name, reached == before+1)
		}
	}
}
