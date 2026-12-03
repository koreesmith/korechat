package bnc

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"hash"
	"strconv"
	"strings"
)

// scramClient implements the client side of SCRAM-SHA-256 (RFC 5802, 7677)
// without channel binding. Passwords are used as given; SASLprep is not
// applied, which only matters for passwords with non-ASCII characters.
type scramClient struct {
	user, pass string
	cnonce     string

	clientFirstBare string
	authMessage     string
	serverKey       []byte
}

func newSCRAMClient(user, pass string) (*scramClient, error) {
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	return &scramClient{user: user, pass: pass, cnonce: base64.RawStdEncoding.EncodeToString(b)}, nil
}

// saslName escapes a user name for a SCRAM message.
func saslName(s string) string {
	return strings.NewReplacer("=", "=3D", ",", "=2C").Replace(s)
}

// First returns the client-first message.
func (s *scramClient) First() string {
	s.clientFirstBare = "n=" + saslName(s.user) + ",r=" + s.cnonce
	return "n,," + s.clientFirstBare
}

// Final consumes the server-first message and returns the client-final one.
func (s *scramClient) Final(serverFirst string) (string, error) {
	attrs := parseSCRAMAttrs(serverFirst)
	nonce, salt64, iterS := attrs["r"], attrs["s"], attrs["i"]
	if attrs["m"] != "" {
		return "", errors.New("server requires an unsupported SCRAM extension")
	}
	if !strings.HasPrefix(nonce, s.cnonce) || len(nonce) == len(s.cnonce) {
		return "", errors.New("server nonce does not extend the client nonce")
	}
	salt, err := base64.StdEncoding.DecodeString(salt64)
	if err != nil || len(salt) == 0 {
		return "", errors.New("bad salt in server-first message")
	}
	iter, err := strconv.Atoi(iterS)
	if err != nil || iter < 1 || iter > 1_000_000 {
		return "", errors.New("bad iteration count in server-first message")
	}

	salted := pbkdf2SHA256([]byte(s.pass), salt, iter, sha256.Size)
	clientKey := hmacSHA256(salted, []byte("Client Key"))
	stored := sha256.Sum256(clientKey)
	finalNoProof := "c=biws,r=" + nonce
	s.authMessage = s.clientFirstBare + "," + serverFirst + "," + finalNoProof
	sig := hmacSHA256(stored[:], []byte(s.authMessage))
	proof := make([]byte, len(clientKey))
	for i := range proof {
		proof[i] = clientKey[i] ^ sig[i]
	}
	s.serverKey = hmacSHA256(salted, []byte("Server Key"))
	return finalNoProof + ",p=" + base64.StdEncoding.EncodeToString(proof), nil
}

// Verify checks the server-final message, proving the server knows the
// password too.
func (s *scramClient) Verify(serverFinal string) error {
	attrs := parseSCRAMAttrs(serverFinal)
	if e := attrs["e"]; e != "" {
		return fmt.Errorf("server reported SCRAM error %q", e)
	}
	got, err := base64.StdEncoding.DecodeString(attrs["v"])
	if err != nil {
		return errors.New("bad server signature encoding")
	}
	want := hmacSHA256(s.serverKey, []byte(s.authMessage))
	if subtle.ConstantTimeCompare(got, want) != 1 {
		return errors.New("server signature mismatch")
	}
	return nil
}

func parseSCRAMAttrs(msg string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(msg, ",") {
		if len(part) >= 2 && part[1] == '=' {
			out[part[:1]] = part[2:]
		}
	}
	return out
}

func hmacSHA256(key, msg []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(msg)
	return m.Sum(nil)
}

// pbkdf2SHA256 is PBKDF2 (RFC 2898) with HMAC-SHA-256. It is written out here
// because the standard library only gained one in Go 1.24.
func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	prf := hmac.New(func() hash.Hash { return sha256.New() }, password)
	hLen := prf.Size()
	blocks := (keyLen + hLen - 1) / hLen
	var out []byte
	buf := make([]byte, 4)
	for b := 1; b <= blocks; b++ {
		prf.Reset()
		prf.Write(salt)
		binary.BigEndian.PutUint32(buf, uint32(b))
		prf.Write(buf)
		u := prf.Sum(nil)
		t := append([]byte(nil), u...)
		for i := 1; i < iter; i++ {
			prf.Reset()
			prf.Write(u)
			u = prf.Sum(u[:0])
			for j := range t {
				t[j] ^= u[j]
			}
		}
		out = append(out, t...)
	}
	return out[:keyLen]
}
