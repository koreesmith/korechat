package bnc

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
	"time"
)

// RFC 7677 section 3 test vector.
func TestSCRAM_RFC7677Vector(t *testing.T) {
	sc := &scramClient{user: "user", pass: "pencil", cnonce: "rOprNGfwEbeRWgbNEkqO"}
	if got := sc.First(); got != "n,,n=user,r=rOprNGfwEbeRWgbNEkqO" {
		t.Fatalf("client-first = %q", got)
	}
	final, err := sc.Final("r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096")
	if err != nil {
		t.Fatal(err)
	}
	want := "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ="
	if final != want {
		t.Errorf("client-final = %q\nwant          %q", final, want)
	}
	if err := sc.Verify("v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4="); err != nil {
		t.Errorf("valid server signature rejected: %v", err)
	}
	if err := sc.Verify("v=7rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4="); err == nil {
		t.Error("tampered server signature accepted")
	}
}

func TestSCRAM_RejectsBadServerFirst(t *testing.T) {
	for name, msg := range map[string]string{
		"nonce not extended": "r=rOprNGfwEbeRWgbNEkqO,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
		"foreign nonce":      "r=otherXXXXXXXXXXXXXXXXXXXXXX,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
		"bad salt":           "r=rOprNGfwEbeRWgbNEkqOabc,s=!!!,i=4096",
		"zero iterations":    "r=rOprNGfwEbeRWgbNEkqOabc,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=0",
		"huge iterations":    "r=rOprNGfwEbeRWgbNEkqOabc,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=999999999",
		"mandatory ext":      "m=x,r=rOprNGfwEbeRWgbNEkqOabc,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096",
	} {
		sc := &scramClient{user: "u", pass: "p", cnonce: "rOprNGfwEbeRWgbNEkqO"}
		sc.First()
		if _, err := sc.Final(msg); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestSCRAM_EscapesUserName(t *testing.T) {
	sc := &scramClient{user: "a=b,c", cnonce: "n"}
	if got := sc.First(); got != "n,,n=a=3Db=2Cc,r=n" {
		t.Errorf("got %q", got)
	}
}

func TestChooseSASLMech(t *testing.T) {
	cases := []struct {
		configured, offered, want string
		wantWhy                   bool
	}{
		{"PLAIN", "", "PLAIN", false},
		{"plain", "EXTERNAL,PLAIN", "PLAIN", false},
		{"SCRAM-SHA-256", "PLAIN,SCRAM-SHA-256", "SCRAM-SHA-256", false},
		{"EXTERNAL", "PLAIN,SCRAM-SHA-256", "", true},
		{"PLAIN", " plain , external ", "PLAIN", false},
	}
	for _, tc := range cases {
		got, why := chooseSASLMech(tc.configured, tc.offered)
		if got != tc.want || (why != "") != tc.wantWhy {
			t.Errorf("chooseSASLMech(%q, %q) = %q, %q", tc.configured, tc.offered, got, why)
		}
	}
}

func TestSendAuthChunks(t *testing.T) {
	c := makeTestConn("alice", "alice", "u1")
	got := upstreamLines(t, c)
	c.sendAuth(strings.Repeat("A", 800))
	c.sendAuth(strings.Repeat("B", 450))
	c.sendAuth("")
	lines := got()
	if len(lines) != 6 {
		t.Fatalf("got %d lines: %v", len(lines), lines)
	}
	want := []int{400, 400, 1, 400, 50, 1} // lengths of the payload after "AUTHENTICATE "
	for i, w := range want {
		if n := len(strings.TrimPrefix(lines[i], "AUTHENTICATE ")); n != w {
			t.Errorf("line %d payload length %d, want %d", i, n, w)
		}
	}
	if lines[2] != "AUTHENTICATE +" || lines[5] != "AUTHENTICATE +" {
		t.Errorf("terminators wrong: %v", lines)
	}
}

func saslSetup(mech, user, pass string, require bool) func(*Conn) {
	return func(c *Conn) {
		c.net.SASLMechanism = mech
		c.net.SASLUsername = user
		c.net.SASLPassword = pass
		c.net.RequireSASL = require
	}
}

func saslProfile(mechs string) fakeProfile {
	p := ergoProfile()
	p.sasl = &fakeSASL{mechs: mechs, user: "alice", pass: "hunter2"}
	return p
}

func TestFakeIRCd_SASLMechanisms(t *testing.T) {
	for _, mech := range []string{"PLAIN", "SCRAM-SHA-256", "EXTERNAL"} {
		t.Run(mech, func(t *testing.T) {
			f := startFakeIRCd(t, saslProfile("PLAIN,EXTERNAL,SCRAM-SHA-256"))
			harnessConn(t, f, saslSetup(mech, "alice", "hunter2", true), "#test")
			if !f.WaitFor("JOIN #test") {
				t.Fatalf("%s did not complete registration: %v", mech, f.Received())
			}
			if !f.Saw("AUTHENTICATE " + mech) {
				t.Errorf("mechanism %s never requested", mech)
			}
		})
	}
}

func TestFakeIRCd_SASLWrongPassword(t *testing.T) {
	for _, mech := range []string{"PLAIN", "SCRAM-SHA-256"} {
		t.Run(mech+" optional continues", func(t *testing.T) {
			f := startFakeIRCd(t, saslProfile("PLAIN,SCRAM-SHA-256"))
			harnessConn(t, f, saslSetup(mech, "alice", "wrong", false), "#test")
			if !f.WaitFor("JOIN #test") {
				t.Fatal("failed SASL must not block an optional login")
			}
		})
		t.Run(mech+" required aborts", func(t *testing.T) {
			f := startFakeIRCd(t, saslProfile("PLAIN,SCRAM-SHA-256"))
			harnessConn(t, f, saslSetup(mech, "alice", "wrong", true), "#test")
			waitFor(t, "first connection", func() bool { return f.Accepts() >= 1 })
			time.Sleep(700 * time.Millisecond)
			if f.Saw("JOIN #test") {
				t.Error("must not register unauthenticated when SASL is required")
			}
		})
	}
}

func TestFakeIRCd_SASLMechanismNotOffered(t *testing.T) {
	t.Run("optional skips and registers", func(t *testing.T) {
		f := startFakeIRCd(t, saslProfile("EXTERNAL"))
		harnessConn(t, f, saslSetup("PLAIN", "alice", "hunter2", false), "#test")
		if !f.WaitFor("JOIN #test") {
			t.Fatal("registration stalled")
		}
		if f.Saw("AUTHENTICATE") {
			t.Error("must not request a mechanism the server did not list")
		}
	})
	t.Run("required aborts", func(t *testing.T) {
		f := startFakeIRCd(t, saslProfile("EXTERNAL"))
		harnessConn(t, f, saslSetup("PLAIN", "alice", "hunter2", true), "#test")
		waitFor(t, "first connection", func() bool { return f.Accepts() >= 1 })
		time.Sleep(600 * time.Millisecond)
		if f.Saw("JOIN #test") {
			t.Error("must not register without SASL when it is required")
		}
	})
}

func TestFakeIRCd_ServerWithoutSASLCap(t *testing.T) {
	// ergoProfile lists sasl but the fake drops it when no account is configured.
	t.Run("optional", func(t *testing.T) {
		f := startFakeIRCd(t, ergoProfile())
		harnessConn(t, f, saslSetup("PLAIN", "alice", "pw", false), "#test")
		if !f.WaitFor("JOIN #test") {
			t.Fatal("registration stalled")
		}
	})
	t.Run("required", func(t *testing.T) {
		f := startFakeIRCd(t, ergoProfile())
		harnessConn(t, f, saslSetup("PLAIN", "alice", "pw", true), "#test")
		waitFor(t, "first connection", func() bool { return f.Accepts() >= 1 })
		time.Sleep(600 * time.Millisecond)
		if f.Saw("JOIN #test") {
			t.Error("must not register without SASL when it is required")
		}
	})
}

// selfSigned makes a throwaway certificate and key as PEM.
func selfSigned(t *testing.T, cn string) (certPEM, keyPEM string, cert tls.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: cn},
		DNSNames:     []string{"localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	kb, _ := x509.MarshalECPrivateKey(key)
	certPEM = string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	keyPEM = string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}))
	cert, err = tls.X509KeyPair([]byte(certPEM), []byte(keyPEM))
	if err != nil {
		t.Fatal(err)
	}
	return
}

