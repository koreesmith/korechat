// Package passkeytest is a software authenticator for tests: it builds the
// same bytes a real device would, so checks can be tried with good answers
// and with forged ones. Nothing in the server imports it.
package passkeytest

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/fxamacker/cbor/v2"
)

// B64 is the encoding WebAuthn uses on the wire.
var B64 = base64.RawURLEncoding

// SoftKey is one software passkey. Change its fields to forge an answer.
type SoftKey struct {
	t       *testing.T
	Priv    *ecdsa.PrivateKey
	CredID  []byte
	RPID    string // the site id it signs for
	Origin  string // the origin it reports
	Counter uint32
	Handle  []byte // the user handle it returns when signing in
	UV, UP  bool   // user verification and presence flags it sets
}

// New makes a passkey for a site.
func New(t *testing.T, rpID, origin string, handle []byte) *SoftKey {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 32)
	rand.Read(id)
	return &SoftKey{t: t, Priv: priv, CredID: id, RPID: rpID, Origin: origin, Handle: handle, UV: true, UP: true}
}

func (k *SoftKey) flags(extra byte) byte {
	f := extra
	if k.UP {
		f |= 0x01
	}
	if k.UV {
		f |= 0x04
	}
	return f
}

func rpHash(rpID string) []byte { h := sha256.Sum256([]byte(rpID)); return h[:] }

func (k *SoftKey) coseKey() []byte {
	x := k.Priv.PublicKey.X.FillBytes(make([]byte, 32))
	y := k.Priv.PublicKey.Y.FillBytes(make([]byte, 32))
	b, err := cbor.Marshal(map[int]interface{}{1: 2, 3: -7, -1: 1, -2: x, -3: y})
	if err != nil {
		k.t.Fatal(err)
	}
	return b
}

// ClientData is the clientDataJSON a browser would build.
func ClientData(typ, challenge, origin string) []byte {
	b, _ := json.Marshal(map[string]interface{}{"type": typ, "challenge": challenge, "origin": origin, "crossOrigin": false})
	return b
}

// Create answers a registration ceremony. mutate may change the bytes first.
func (k *SoftKey) Create(challenge string, mutate func(authData []byte, cd *[]byte)) *http.Request {
	var ad bytes.Buffer
	ad.Write(rpHash(k.RPID))
	ad.WriteByte(k.flags(0x40)) // AT: attested credential data follows
	binary.Write(&ad, binary.BigEndian, k.Counter)
	ad.Write(make([]byte, 16)) // aaguid
	binary.Write(&ad, binary.BigEndian, uint16(len(k.CredID)))
	ad.Write(k.CredID)
	ad.Write(k.coseKey())
	cd := ClientData("webauthn.create", challenge, k.Origin)
	authData := ad.Bytes()
	if mutate != nil {
		mutate(authData, &cd)
	}
	att, err := cbor.Marshal(map[string]interface{}{"fmt": "none", "attStmt": map[string]interface{}{}, "authData": authData})
	if err != nil {
		k.t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]interface{}{
		"id": B64.EncodeToString(k.CredID), "rawId": B64.EncodeToString(k.CredID), "type": "public-key",
		"response": map[string]string{"clientDataJSON": B64.EncodeToString(cd), "attestationObject": B64.EncodeToString(att)},
	})
	return httptest.NewRequest("POST", "/", bytes.NewReader(body))
}

// Assert answers a sign-in ceremony, signing with signWith (nil: its own key).
func (k *SoftKey) Assert(challenge string, signWith *ecdsa.PrivateKey, mutate func(authData []byte, cd *[]byte)) *http.Request {
	var ad bytes.Buffer
	ad.Write(rpHash(k.RPID))
	ad.WriteByte(k.flags(0))
	binary.Write(&ad, binary.BigEndian, k.Counter)
	cd := ClientData("webauthn.get", challenge, k.Origin)
	authData := ad.Bytes()
	if mutate != nil {
		mutate(authData, &cd)
	}
	h := sha256.Sum256(cd)
	digest := sha256.Sum256(append(append([]byte{}, authData...), h[:]...))
	if signWith == nil {
		signWith = k.Priv
	}
	sig, err := ecdsa.SignASN1(rand.Reader, signWith, digest[:])
	if err != nil {
		k.t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]interface{}{
		"id": B64.EncodeToString(k.CredID), "rawId": B64.EncodeToString(k.CredID), "type": "public-key",
		"response": map[string]string{
			"clientDataJSON": B64.EncodeToString(cd), "authenticatorData": B64.EncodeToString(authData),
			"signature": B64.EncodeToString(sig), "userHandle": B64.EncodeToString(k.Handle),
		},
	})
	return httptest.NewRequest("POST", "/", bytes.NewReader(body))
}
