package networks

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

func testPair(t *testing.T) (certPEM, keyPEM string) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "t"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	kb, _ := x509.MarshalECPrivateKey(key)
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}))
}

func TestValidateAuth(t *testing.T) {
	cert, key := testPair(t)
	cases := []struct {
		name    string
		n       Network
		wantErr string
	}{
		{"no auth", Network{}, ""},
		{"plain", Network{SASLMechanism: "PLAIN"}, ""},
		{"lowercase scram", Network{SASLMechanism: "scram-sha-256"}, ""},
		{"unknown mechanism", Network{SASLMechanism: "GSSAPI"}, "unsupported"},
		{"external needs tls", Network{SASLMechanism: "EXTERNAL"}, "needs TLS"},
		{"external with tls", Network{SASLMechanism: "EXTERNAL", TLS: true, ClientCert: cert, ClientKey: key}, ""},
		{"cert without key", Network{ClientCert: cert}, "together"},
		{"key without cert", Network{ClientKey: key}, "together"},
		{"garbage pair", Network{ClientCert: "x", ClientKey: "y"}, "invalid client certificate"},
		{"mismatched pair", func() Network { c2, _ := testPair(t); return Network{ClientCert: c2, ClientKey: key} }(), "invalid client certificate"},
	}
	for _, tc := range cases {
		err := tc.n.ValidateAuth()
		switch {
		case tc.wantErr == "" && err != nil:
			t.Errorf("%s: unexpected %v", tc.name, err)
		case tc.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tc.wantErr)):
			t.Errorf("%s: got %v, want containing %q", tc.name, err, tc.wantErr)
		}
	}
}

func TestValidateIncludesAuth(t *testing.T) {
	n := Network{Name: "x", Host: "h", Port: 6667, Nick: "n", SASLMechanism: "EXTERNAL"}
	if err := n.Validate(); err == nil {
		t.Error("Validate must reject EXTERNAL without TLS")
	}
}