func TestTLSConfig(t *testing.T) {
	certPEM, keyPEM, _ := selfSigned(t, "client")
	c := makeTestConn("alice", "alice", "u1")
	cfg := c.tlsConfig()
	if cfg.MinVersion != tls.VersionTLS12 || cfg.InsecureSkipVerify || len(cfg.Certificates) != 0 {
		t.Errorf("default config wrong: %+v", cfg)
	}
	c.net.TLSInsecure = true
	c.net.ClientCert, c.net.ClientKey = certPEM, keyPEM
	cfg = c.tlsConfig()
	if !cfg.InsecureSkipVerify || len(cfg.Certificates) != 1 {
		t.Errorf("options not applied: insecure=%v certs=%d", cfg.InsecureSkipVerify, len(cfg.Certificates))
	}
	c.net.ClientKey = "garbage"
	if cfg = c.tlsConfig(); len(cfg.Certificates) != 0 {
		t.Error("an invalid pair must be ignored, not used")
	}
}

func TestFakeIRCd_TLSSelfSignedAndClientCert(t *testing.T) {
	_, _, serverCert := selfSigned(t, "irc.fake")
	clientCertPEM, clientKeyPEM, _ := selfSigned(t, "alice-client")

	newServer := func() *fakeIRCd {
		p := saslProfile("EXTERNAL")
		p.tlsCfg = &tls.Config{
			Certificates: []tls.Certificate{serverCert},
			ClientAuth:   tls.RequestClientCert,
		}
		return startFakeIRCd(t, p)
	}

	t.Run("verification failure keeps a self-signed server out", func(t *testing.T) {
		f := newServer()
		harnessConn(t, f, func(c *Conn) { c.net.TLS = true }, "#test")
		time.Sleep(700 * time.Millisecond)
		if f.Saw("JOIN #test") {
			t.Error("connected to a server with an untrusted certificate")
		}
	})

	t.Run("accept invalid certificate plus client cert and EXTERNAL", func(t *testing.T) {
		f := newServer()
		harnessConn(t, f, func(c *Conn) {
			c.net.TLS = true
			c.net.TLSInsecure = true
			c.net.ClientCert, c.net.ClientKey = clientCertPEM, clientKeyPEM
			saslSetup("EXTERNAL", "", "", true)(c)
		}, "#test")
		if !f.WaitFor("JOIN #test") {
			t.Fatalf("did not register over TLS: %v", f.Received())
		}
		f.mu.Lock()
		certs := f.peerCerts
		f.mu.Unlock()
		if certs != 1 {
			t.Errorf("server saw %d client certificates, want 1", certs)
		}
	})
}
