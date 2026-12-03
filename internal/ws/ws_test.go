package ws

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestSendWithBackpressure_DeliversEverythingInOrder(t *testing.T) {
	sendCh := make(chan string, sendBufSize)
	done := make(chan struct{})
	writerDone := make(chan struct{})

	const total = sendBufSize * 3 // far more than the queue can hold
	recv := make(chan []string)
	go func() {
		var got []string
		for len(got) < total {
			got = append(got, <-sendCh)
			if len(got)%50 == 0 {
				time.Sleep(time.Millisecond) // slow writer
			}
		}
		recv <- got
	}()

	maxLen := 0
	for i := 0; i < total; i++ {
		if !sendWithBackpressure(sendCh, done, writerDone, string(rune('a'+i%26))) {
			t.Fatalf("send %d aborted unexpectedly", i)
		}
		if n := len(sendCh); n > maxLen {
			maxLen = n
		}
	}
	got := <-recv

	if len(got) != total {
		t.Fatalf("delivered %d lines, want %d (lines were dropped)", len(got), total)
	}
	for i, l := range got {
		if l != string(rune('a'+i%26)) {
			t.Fatalf("line %d out of order: %q", i, l)
		}
	}
	if maxLen > replayHighWater {
		t.Fatalf("queue reached %d, want headroom for live lines (high water %d)", maxLen, replayHighWater)
	}
}

func TestSendWithBackpressure_AbortsWhenWriterGone(t *testing.T) {
	sendCh := make(chan string, sendBufSize)
	done := make(chan struct{})
	writerDone := make(chan struct{})
	for i := 0; i < replayHighWater; i++ {
		sendCh <- "x" // queue at high water, nobody draining
	}

	res := make(chan bool, 1)
	go func() { res <- sendWithBackpressure(sendCh, done, writerDone, "y") }()

	select {
	case <-res:
		t.Fatal("returned before the writer exited")
	case <-time.After(20 * time.Millisecond):
	}
	close(writerDone)
	select {
	case ok := <-res:
		if ok {
			t.Fatal("reported success after writer exit")
		}
	case <-time.After(time.Second):
		t.Fatal("did not unblock after writer exit")
	}
}

func TestSendWithBackpressure_AbortsWhenSessionDone(t *testing.T) {
	sendCh := make(chan string, sendBufSize)
	done := make(chan struct{})
	writerDone := make(chan struct{})
	for i := 0; i < replayHighWater; i++ {
		sendCh <- "x"
	}
	close(done)
	if sendWithBackpressure(sendCh, done, writerDone, "y") {
		t.Fatal("reported success for a finished session")
	}
}

func TestOriginAllowed(t *testing.T) {
	cases := []struct {
		name, origin, host string
		allowed            []string
		want               bool
	}{
		{"no origin (non-browser client)", "", "chat.example.com", nil, true},
		{"same host", "https://chat.example.com", "chat.example.com", nil, true},
		{"same host, proxy dropped the port", "http://localhost:3000", "localhost", nil, true},
		{"same host, host has port", "http://localhost:3000", "localhost:3000", nil, true},
		{"case insensitive", "https://Chat.Example.com", "chat.example.com", nil, true},
		{"cross site", "https://evil.example.net", "chat.example.com", nil, false},
		{"suffix trick", "https://chat.example.com.evil.net", "chat.example.com", nil, false},
		{"prefix trick", "https://evilchat.example.com", "chat.example.com", nil, false},
		{"allowlisted host", "https://app.example.org", "chat.example.com", []string{"app.example.org"}, true},
		{"allowlisted full origin", "https://app.example.org", "chat.example.com", []string{"https://app.example.org"}, true},
		{"allowlist origin scheme mismatch", "http://app.example.org", "chat.example.com", []string{"https://app.example.org"}, false},
		{"allowlist does not match other hosts", "https://evil.net", "chat.example.com", []string{"app.example.org"}, false},
		{"opaque origin", "null", "chat.example.com", nil, false},
		{"garbage origin", "::::", "chat.example.com", nil, false},
		{"ipv6 host", "http://[::1]:8080", "[::1]:8080", nil, true},
	}
	for _, tc := range cases {
		if got := originAllowed(tc.origin, tc.host, tc.allowed); got != tc.want {
			t.Errorf("%s: originAllowed(%q, %q, %v) = %v, want %v", tc.name, tc.origin, tc.host, tc.allowed, got, tc.want)
		}
	}
}

func TestNewServerRejectsCrossOriginHandshake(t *testing.T) {
	s := NewServer(nil, nil, "test", []string{"app.example.org"})
	mk := func(origin string) *http.Request {
		r := httptest.NewRequest("GET", "http://chat.example.com/ws", nil)
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		return r
	}
	if !s.upgrader.CheckOrigin(mk("https://chat.example.com")) {
		t.Error("same-origin handshake rejected")
	}
	if !s.upgrader.CheckOrigin(mk("https://app.example.org")) {
		t.Error("allowlisted origin rejected")
	}
	if s.upgrader.CheckOrigin(mk("https://evil.example.net")) {
		t.Error("cross-site handshake accepted")
	}
}
