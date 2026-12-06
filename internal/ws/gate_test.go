package ws

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/hub"
)

func TestGateChecksWhoOwnsTheNetwork(t *testing.T) {
	const secret = "test-secret"
	owners := map[string]string{"net-1": "alice", "net-2": "bob"}
	owns := func(user, net string) bool { return owners[net] == user }
	reached := 0
	h := Gate(secret, nil, owns, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached++ }))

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

// CloseUser must end a person's open sockets, and only theirs.
func TestCloseUserClosesOnlyThatPersonsSockets(t *testing.T) {
	const secret = "test-secret"
	srv := NewServer(hub.New(hub.HubConfig{ServerName: "t", ServerVer: "t", MOTD: "t"}), nil, "t", nil)
	ts := httptest.NewServer(Gate(secret, nil, func(string, string) bool { return true }, srv))
	defer ts.Close()

	dial := func(user string) *websocket.Conn {
		rec := httptest.NewRecorder()
		if err := auth.IssueToken(rec, httptest.NewRequest("GET", "/", nil), secret, user, user, user, "user"); err != nil {
			t.Fatal(err)
		}
		h := http.Header{}
		h.Add("Cookie", rec.Result().Cookies()[0].String())
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(ts.URL, "http")+"/ws", h)
		if err != nil {
			t.Fatalf("dial %s: %v", user, err)
		}
		return c
	}
	alice1, alice2, bob := dial("alice"), dial("alice"), dial("bob")
	defer bob.Close()

	deadline := time.Now().Add(2 * time.Second)
	for {
		srv.mu.Lock()
		n := len(srv.byUser["alice"])
		srv.mu.Unlock()
		if n == 2 || time.Now().After(deadline) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if n := srv.CloseUser("alice"); n != 2 {
		t.Fatalf("closed %d sockets, want 2", n)
	}
	for i, c := range []*websocket.Conn{alice1, alice2} {
		c.SetReadDeadline(time.Now().Add(2 * time.Second))
		for {
			if _, _, err := c.ReadMessage(); err != nil {
				if ne, ok := err.(net.Error); ok && ne.Timeout() {
					t.Errorf("alice socket %d is still open", i+1)
				}
				break
			}
		}
	}
	// Bob is untouched: a ping still goes through.
	if err := bob.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)); err != nil {
		t.Errorf("bob's socket was closed too: %v", err)
	}
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		srv.mu.Lock()
		n := len(srv.byUser["alice"])
		srv.mu.Unlock()
		if n == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Error("closed sockets were not forgotten")
}
