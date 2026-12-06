package ldapauth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/config"
)

type tcert struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
	der  []byte
}

func (c tcert) pem() string {
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: c.der}))
}

// issue makes a certificate signed by parent (or self-signed when parent is nil).
func issue(t *testing.T, cn string, dns []string, ca bool, notAfter time.Time, parent *tcert) tcert {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: cn},
		NotBefore: time.Now().Add(-48 * time.Hour), NotAfter: notAfter, IsCA: ca, BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames: dns,
	}
	signer, signKey := tpl, k
	if parent != nil {
		signer, signKey = parent.cert, parent.key
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, signer, &k.PublicKey, signKey)
	if err != nil {
		t.Fatal(err)
	}
	c, _ := x509.ParseCertificate(der)
	return tcert{cert: c, key: k, der: der}
}

// serve starts a TLS listener that completes the handshake and hangs up. The
// handshake is all these tests are about.
func serve(t *testing.T, leaf tcert, chain ...tcert) string {
	t.Helper()
	tc := tls.Certificate{PrivateKey: leaf.key, Certificate: [][]byte{leaf.der}}
	for _, c := range chain {
		tc.Certificate = append(tc.Certificate, c.der)
	}
	l, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{tc}, MinVersion: tls.VersionTLS12})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() { c.(*tls.Conn).Handshake(); c.Close() }()
		}
	}()
	_, port, _ := net.SplitHostPort(l.Addr().String())
	return port
}

func tryTest(t *testing.T, port string, mod func(*config.LDAP)) *TestResult {
	t.Helper()
	cfg := config.LDAP{URL: "ldaps://localhost:" + port, UserBase: "ou=p,dc=x", UserFilter: "(uid={username})", UsernameAttr: "uid"}
	if mod != nil {
		mod(&cfg)
	}
	c, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return c.Test(ctx, "")
}

var future = time.Now().Add(48 * time.Hour)

func TestTLS_AnUnknownAuthorityGetsAHelpfulMessage(t *testing.T) {
	ca := issue(t, "Private CA", nil, true, future, nil)
	leaf := issue(t, "ldap", []string{"localhost"}, false, future, &ca)
	r := tryTest(t, serve(t, leaf), nil)
	if r.Connected || !strings.Contains(r.Error, "not issued by an authority KoreChat trusts") || !strings.Contains(r.Error, "Let's Encrypt") {
		t.Errorf("%+v", r)
	}
}

func TestTLS_APastedAuthorityIsTrusted(t *testing.T) {
	ca := issue(t, "Private CA", nil, true, future, nil)
	leaf := issue(t, "ldap", []string{"localhost"}, false, future, &ca)
	port := serve(t, leaf)
	r := tryTest(t, port, func(c *config.LDAP) { c.CACertPEM = ca.pem() })
	if !r.Connected {
		t.Fatalf("a pasted authority was not trusted: %+v", r)
	}
	// Pasting some other authority does not help.
	other := issue(t, "Other CA", nil, true, future, nil)
	r = tryTest(t, port, func(c *config.LDAP) { c.CACertPEM = other.pem() })
	if r.Connected {
		t.Error("an unrelated authority made the connection trusted")
	}
}

func TestTLS_ASelfSignedServerCertificateCanBePastedItself(t *testing.T) {
	self := issue(t, "ldap", []string{"localhost"}, false, future, nil)
	port := serve(t, self)
	if r := tryTest(t, port, nil); r.Connected {
		t.Fatal("a self-signed certificate was trusted with nothing pasted")
	}
	if r := tryTest(t, port, func(c *config.LDAP) { c.CACertPEM = self.pem() }); !r.Connected {
		t.Errorf("the pasted self-signed certificate was not trusted: %+v", r)
	}
}

