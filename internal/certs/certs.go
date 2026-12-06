// Package certs reads certificates an administrator pastes in, for trusting a
// directory that uses its own certificate authority. It is strict on purpose:
// only public certificates are accepted, and anything that looks like a private
// key is refused outright so a key is never stored or shown back.
package certs

import (
	"bytes"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"strings"
	"time"
)

const (
	// MaxPEM is the most text accepted. A certificate is about 1.5 KB.
	MaxPEM = 32 << 10
	// MaxCerts is the most certificates accepted at once (a chain is two or three).
	MaxCerts = 10
)

// Info is what is shown about a certificate: enough to see it is the right one.
type Info struct {
	Subject  string    `json:"subject"`
	Issuer   string    `json:"issuer"`
	NotAfter time.Time `json:"not_after"`
	IsCA     bool      `json:"is_ca"`
	Names    []string  `json:"names,omitempty"` // host names and addresses it is valid for
}

// Normalize makes pasted text uniform: Windows line ends become \n and the
// ends are trimmed.
func Normalize(s string) string {
	return strings.TrimSpace(strings.ReplaceAll(s, "\r\n", "\n"))
}

// Parse reads pasted PEM text into certificates. Empty text gives none and no
// error. It refuses private keys, anything that is not a certificate, text
// between the certificates, too much text, too many certificates, and a
// certificate that has already expired (it could never work).
func Parse(text string, now time.Time) ([]*x509.Certificate, error) {
	text = Normalize(text)
	if text == "" {
		return nil, nil
	}
	if len(text) > MaxPEM {
		return nil, fmt.Errorf("that is too much text for a certificate (%d KB at most)", MaxPEM>>10)
	}
	var out []*x509.Certificate
	rest := []byte(text)
	for {
		rest = bytes.TrimSpace(rest)
		if len(rest) == 0 {
			break
		}
		// pem.Decode skips any text before a block; stray text is refused instead.
		var block *pem.Block
		var next []byte
		if bytes.HasPrefix(rest, []byte("-----BEGIN ")) {
			block, next = pem.Decode(rest)
		}
		if block == nil {
			return nil, fmt.Errorf("could not read a certificate: it should start with -----BEGIN CERTIFICATE----- and end with -----END CERTIFICATE-----, with nothing else around it")
		}
		switch {
		case strings.Contains(block.Type, "PRIVATE KEY"):
			return nil, fmt.Errorf("that is a private key. Never paste a private key here; paste only the certificate (-----BEGIN CERTIFICATE-----)")
		case block.Type != "CERTIFICATE":
			return nil, fmt.Errorf("that is a %q, not a certificate (-----BEGIN CERTIFICATE-----)", strings.ToLower(block.Type))
		}
		c, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("that certificate is damaged: %v", err)
		}
		if now.After(c.NotAfter) {
			return nil, fmt.Errorf("the certificate for %s expired on %s, so it cannot be used", name(c), c.NotAfter.Format("2006-01-02"))
		}
		if len(out) == MaxCerts {
			return nil, fmt.Errorf("too many certificates (%d at most)", MaxCerts)
		}
		out = append(out, c)
		rest = next
	}
	return out, nil
}

func name(c *x509.Certificate) string {
	if c.Subject.CommonName != "" {
		return c.Subject.CommonName
	}
	return c.Subject.String()
}

// Describe summarises certificates for display.
func Describe(cs []*x509.Certificate) []Info {
	out := make([]Info, 0, len(cs))
	for _, c := range cs {
		var names []string
		names = append(names, c.DNSNames...)
		for _, ip := range c.IPAddresses {
			names = append(names, ip.String())
		}
		out = append(out, Info{Subject: name(c), Issuer: c.Issuer.CommonName, NotAfter: c.NotAfter, IsCA: c.IsCA, Names: names})
	}
	return out
}
