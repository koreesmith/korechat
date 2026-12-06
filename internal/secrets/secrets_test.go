package secrets

import (
	"strings"
	"testing"
)

const hexKey = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

func TestSealAndOpenRoundTrip(t *testing.T) {
	b, err := New(hexKey)
	if err != nil || !b.Enabled() {
		t.Fatalf("New: %v enabled=%v", err, b.Enabled())
	}
	for _, plain := range []string{"s3cret", "", "pässwörd with spaces", strings.Repeat("x", 5000)} {
		sealed, err := b.Seal(plain, "ldap")
		if err != nil {
			t.Fatal(err)
		}
		if plain != "" && strings.Contains(sealed, plain) {
			t.Errorf("the sealed text contains the secret: %q", sealed)
		}
		got, err := b.Open(sealed, "ldap")
		if err != nil || got != plain {
			t.Errorf("round trip of %q gave %q, %v", plain[:min(len(plain), 10)], got[:min(len(got), 10)], err)
		}
	}
}

func TestSealingTwiceGivesDifferentText(t *testing.T) {
	b, _ := New(hexKey)
	a, _ := b.Seal("same", "ldap")
	c, _ := b.Seal("same", "ldap")
	if a == c {
		t.Error("equal inputs sealed to equal outputs: the nonce is not fresh")
	}
}

func TestOpenRefusesChangedWrongKeyAndWrongPurpose(t *testing.T) {
	b, _ := New(hexKey)
	sealed, _ := b.Seal("pw", "ldap")

	other, _ := New(strings.Repeat("ab", 32))
	if _, err := other.Open(sealed, "ldap"); err == nil {
		t.Error("opened with a different key")
	}
	if _, err := b.Open(sealed, "something-else"); err == nil {
		t.Error("opened for a different purpose")
	}
	tampered := sealed[:len(sealed)-3] + "AAA"
	if tampered == sealed {
		tampered = sealed[:len(sealed)-3] + "BBB"
	}
	if _, err := b.Open(tampered, "ldap"); err == nil {
		t.Error("opened a changed value")
	}
	for _, bad := range []string{"", "plain", "v1:", "v1:!!!", "v2:" + sealed[3:]} {
		if _, err := b.Open(bad, "ldap"); err == nil {
			t.Errorf("opened %q", bad)
		}
	}
}

func TestWithoutAKeyNothingIsSealed(t *testing.T) {
	b, err := New("  ")
	if err != nil || b.Enabled() {
		t.Fatalf("blank key: %v enabled=%v", err, b.Enabled())
	}
	if _, err := b.Seal("x", "ldap"); err != ErrNoKey {
		t.Errorf("Seal without a key = %v", err)
	}
	if _, err := b.Open("v1:abc", "ldap"); err != ErrNoKey {
		t.Errorf("Open without a key = %v", err)
	}
	var nilBox *Box
	if nilBox.Enabled() {
		t.Error("a nil box claims to be enabled")
	}
}

func TestKeyFormats(t *testing.T) {
	good := []string{hexKey, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}
	for _, k := range good {
		if _, err := New(k); err != nil {
			t.Errorf("rejected a good key %q: %v", k, err)
		}
	}
	for _, k := range []string{"short", strings.Repeat("z", 64), "AAECAwQ=", hexKey + "00"} {
		if _, err := New(k); err == nil {
			t.Errorf("accepted a bad key %q", k)
		}
	}
}
