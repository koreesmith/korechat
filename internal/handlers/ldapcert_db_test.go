package handlers

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"log"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/config"
)

// pastedCert makes a certificate and a private key the way an administrator
// would have them as text.
func pastedCert(t *testing.T, cn string) (certPEM, keyPEM string) {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{SerialNumber: big.NewInt(7), Subject: pkix.Name{CommonName: cn}, DNSNames: []string{cn},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(90 * 24 * time.Hour), IsCA: true, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &k.PublicKey, k)
	if err != nil {
		t.Fatal(err)
	}
	kd, _ := x509.MarshalPKCS8PrivateKey(k)
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: kd}))
}

func baseSettings(extra map[string]interface{}) map[string]interface{} {
	m := map[string]interface{}{"url": "ldaps://ldap.example.org:636", "user_base": "ou=people,dc=example,dc=org"}
	for k, v := range extra {
		m[k] = v
	}
	return m
}

func TestAPastedCertificateIsSavedShownAndUsed(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(log.Writer())
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	cert, _ := pastedCert(t, "ldap.example.org")

	code, view, raw := f.do("PUT", "/s", baseSettings(map[string]interface{}{"ca_cert": cert}), f.admin)
	if code != 200 {
		t.Fatalf("save = %d %s", code, raw)
	}
	infos, _ := view["ca_certs"].([]interface{})
	if len(infos) != 1 || infos[0].(map[string]interface{})["subject"] != "ldap.example.org" || infos[0].(map[string]interface{})["is_ca"] != true {
		t.Errorf("what the page shows about the certificate: %v", view["ca_certs"])
	}
	if strings.TrimSpace(view["ca_cert"].(string)) != strings.TrimSpace(cert) {
		t.Error("the saved certificate does not read back as pasted")
	}
	if got := f.made[len(f.made)-1]; strings.TrimSpace(got.CACertPEM) != strings.TrimSpace(cert) {
		t.Errorf("the directory client was built without the certificate: %q", got.CACertPEM)
	}
	if !strings.Contains(logs.String(), "ca_cert") || strings.Contains(logs.String(), "BEGIN CERTIFICATE") {
		t.Errorf("the log should name the change, not repeat it: %s", logs.String())
	}

	// It survives a reload from the database, and clearing it works.
	_, view, _ = f.do("GET", "/s", nil, f.admin)
	if len(view["ca_certs"].([]interface{})) != 1 {
		t.Errorf("after reading again: %v", view["ca_certs"])
	}
	code, view, raw = f.do("PUT", "/s", baseSettings(map[string]interface{}{"ca_cert": ""}), f.admin)
	if code != 200 || view["ca_cert"] != nil && view["ca_cert"] != "" || len(view["ca_certs"].([]interface{})) != 0 {
		t.Errorf("clearing: %d %s", code, raw)
	}
	if got := f.made[len(f.made)-1]; got.CACertPEM != "" {
		t.Errorf("the client still trusts a cleared certificate: %q", got.CACertPEM)
	}
}

func TestAPrivateKeyOrGarbageIsRefusedAndNeverStoredOrRepeated(t *testing.T) {
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(log.Writer())
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	cert, key := pastedCert(t, "ldap.example.org")
	keyBody := strings.Split(strings.TrimSpace(key), "\n")[1]

	for name, in := range map[string]string{
		"a private key": key, "a key after a certificate": cert + "\n" + key, "plain text": "trust me",
		"a damaged certificate": "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
		"far too much":          strings.Repeat("A", 40<<10),
	} {
		for _, path := range []struct{ method, p string }{{"PUT", "/s"}, {"POST", "/s/test"}} {
			code, _, raw := f.do(path.method, path.p, baseSettings(map[string]interface{}{"ca_cert": in}), f.admin)
			if code != 400 {
				t.Errorf("%s via %s %s = %d, want 400", name, path.method, path.p, code)
			}
			if strings.Contains(raw, keyBody) || strings.Contains(logs.String(), keyBody) {
				t.Errorf("%s: the key text came back or was logged", name)
			}
		}
	}
	if _, ok, _ := f.a.store.GetSetting(settingLDAP); ok {
		t.Error("something was saved although every paste was refused")
	}
	if f.a.DirectoryEnabled() {
		t.Error("directory sign-in switched on from a refused save")
	}
}

func TestTestingUsesThePastedCertificateWithoutSavingIt(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{}, settingsKeyHex)
	cert, _ := pastedCert(t, "ldap.example.org")
	code, _, raw := f.do("POST", "/s/test", baseSettings(map[string]interface{}{"ca_cert": cert}), f.admin)
	if code != 200 {
		t.Fatalf("test = %d %s", code, raw)
	}
	if got := f.made[len(f.made)-1]; strings.TrimSpace(got.CACertPEM) != strings.TrimSpace(cert) {
		t.Errorf("the test client was built without the pasted certificate")
	}
	if _, ok, _ := f.a.store.GetSetting(settingLDAP); ok {
		t.Error("testing saved the settings")
	}
	if f.a.DirectoryEnabled() {
		t.Error("testing switched directory sign-in on")
	}
}

func TestResettingForgetsAPastedCertificate(t *testing.T) {
	f := newSettingsFixture(t, config.LDAP{URL: "ldaps://env.example.org:636", UserBase: "ou=p,dc=x"}, settingsKeyHex)
	cert, _ := pastedCert(t, "ldap.example.org")
	if code, _, raw := f.do("PUT", "/s", baseSettings(map[string]interface{}{"ca_cert": cert}), f.admin); code != 200 {
		t.Fatalf("save = %d %s", code, raw)
	}
	if code, view, _ := f.do("DELETE", "/s", nil, f.admin); code != 200 || len(view["ca_certs"].([]interface{})) != 0 {
		t.Errorf("after reset: %d %v", code, view["ca_certs"])
	}
	if got := f.made[len(f.made)-1]; got.CACertPEM != "" {
		t.Error("the client still holds the certificate after a reset")
	}
}
