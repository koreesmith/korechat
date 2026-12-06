// Package secrets seals small values (such as the directory lookup password)
// so they can be kept in the database. It uses AES-256-GCM with a key that
// lives only in the server's environment (SETTINGS_KEY), so a copy of the
// database alone does not reveal them.
package secrets

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// prefix tags sealed values and their version, so the format can change later.
const prefix = "v1:"

// ErrNoKey is returned when a value is sealed or opened without a key.
var ErrNoKey = errors.New("no SETTINGS_KEY is set")

// Box seals and opens values with one key. The zero value and nil have no key.
type Box struct{ aead cipher.AEAD }

// ParseKey reads a 32 byte key written as 64 hex characters or as base64.
func ParseKey(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	if len(s) == 64 {
		if b, err := hex.DecodeString(s); err == nil {
			return b, nil
		}
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if b, err := enc.DecodeString(s); err == nil && len(b) == 32 {
			return b, nil
		}
	}
	return nil, fmt.Errorf("SETTINGS_KEY must be 32 random bytes written as 64 hex characters or as base64 (for example: openssl rand -hex 32)")
}

// New builds a Box from SETTINGS_KEY text. An empty key gives a Box that
// reports ErrNoKey, so callers can say how to turn the feature on.
func New(key string) (*Box, error) {
	if strings.TrimSpace(key) == "" {
		return &Box{}, nil
	}
	raw, err := ParseKey(key)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(raw)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Box{aead: aead}, nil
}

// Enabled reports whether a key is set.
func (b *Box) Enabled() bool { return b != nil && b.aead != nil }

// Seal encrypts plain. The result is text safe to store. Each call uses a
// fresh random nonce, so equal inputs give different outputs. context is
// bound in, so a value sealed for one purpose cannot be moved to another.
func (b *Box) Seal(plain, context string) (string, error) {
	if !b.Enabled() {
		return "", ErrNoKey
	}
	nonce := make([]byte, b.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	out := b.aead.Seal(nonce, nonce, []byte(plain), []byte(context))
	return prefix + base64.RawStdEncoding.EncodeToString(out), nil
}

// Open reverses Seal. It fails if the value was changed, sealed with another
// key, or sealed for another context.
func (b *Box) Open(sealed, context string) (string, error) {
	if !b.Enabled() {
		return "", ErrNoKey
	}
	if !strings.HasPrefix(sealed, prefix) {
		return "", errors.New("not a sealed value")
	}
	raw, err := base64.RawStdEncoding.DecodeString(strings.TrimPrefix(sealed, prefix))
	if err != nil || len(raw) < b.aead.NonceSize()+b.aead.Overhead() {
		return "", errors.New("sealed value is damaged")
	}
	n := b.aead.NonceSize()
	plain, err := b.aead.Open(nil, raw[:n], raw[n:], []byte(context))
	if err != nil {
		return "", errors.New("could not open the sealed value (wrong key, or it was changed)")
	}
	return string(plain), nil
}
