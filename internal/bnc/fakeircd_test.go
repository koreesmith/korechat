package bnc

import (
	"bufio"
	"crypto/tls"
	"fmt"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koree/korechat/internal/networks"
)

// fakeProfile describes how a scripted IRC server behaves. The presets below
// model the families of server the BNC has to get along with.
type fakeProfile struct {
	name       string
	noCAP      bool        // RFC 1459 server: answers CAP with 421
	caps       []string    // advertised in CAP LS
	isupport   []string    // 005 tokens
	serverTime bool        // stamp @time and @msgid on relayed messages
	noMonitor  bool        // answer MONITOR with 421
	silentCAP  bool        // never answer CAP LS (stalled server)
	sasl       *fakeSASL   // enables SASL on the fake server
	tlsCfg     *tls.Config // serve TLS with this config
	reject     string      // numeric sent instead of 001 (e.g. "464"), then the connection closes
	history    map[string][]string
}

// ergoProfile: full IRCv3 including CHATHISTORY and echo-message.
func ergoProfile() fakeProfile {
	return fakeProfile{
		name:       "ergo",
		caps:       []string{"batch", "server-time", "message-tags", "echo-message", "draft/chathistory", "multi-prefix", "sasl", "away-notify", "extended-join", "account-tag", "labeled-response", "userhost-in-names"},
		isupport:   []string{"CHANTYPES=#", "CASEMAPPING=ascii", "NETWORK=ErgoTest", "MONITOR=100", "CHATHISTORY=100", "PREFIX=(qaohv)~&@%+"},
		serverTime: true,
	}
}

// libera/ircd-seven: server-time but no chathistory, no echo-message, no MONITOR.
func iracdSevenProfile() fakeProfile {
	return fakeProfile{
		name:       "ircd-seven",
		caps:       []string{"server-time", "multi-prefix", "away-notify"},
		isupport:   []string{"CHANTYPES=#", "CASEMAPPING=rfc1459", "NETWORK=Libera.Chat", "PREFIX=(ov)@+"},
		serverTime: true,
		noMonitor:  true,
	}
}

// bareProfile: Undernet style, no CAP at all and no useful ISUPPORT.
func bareProfile() fakeProfile {
	return fakeProfile{
		name:      "rfc1459",
		noCAP:     true,
		isupport:  []string{"CHANTYPES=#&", "NETWORK=Bare"},
		noMonitor: true,
	}
}

type fakeIRCd struct {
	t       *testing.T
	profile fakeProfile
	ln      net.Listener

	mu        sync.Mutex
	conn      net.Conn
	received  []string
	acked     map[string]bool
	msgSeq    int
	accepts   int
	peerCerts int // client certificates presented on the current connection
}

func startFakeIRCd(t *testing.T, p fakeProfile) *fakeIRCd {
	t.Helper()
	var ln net.Listener
	var err error
	if p.tlsCfg != nil {
		ln, err = tls.Listen("tcp", "127.0.0.1:0", p.tlsCfg)
	} else {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeIRCd{t: t, profile: p, ln: ln, acked: map[string]bool{}}
	go f.accept()
	t.Cleanup(func() {
		ln.Close()
		f.mu.Lock()
		if f.conn != nil {
			f.conn.Close()
		}
		f.mu.Unlock()
	})
	return f
}

func (f *fakeIRCd) hostPort() (string, int) {
	a := f.ln.Addr().(*net.TCPAddr)
	return a.IP.String(), a.Port
}

func (f *fakeIRCd) accept() {
	for {
		c, err := f.ln.Accept()
		if err != nil {
			return
		}
		f.mu.Lock()
		f.conn = c
		f.accepts++
		f.received = nil
		f.acked = map[string]bool{}
		f.mu.Unlock()
		go f.serve(c)
	}
}

// lsCaps returns the caps to advertise, with the sasl mechanism list attached
// when SASL is enabled and the cap dropped when it is not.
func (f *fakeIRCd) lsCaps() []string {
	var out []string
	for _, c := range f.profile.caps {
		if c == "sasl" {
			if f.profile.sasl == nil {
				continue
			}
			c = "sasl=" + f.profile.sasl.mechs
		}
		out = append(out, c)
	}
	return out
}

func (f *fakeIRCd) lsCapNames() []string {
	var out []string
	for _, c := range f.lsCaps() {
		name, _, _ := strings.Cut(c, "=")
		out = append(out, name)
	}
	return out
}

// Send pushes a raw line to the connected client.
func (f *fakeIRCd) Send(line string) {
	f.mu.Lock()
	c := f.conn
	f.mu.Unlock()
	if c != nil {
		fmt.Fprintf(c, "%s\r\n", line)
	}
}

// Accepts returns how many connections the server has accepted.
func (f *fakeIRCd) Accepts() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.accepts
}

