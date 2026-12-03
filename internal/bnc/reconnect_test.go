package bnc

import (
	"bufio"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/networks"
)

func TestNextBackoff_CapsAndLongerCapAfterRepeatedFailures(t *testing.T) {
	if got := nextBackoff(20*time.Second, 1); got != maxBackoff {
		t.Errorf("early failures capped at %v, got %v", maxBackoff, got)
	}
	if got := nextBackoff(30*time.Second, repeatedFailures); got != 60*time.Second {
		t.Errorf("repeated failures should keep growing, got %v", got)
	}
	if got := nextBackoff(4*time.Minute, repeatedFailures+3); got != maxBackoffRepeated {
		t.Errorf("repeated failures capped at %v, got %v", maxBackoffRepeated, got)
	}
}

func TestJitter_StaysWithinTwentyPercentAndVaries(t *testing.T) {
	base := 10 * time.Second
	seen := map[time.Duration]bool{}
	for i := 0; i < 200; i++ {
		d := jitter(base)
		if d < 8*time.Second || d > 12*time.Second {
			t.Fatalf("jitter(%v) = %v out of range", base, d)
		}
		seen[d] = true
	}
	if len(seen) < 20 {
		t.Errorf("jitter produced only %d distinct values", len(seen))
	}
	if jitter(0) != 0 {
		t.Error("jitter(0) must be 0")
	}
}

func TestReadIRCLine(t *testing.T) {
	long := strings.Repeat("x", 20000)
	input := "first\r\n" + long + "\r\nsecond\n" + "caf\xe9 \xfc\r\n" + "no newline at eof"
	r := bufio.NewReaderSize(strings.NewReader(input), 64)

	type res struct {
		line    string
		tooLong bool
	}
	var got []res
	for {
		l, tl, err := readIRCLine(r, 16384)
		if err != nil {
			break
		}
		got = append(got, res{l, tl})
	}
	want := []res{{"first", false}, {"", true}, {"second", false}, {"café ü", false}}
	if len(got) < len(want) {
		t.Fatalf("got %v", got)
	}
	for i, w := range want {
		if got[i] != w {
			t.Errorf("line %d = %+v, want %+v", i, got[i], w)
		}
	}
}

func TestReadIRCLine_ExactlyAtLimitIsKept(t *testing.T) {
	line := strings.Repeat("y", 100)
	r := bufio.NewReaderSize(strings.NewReader(line+"\r\nz\r\n"), 16)
	got, tooLong, err := readIRCLine(r, 100)
	if err != nil || tooLong || got != line {
		t.Fatalf("got len=%d tooLong=%v err=%v", len(got), tooLong, err)
	}
	if got, tooLong, _ := readIRCLine(r, 100); got != "z" || tooLong {
		t.Fatalf("following line damaged: %q %v", got, tooLong)
	}
}

func TestFakeIRCd_OversizedLineIsSkippedAndConnectionSurvives(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	var logged lineLog
	harnessConn(t, f, withLog(&logged), "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	f.Send(":bob!b@h PRIVMSG #test :" + strings.Repeat("a", 30000))
	f.Send(":bob!b@h PRIVMSG #test :still alive")
	waitFor(t, "line after the oversized one", func() bool { return logged.find("still alive") != "" })
	if f.Accepts() != 1 {
		t.Errorf("connection was dropped and re-established (%d accepts)", f.Accepts())
	}
}

func TestFakeIRCd_Latin1LineIsDecoded(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	var logged lineLog
	harnessConn(t, f, withLog(&logged), "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	f.Send(":bob!b@h PRIVMSG #test :caf\xe9")
	waitFor(t, "decoded line", func() bool { return logged.find("café") != "" })
}

func TestFakeIRCd_BadPasswordStopsRetrying(t *testing.T) {
	p := bareProfile()
	p.reject = "464"
	f := startFakeIRCd(t, p)
	c := harnessConn(t, f, nil, "#test")

	waitFor(t, "first connection", func() bool { return f.Accepts() >= 1 })
	waitFor(t, "error status", func() bool {
		n, _ := c.store.Get(c.net.ID)
		return n != nil && n.Status == networks.StatusError
	})
	time.Sleep(2800 * time.Millisecond) // longer than the minimum first backoff
	if f.Accepts() != 1 {
		t.Errorf("must not reconnect after 464, saw %d connections", f.Accepts())
	}
}

func TestFakeIRCd_TransientDropStillReconnects(t *testing.T) {
	p := bareProfile()
	p.reject = "999" // unknown numeric then close: a plain drop
	f := startFakeIRCd(t, p)
	harnessConn(t, f, nil, "#test")
	waitFor(t, "reconnect after a plain drop", func() bool { return f.Accepts() >= 2 })
}

func TestIntercept_NickErrorsAfterRegistrationAreIgnored(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.net.AltNick = "alice2"
	c.mu.Lock()
	c.connected = true
	c.mu.Unlock()
	got := upstreamLines(t, c)

	c.intercept(":irc.test 432 alice bad!nick :Erroneous Nickname")
	c.intercept(":irc.test 437 alice #chan :Channel is temporarily unavailable")
	c.intercept(":irc.test 436 alice alice :Nickname collision")

	if lines := got(); len(lines) != 0 {
		t.Errorf("post-registration nick errors must not change the nick, sent %v", lines)
	}
	if c.fatal {
		t.Error("432 after registration must not be fatal")
	}
}

func TestIntercept_NickErrorsDuringRegistration(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.net.AltNick = "alice2"
	got := upstreamLines(t, c)

	c.intercept(":irc.test 436 alice alice :Nickname collision")
	c.intercept(":irc.test 432 alice alice :Erroneous Nickname")

	lines := got()
	if len(lines) != 2 || lines[0] != "NICK alice2" || lines[1] != "NICK alice2" {
		t.Errorf("unexpected nick fallbacks: %v", lines)
	}
	c.intercept(":irc.test 432 alice alice2 :Erroneous Nickname")
	if !c.fatal {
		t.Error("a second 432 should be fatal")
	}
}

func TestManagerRestart_WaitsForOldConnToStop(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	c := harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	c.Stop()
	if !c.Wait(3 * time.Second) {
		t.Fatal("Wait timed out: connect loop did not unwind after Stop")
	}
	if !makeTestConn("a", "a", "u").Wait(time.Millisecond) {
		t.Error("Wait on a conn that never started must return at once")
	}
}
