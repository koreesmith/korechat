// Package passkey signs people in with WebAuthn passkeys. It wraps the
// protocol library with the rules KoreChat wants: the site's address comes
// from configuration (never from a request), every ceremony is single use and
// short lived, credentials are discoverable so no username is needed, and the
// person must be verified by their device (a PIN, a fingerprint, a face).
package passkey

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/koree/korechat/internal/store"
)

// CeremonyTTL is how long a person has to answer their device's prompt.
const CeremonyTTL = 5 * time.Minute

// maxCeremonies bounds how many unfinished ceremonies are held. The login
// start is open to anyone, so without a limit it could be used to fill memory.
const maxCeremonies = 5000

// ErrBusy is returned when too many sign-ins are waiting to finish.
var ErrBusy = errors.New("too many passkey requests are waiting; try again shortly")

// ErrNoCeremony is returned when the ceremony is unknown, already used or expired.
var ErrNoCeremony = errors.New("that passkey request is not valid any more")

// RelyingParty turns the site's public address into the relying party id (the
// host name) and the one origin that is accepted. https is required; http is
// accepted only for localhost, which browsers treat as secure for passkeys.
func RelyingParty(publicURL string) (id, origin string, err error) {
	u, perr := url.Parse(strings.TrimRight(strings.TrimSpace(publicURL), "/"))
	if perr != nil || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return "", "", fmt.Errorf("not an address with no path: %q", publicURL)
	}
	host := u.Hostname()
	switch {
	case u.Scheme == "https":
	case u.Scheme == "http" && host == "localhost":
	default:
		return "", "", fmt.Errorf("passkeys need https (http only for localhost): %q", publicURL)
	}
	if host == "" || net.ParseIP(host) != nil {
		return "", "", fmt.Errorf("passkeys need a host name, not an IP address: %q", publicURL)
	}
	return host, u.Scheme + "://" + u.Host, nil
}

// User is the person a ceremony is about.
type User struct {
	ID          string
	Name        string
	DisplayName string
	Credentials []webauthn.Credential
}

func (u *User) WebAuthnID() []byte                         { return []byte(u.ID) }
func (u *User) WebAuthnName() string                       { return u.Name }
func (u *User) WebAuthnDisplayName() string                { return u.DisplayName }
func (u *User) WebAuthnIcon() string                       { return "" }
func (u *User) WebAuthnCredentials() []webauthn.Credential { return u.Credentials }

// Credential converts a stored passkey to the library's form.
func Credential(p *store.Passkey) webauthn.Credential {
	tr := make([]protocol.AuthenticatorTransport, 0, len(p.Transports))
	for _, t := range p.Transports {
		tr = append(tr, protocol.AuthenticatorTransport(t))
	}
	return webauthn.Credential{
		ID: p.CredentialID, PublicKey: p.PublicKey, AttestationType: "none", Transport: tr,
		Flags:         webauthn.CredentialFlags{UserPresent: true, UserVerified: true, BackupEligible: p.BackupEligible, BackupState: p.BackupState},
		Authenticator: webauthn.Authenticator{AAGUID: p.AAGUID, SignCount: p.SignCount},
	}
}

type ceremony struct {
	session webauthn.SessionData
	userID  string // registration only: whose ceremony it is
	expires time.Time
}

// Service runs registration and sign-in ceremonies.
type Service struct {
	wa  *webauthn.WebAuthn
	now func() time.Time

	mu    sync.Mutex
	login map[string]*ceremony // by random id
	reg   map[string]*ceremony // by user id: one pending registration per person
}

// New creates the service for a site address such as https://chat.example.org.
func New(displayName, publicURL string) (*Service, error) {
	id, origin, err := RelyingParty(publicURL)
	if err != nil {
		return nil, err
	}
	wa, err := webauthn.New(&webauthn.Config{
		RPDisplayName:         displayName,
		RPID:                  id,
		RPOrigins:             []string{origin},
		AttestationPreference: protocol.PreferNoAttestation,
	})
	if err != nil {
		return nil, err
	}
	return &Service{wa: wa, now: time.Now, login: map[string]*ceremony{}, reg: map[string]*ceremony{}}, nil
}

