package bnc

import (
	"strings"
	"testing"
	"time"
)

func TestCap_RequestsExtendedSetButNotRiskyOnes(t *testing.T) {
	f := startFakeIRCd(t, ergoProfile())
	harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	req := hasLine(f.Received(), "CAP REQ")
	for _, want := range []string{"away-notify", "extended-join", "account-tag"} {
		if !strings.Contains(req, want) {
			t.Errorf("CAP REQ %q missing %s", req, want)
		}
	}
	for _, bad := range []string{"labeled-response", "userhost-in-names"} {
		if strings.Contains(req, bad) {
			t.Errorf("CAP REQ %q must not ask for %s", req, bad)
		}
	}
}

func TestCap_NothingWantedSendsCapEndInsteadOfEmptyReq(t *testing.T) {
	p := bareProfile()
	p.noCAP = false
	p.caps = []string{"some-vendor-cap", "another/cap"}
	f := startFakeIRCd(t, p)
	harnessConn(t, f, nil, "#test")

	if !f.WaitFor("JOIN #test") {
		t.Fatal("registration stalled when no wanted cap was on offer")
	}
	if f.Saw("CAP REQ") {
		t.Errorf("must not send CAP REQ with an empty list: %v", f.Received())
	}
	if !f.Saw("CAP END") {
		t.Error("expected CAP END")
	}
}

func TestCap_SilentServerTimesOutAndRegisters(t *testing.T) {
	old := capTimeout
	capTimeout = 300 * time.Millisecond
	t.Cleanup(func() { capTimeout = old })

	p := ergoProfile()
	p.silentCAP = true
	f := startFakeIRCd(t, p)
	harnessConn(t, f, nil, "#test")

	if !f.WaitFor("JOIN #test") {
		t.Fatal("a server that ignores CAP LS stalled registration")
	}
	if !f.Saw("CAP END") {
		t.Error("expected CAP END after the negotiation timeout")
	}
}

func TestCap_NoCAPServerGetsNoCapEnd(t *testing.T) {
	old := capTimeout
	capTimeout = 300 * time.Millisecond
	t.Cleanup(func() { capTimeout = old })

	f := startFakeIRCd(t, bareProfile())
	harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	time.Sleep(500 * time.Millisecond) // past the timeout
	if f.Saw("CAP END") {
		t.Error("a server that answered CAP with 421 must not be sent CAP END")
	}
}

func TestCap_AckOfMinusCapRemovesIt(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.mu.Lock()
	c.ackedCaps["echo-message"] = true
	c.mu.Unlock()

	c.intercept(":irc.test CAP alice ACK :-echo-message server-time")

	if c.hasAckedCap("echo-message") {
		t.Error("-echo-message must disable the cap, not record it as acquired")
	}
	if !c.hasAckedCap("server-time") {
		t.Error("server-time should have been recorded")
	}
}

func TestCap_NewRequestsWantedAndDelForgets(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	got := upstreamLines(t, c)

	c.intercept(":irc.test CAP alice NEW :away-notify some-vendor-cap sasl=PLAIN")
	lines := got()
	if len(lines) != 1 || lines[0] != "CAP REQ :away-notify" {
		t.Fatalf("CAP NEW should request only the wanted cap, got %v", lines)
	}
	if c.capValues["sasl"] != "PLAIN" {
		t.Errorf("cap value not recorded: %v", c.capValues)
	}

	c.mu.Lock()
	c.ackedCaps["away-notify"] = true
	c.mu.Unlock()
	c.intercept(":irc.test CAP alice DEL :away-notify")
	if c.hasAckedCap("away-notify") || c.serverCaps["away-notify"] {
		t.Error("CAP DEL must forget the capability")
	}
}

func TestCap_AckAfterRegistrationDoesNotRestartSASLOrEnd(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	c.net.SASLMechanism = "PLAIN"
	c.mu.Lock()
	c.connected = true
	c.ackedCaps["sasl"] = true
	c.mu.Unlock()
	got := upstreamLines(t, c)

	c.intercept(":irc.test CAP alice ACK :away-notify")

	if lines := got(); len(lines) != 0 {
		t.Errorf("a post-registration ACK must not trigger AUTHENTICATE or CAP END, got %v", lines)
	}
}

// /caps reads what the server offered, including capabilities KoreChat does
// not ask for, and the values some of them carry.
func TestCap_OfferedNoticeListsEverythingTheServerOffered(t *testing.T) {
	c := &Conn{
		serverCaps: map[string]bool{"message-tags": true, "sasl": true, "some-vendor-cap": true},
		capValues:  map[string]string{"sasl": "PLAIN,EXTERNAL"},
	}
	want := ":*bnc* NOTICE * :offered:message-tags sasl=PLAIN,EXTERNAL some-vendor-cap"
	if got := c.offeredNotice(); got != want {
		t.Errorf("offeredNotice = %q, want %q", got, want)
	}
	if got := (&Conn{serverCaps: map[string]bool{}}).offeredNotice(); got != "" {
		t.Errorf("with nothing offered the notice is %q, want none", got)
	}
}

func TestCap_PageIsToldWhatWasOfferedAndWhatWasGranted(t *testing.T) {
	p := ergoProfile()
	p.caps = append(p.caps, "some-vendor-cap")
	f := startFakeIRCd(t, p)
	c := harnessConn(t, f, nil, "#test")
	if !f.WaitFor("JOIN #test") {
		t.Fatal("never joined")
	}
	waitFor(t, "the offered list", func() bool { return strings.Contains(c.offeredNotice(), "some-vendor-cap") })
	if strings.Contains(c.capsNotice(), "some-vendor-cap") {
		t.Errorf("a capability that was never asked for is listed as granted: %q", c.capsNotice())
	}
	if !strings.Contains(c.capsNotice(), "message-tags") {
		t.Errorf("message-tags is not listed as granted: %q", c.capsNotice())
	}
}