func TestTLS_ACertificateWithoutAnAlternativeNameIsExplained(t *testing.T) {
	// The Common Name matches the host, but no subjectAltName: the case that
	// started this.
	legacy := issue(t, "localhost", nil, false, future, nil)
	r := tryTest(t, serve(t, legacy), func(c *config.LDAP) { c.CACertPEM = legacy.pem() })
	if r.Connected || !strings.Contains(r.Error, "subjectAltName") || !strings.Contains(r.Error, "Common Name") {
		t.Errorf("%+v", r)
	}
}

func TestTLS_AWrongNameIsExplained(t *testing.T) {
	wrong := issue(t, "ldap", []string{"ldap.example.org"}, false, future, nil)
	r := tryTest(t, serve(t, wrong), func(c *config.LDAP) { c.CACertPEM = wrong.pem() })
	if r.Connected || !strings.Contains(r.Error, "valid for ldap.example.org") || !strings.Contains(r.Error, `not for "localhost"`) {
		t.Errorf("%+v", r)
	}
}

func TestTLS_AnExpiredCertificateIsExplained(t *testing.T) {
	ca := issue(t, "Private CA", nil, true, future, nil)
	leaf := issue(t, "ldap", []string{"localhost"}, false, time.Now().Add(-time.Hour), &ca)
	r := tryTest(t, serve(t, leaf), func(c *config.LDAP) { c.CACertPEM = ca.pem() })
	if r.Connected || !strings.Contains(r.Error, "has expired") {
		t.Errorf("%+v", r)
	}
}

func TestTLS_BothTheFileAndThePastedCertificatesApply(t *testing.T) {
	caA := issue(t, "CA A", nil, true, future, nil)
	caB := issue(t, "CA B", nil, true, future, nil)
	file := filepath.Join(t.TempDir(), "ca.crt")
	if err := os.WriteFile(file, []byte(caA.pem()), 0o644); err != nil {
		t.Fatal(err)
	}
	both := func(c *config.LDAP) { c.CAFile, c.CACertPEM = file, caB.pem() }
	for name, ca := range map[string]tcert{"from the file": caA, "pasted": caB} {
		leaf := issue(t, "ldap", []string{"localhost"}, false, future, &ca)
		if r := tryTest(t, serve(t, leaf), both); !r.Connected {
			t.Errorf("%s: not trusted: %+v", name, r)
		}
	}
	stranger := issue(t, "CA C", nil, true, future, nil)
	leaf := issue(t, "ldap", []string{"localhost"}, false, future, &stranger)
	if r := tryTest(t, serve(t, leaf), both); r.Connected {
		t.Error("a third authority was trusted")
	}
}

func TestTLS_AddingAnAuthorityKeepsThePublicOnes(t *testing.T) {
	sys, err := x509.SystemCertPool()
	if err != nil || len(sys.Subjects()) == 0 { //nolint:staticcheck
		t.Skip("this machine has no system certificate authorities to keep")
	}
	ca := issue(t, "Private CA", nil, true, future, nil)
	c, err := New(config.LDAP{URL: "ldaps://localhost:636", UserBase: "x", UserFilter: "(uid={username})", UsernameAttr: "uid", CACertPEM: ca.pem()})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := len(c.pool.Subjects()), len(sys.Subjects()); got != want+1 { //nolint:staticcheck
		t.Errorf("the pool has %d authorities, want the system's %d plus one", got, want)
	}
}

func TestTLS_ABadPasteIsRefusedBeforeAnythingConnects(t *testing.T) {
	key := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte("secret-bytes")}))
	for name, in := range map[string]string{"a key": key, "text": "hello", "a broken certificate": "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----"} {
		_, err := New(config.LDAP{URL: "ldaps://localhost:636", UserBase: "x", UserFilter: "(uid={username})", UsernameAttr: "uid", CACertPEM: in})
		if err == nil {
			t.Errorf("%s was accepted", name)
		} else if strings.Contains(fmt.Sprint(err), "secret-bytes") {
			t.Errorf("%s: the error repeats the key", name)
		}
	}
}
