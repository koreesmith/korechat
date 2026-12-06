package certs

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
	"time"
)

func makeCert(t *testing.T, cn string, ca bool, notAfter time.Time) (certPEM string, keyPEM string) {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: cn},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: notAfter, IsCA: ca, BasicConstraintsValid: true,
		DNSNames: []string{cn},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &k.PublicKey, k)
	if err != nil {
		t.Fatal(err)
	}
	kd, _ := x509.MarshalPKCS8PrivateKey(k)
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: kd}))
}

func TestParse(t *testing.T) {
	now := time.Now()
	a, aKey := makeCert(t, "ldap.example.org", true, now.Add(24*time.Hour))
	b, _ := makeCert(t, "other.example.org", false, now.Add(48*time.Hour))
	old, _ := makeCert(t, "old.example.org", true, now.Add(-time.Hour))

	cases := []struct {
		name    string
		in      string
		want    int
		errPart string
	}{
		{"empty", "", 0, ""},
		{"only spaces", "  \n\t ", 0, ""},
		{"one certificate", a, 1, ""},
		{"windows line ends", strings.ReplaceAll(a, "\n", "\r\n"), 1, ""},
		{"surrounding blank lines", "\n\n" + a + "\n\n", 1, ""},
		{"a chain", a + "\n" + b, 2, ""},
		{"a private key", aKey, 0, "private key"},
		{"a key after a certificate", a + "\n" + aKey, 0, "private key"},
		{"an old-style rsa key", "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----", 0, "private key"},
		{"an encrypted key", "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----", 0, "private key"},
		{"a request", "-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----", 0, "not a certificate"},
		{"plain text", "hello", 0, "BEGIN CERTIFICATE"},
		{"text before", "my cert:\n" + a, 0, "BEGIN CERTIFICATE"},
		{"text between", a + "\nand then\n" + b, 0, "BEGIN CERTIFICATE"},
		{"damaged", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----", 0, "damaged"},
		{"expired", old, 0, "expired"},
		{"too long", strings.Repeat("a", MaxPEM+1), 0, "too much"},
		{"too many", strings.Repeat(a+"\n", MaxCerts+1), 0, "too many"},
		{"exactly the most", strings.Repeat(a+"\n", MaxCerts), MaxCerts, ""},
	}
	for _, c := range cases {
		got, err := Parse(c.in, now)
		if c.errPart != "" {
			if err == nil || !strings.Contains(err.Error(), c.errPart) {
				t.Errorf("%s: error %v, want one mentioning %q", c.name, err, c.errPart)
			}
			continue
		}
		if err != nil || len(got) != c.want {
			t.Errorf("%s: %d certificates, %v; want %d", c.name, len(got), err, c.want)
		}
	}
}

func TestParse_NeverEchoesAKey(t *testing.T) {
	_, key := makeCert(t, "x.example.org", false, time.Now().Add(time.Hour))
	_, err := Parse(key, time.Now())
	if err == nil {
		t.Fatal("a key was accepted")
	}
	body := strings.Split(strings.Split(key, "\n")[1], "")[0:20]
	if strings.Contains(err.Error(), strings.Join(body, "")) {
		t.Errorf("the error repeats part of the key: %v", err)
	}
}

func TestDescribe(t *testing.T) {
	a, _ := makeCert(t, "ldap.example.org", true, time.Now().Add(time.Hour))
	cs, err := Parse(a, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	d := Describe(cs)
	if len(d) != 1 || d[0].Subject != "ldap.example.org" || !d[0].IsCA || len(d[0].Names) != 1 || d[0].Names[0] != "ldap.example.org" {
		t.Errorf("%+v", d)
	}
}