// Received returns every line the client has sent on the current connection.
func (f *fakeIRCd) Received() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.received...)
}

// WaitFor blocks until the client has sent a line containing substr.
func (f *fakeIRCd) WaitFor(substr string) bool {
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		for _, l := range f.Received() {
			if strings.Contains(l, substr) {
				return true
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	return false
}

// Saw reports whether the client ever sent a line containing substr.
func (f *fakeIRCd) Saw(substr string) bool {
	for _, l := range f.Received() {
		if strings.Contains(l, substr) {
			return true
		}
	}
	return false
}

func (f *fakeIRCd) tags() string {
	if !f.profile.serverTime {
		return ""
	}
	f.mu.Lock()
	f.msgSeq++
	n := f.msgSeq
	f.mu.Unlock()
	return fmt.Sprintf("@msgid=fake-%d;time=%s ", n, time.Now().UTC().Format("2006-01-02T15:04:05.000Z"))
}

func (f *fakeIRCd) serve(c net.Conn) {
	if tc, ok := c.(*tls.Conn); ok {
		if err := tc.Handshake(); err != nil {
			return
		}
		f.mu.Lock()
		f.peerCerts = len(tc.ConnectionState().PeerCertificates)
		f.mu.Unlock()
	}
	var sasl saslSession
	var nick string
	var haveUser, capEnded bool
	registered := false
	sc := bufio.NewScanner(c)
	register := func() {
		if registered || nick == "" || !haveUser || !(capEnded || f.profile.noCAP) {
			return
		}
		registered = true
		if f.profile.reject != "" {
			f.Send(fmt.Sprintf(":irc.fake %s %s :rejected by fake server", f.profile.reject, nick))
			time.Sleep(50 * time.Millisecond)
			c.Close()
			return
		}
		f.Send(fmt.Sprintf(":irc.fake 001 %s :Welcome to the fake network", nick))
		f.Send(fmt.Sprintf(":irc.fake 002 %s :Your host is irc.fake", nick))
		f.Send(fmt.Sprintf(":irc.fake 003 %s :This server was created today", nick))
		f.Send(fmt.Sprintf(":irc.fake 004 %s irc.fake fake-1.0 iow ntk", nick))
		if len(f.profile.isupport) > 0 {
			f.Send(fmt.Sprintf(":irc.fake 005 %s %s :are supported by this server", nick, strings.Join(f.profile.isupport, " ")))
		}
		f.Send(fmt.Sprintf(":irc.fake 376 %s :End of /MOTD command.", nick))
	}
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r\n")
		f.mu.Lock()
		f.received = append(f.received, line)
		f.mu.Unlock()
		fields := strings.SplitN(line, " ", 3)
		cmd := strings.ToUpper(fields[0])
		switch cmd {
		case "CAP":
			if len(fields) < 2 {
				break
			}
			switch strings.ToUpper(fields[1]) {
			case "LS":
				if f.profile.silentCAP {
					break
				}
				if f.profile.noCAP {
					f.Send(":irc.fake 421 * CAP :Unknown command")
				} else {
					f.Send(":irc.fake CAP * LS :" + strings.Join(f.lsCaps(), " "))
				}
			case "REQ":
				want := strings.Fields(strings.TrimPrefix(fields[2], ":"))
				var granted []string
				for _, w := range want {
					for _, have := range f.lsCapNames() {
						if w == have {
							granted = append(granted, w)
							f.mu.Lock()
							f.acked[w] = true
							f.mu.Unlock()
						}
					}
				}
				f.Send(":irc.fake CAP * ACK :" + strings.Join(granted, " "))
			case "END":
				capEnded = true
				register()
			}
		case "AUTHENTICATE":
			if f.profile.sasl != nil && len(fields) > 1 {
				f.profile.sasl.step(f, &sasl, nick, fields[1])
			}
		case "NICK":
			if len(fields) > 1 {
				nick = fields[1]
			}
			register()
		case "USER":
			haveUser = true
			register()
		case "PING":
			f.Send(":irc.fake PONG irc.fake " + strings.TrimPrefix(fields[len(fields)-1], ":"))
		case "JOIN":
			ch := fields[1]
			f.Send(fmt.Sprintf(":%s!u@h JOIN %s", nick, ch))
			f.Send(fmt.Sprintf(":irc.fake 353 %s = %s :%s", nick, ch, nick))
			f.Send(fmt.Sprintf(":irc.fake 366 %s %s :End of /NAMES list.", nick, ch))
		case "MONITOR":
			if f.profile.noMonitor {
				f.Send(fmt.Sprintf(":irc.fake 421 %s MONITOR :Unknown command", nick))
			}
		case "PRIVMSG", "NOTICE":
			f.mu.Lock()
			echo := f.acked["echo-message"]
			f.mu.Unlock()
			if echo && len(fields) == 3 {
				f.Send(fmt.Sprintf("%s:%s!u@h %s %s %s", f.tags(), nick, cmd, fields[1], fields[2]))
			}
		case "CHATHISTORY":
			// CHATHISTORY LATEST <target> <ref> <limit>
			parts := strings.Fields(line)
			if len(parts) >= 3 {
				f.Send(fmt.Sprintf(":irc.fake BATCH +h1 chathistory %s", parts[2]))
				for _, h := range f.profile.history[parts[2]] {
					f.Send("@batch=h1;" + strings.TrimPrefix(h, "@"))
				}
				f.Send(":irc.fake BATCH -h1")
			}
		case "QUIT":
			c.Close()
			return
		}
	}
}

// harnessConn builds a Conn pointed at f, applies setup (if any) before the
// first dial so callbacks can be installed without racing, and starts it. The returned Conn is
// stopped when the test ends.
func harnessConn(t *testing.T, f *fakeIRCd, setup func(*Conn), autoJoin ...string) *Conn {
	t.Helper()
	host, port := f.hostPort()
	store := networks.NewStore()
	n := &networks.Network{
		Nick: "alice", Username: "alice", Realname: "Alice",
		Host: host, Port: port, Name: "Fake-" + f.profile.name,
		UserID: "u1", AutoJoin: autoJoin,
	}
	store.Add(n)
	mgr := &Manager{store: store, conns: make(map[string]*Conn)}
	c := newConn(n, store, mgr, nil)
	if setup != nil {
		setup(c)
	}
	c.Start()
	t.Cleanup(c.Stop)
	return c
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	waitForWithin(t, 5*time.Second, what, cond)
}

// waitForWithin is waitFor with its own limit. Work that grows with the
// number of rows written (logging hundreds of lines to Postgres takes about
// 1.6s idle and over 3s on a busy machine) needs far more than the default,
// and a generous limit costs nothing because the wait ends as soon as the
// condition holds.
func waitForWithin(t *testing.T, limit time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(limit)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}