// SetClock replaces the clock (tests).
func (s *Service) SetClock(f func() time.Time) { s.now = f }

// RPID is the relying party id in use.
func (s *Service) RPID() string { return s.wa.Config.RPID }

func (s *Service) sweepLocked() {
	now := s.now()
	for k, c := range s.login {
		if now.After(c.expires) {
			delete(s.login, k)
		}
	}
	for k, c := range s.reg {
		if now.After(c.expires) {
			delete(s.reg, k)
		}
	}
}

func randomID() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// BeginRegistration starts adding a passkey for a person. Passkeys they
// already have are excluded so the same device is not registered twice.
func (s *Service) BeginRegistration(u *User) (*protocol.CredentialCreation, error) {
	exclude := make([]protocol.CredentialDescriptor, 0, len(u.Credentials))
	for _, c := range u.Credentials {
		exclude = append(exclude, c.Descriptor())
	}
	yes := true
	creation, session, err := s.wa.BeginRegistration(u,
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			RequireResidentKey: &yes,
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			UserVerification:   protocol.VerificationRequired,
		}),
		webauthn.WithConveyancePreference(protocol.PreferNoAttestation),
		webauthn.WithExclusions(exclude),
	)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
	if _, replacing := s.reg[u.ID]; !replacing && len(s.reg) >= maxCeremonies {
		return nil, ErrBusy
	}
	s.reg[u.ID] = &ceremony{session: *session, userID: u.ID, expires: s.now().Add(CeremonyTTL)}
	return creation, nil
}

// FinishRegistration checks the device's answer. The pending ceremony is
// used up whether or not the answer is good, so a challenge is never retried.
func (s *Service) FinishRegistration(u *User, r *http.Request) (*webauthn.Credential, error) {
	s.mu.Lock()
	c := s.reg[u.ID]
	delete(s.reg, u.ID)
	s.mu.Unlock()
	if c == nil || s.now().After(c.expires) || c.userID != u.ID {
		return nil, ErrNoCeremony
	}
	return s.wa.FinishRegistration(u, c.session, r)
}

// BeginLogin starts a sign-in that does not name anyone: the device offers the
// passkeys it holds for this site. It returns the id the page must send back.
func (s *Service) BeginLogin() (string, *protocol.CredentialAssertion, error) {
	assertion, session, err := s.wa.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		return "", nil, err
	}
	id, err := randomID()
	if err != nil {
		return "", nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
	if len(s.login) >= maxCeremonies {
		return "", nil, ErrBusy
	}
	s.login[id] = &ceremony{session: *session, expires: s.now().Add(CeremonyTTL)}
	return id, assertion, nil
}

// Lookup finds who owns a credential. rawID is the credential id the device
// used and handle is the user handle it returned (the person's id).
type Lookup func(rawID, handle []byte) (*User, error)

// FinishLogin checks the device's answer and returns who signed in and the
// credential as updated by the check (counter, flags). The ceremony is used up
// whatever the outcome.
func (s *Service) FinishLogin(id string, r *http.Request, lookup Lookup) (*User, *webauthn.Credential, error) {
	s.mu.Lock()
	c := s.login[id]
	delete(s.login, id)
	s.mu.Unlock()
	if c == nil || s.now().After(c.expires) {
		return nil, nil, ErrNoCeremony
	}
	var who *User
	cred, err := s.wa.FinishDiscoverableLogin(func(rawID, handle []byte) (webauthn.User, error) {
		u, err := lookup(rawID, handle)
		if err != nil {
			return nil, err
		}
		who = u
		return u, nil
	}, c.session, r)
	if err != nil {
		return nil, nil, err
	}
	return who, cred, nil
}
