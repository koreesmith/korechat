package passkey

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/koree/korechat/internal/passkey/passkeytest"
	"github.com/koree/korechat/internal/store"
)

const site = "https://chat.example.org"

func TestRelyingPartyFromTheSiteAddress(t *testing.T) {
	for _, c := range []struct{ in, id, origin string }{
		{"https://chat.example.org", "chat.example.org", "https://chat.example.org"},
		{"https://chat.example.org/", "chat.example.org", "https://chat.example.org"},
		{"https://chat.example.org:8443", "chat.example.org", "https://chat.example.org:8443"},
		{"http://localhost:8080", "localhost", "http://localhost:8080"},
		{"http://localhost", "localhost", "http://localhost"},
	} {
		id, origin, err := RelyingParty(c.in)
		if err != nil || id != c.id || origin != c.origin {
			t.Errorf("RelyingParty(%q) = %q, %q, %v", c.in, id, origin, err)
		}
	}
	for _, bad := range []string{"", "chat.example.org", "http://chat.example.org", "http://127.0.0.1:8080", "https://10.0.0.5",
		"https://[::1]", "https://chat.example.org/app", "https://u:p@chat.example.org", "https://chat.example.org?x=1", "ftp://chat.example.org"} {
		if _, _, err := RelyingParty(bad); err == nil {
			t.Errorf("RelyingParty(%q) was accepted", bad)
		}
	}
}

type world struct {
	t     *testing.T
	svc   *Service
	now   time.Time
	alice *User
	bob   *User
	// stored passkeys by credential id, as the database would hold them
	stored map[string]*store.Passkey
}

func newWorld(t *testing.T) *world {
	svc, err := New("KoreChat", site)
	if err != nil {
		t.Fatal(err)
	}
	w := &world{t: t, svc: svc, now: time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC), stored: map[string]*store.Passkey{},
		alice: &User{ID: "u-alice", Name: "alice", DisplayName: "Alice"}, bob: &User{ID: "u-bob", Name: "bob", DisplayName: "Bob"}}
	svc.SetClock(func() time.Time { return w.now })
	return w
}

func (w *world) lookup(rawID, handle []byte) (*User, error) {
	p, ok := w.stored[string(rawID)]
	if !ok {
		return nil, errors.New("unknown credential")
	}
	u := &User{ID: p.UserID, Name: p.UserID, Credentials: []webauthn.Credential{Credential(p)}}
	return u, nil
}

func challengeOf(t *testing.T, v interface{}) string {
	b, _ := json.Marshal(v)
	var out struct {
		PublicKey struct {
			Challenge string `json:"challenge"`
		} `json:"publicKey"`
	}
	if err := json.Unmarshal(b, &out); err != nil || out.PublicKey.Challenge == "" {
		t.Fatalf("no challenge in %s", b)
	}
	return out.PublicKey.Challenge
}

// register adds a passkey for u made by key, as the database would store it.
func (w *world) register(u *User, key *passkeytest.SoftKey) {
	w.t.Helper()
	creation, err := w.svc.BeginRegistration(u)
	if err != nil {
		w.t.Fatal(err)
	}
	cred, err := w.svc.FinishRegistration(u, key.Create(challengeOf(w.t, creation), nil))
	if err != nil {
		w.t.Fatalf("registration: %v", err)
	}
	w.stored[string(cred.ID)] = &store.Passkey{ID: "pk-" + u.ID, UserID: u.ID, CredentialID: cred.ID, PublicKey: cred.PublicKey,
		SignCount: cred.Authenticator.SignCount, AAGUID: cred.Authenticator.AAGUID}
}

func (w *world) signIn(key *passkeytest.SoftKey, mutate func(a []byte, cd *[]byte)) (*User, *webauthn.Credential, error) {
	w.t.Helper()
	id, assertion, err := w.svc.BeginLogin()
	if err != nil {
		w.t.Fatal(err)
	}
	return w.svc.FinishLogin(id, key.Assert(challengeOf(w.t, assertion), nil, mutate), w.lookup)
}

func TestRegisterThenSignInWithoutTypingAName(t *testing.T) {
	w := newWorld(t)
	key := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	w.register(w.alice, key)

	key.Counter = 1
	who, cred, err := w.signIn(key, nil)
	if err != nil {
		t.Fatalf("sign-in: %v", err)
	}
	if who.ID != w.alice.ID {
		t.Errorf("signed in as %q, want alice", who.ID)
	}
	if cred.Authenticator.SignCount != 1 || cred.Authenticator.CloneWarning {
		t.Errorf("counter %d clone warning %v", cred.Authenticator.SignCount, cred.Authenticator.CloneWarning)
	}
}

func TestAskingForUserVerificationAndADiscoverableCredential(t *testing.T) {
	w := newWorld(t)
	creation, err := w.svc.BeginRegistration(w.alice)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(creation)
	s := string(b)
	for _, want := range []string{`"residentKey":"required"`, `"userVerification":"required"`, `"attestation":"none"`, `"id":"chat.example.org"`} {
		if !strings.Contains(s, want) {
			t.Errorf("registration options lack %s: %s", want, s)
		}
	}
	_, assertion, err := w.svc.BeginLogin()
	if err != nil {
		t.Fatal(err)
	}
	b, _ = json.Marshal(assertion)
	if !strings.Contains(string(b), `"userVerification":"required"`) || strings.Contains(string(b), `"allowCredentials":[{`) {
		t.Errorf("sign-in options: %s", b)
	}
}

func TestSignInRefusesAnythingForged(t *testing.T) {
	w := newWorld(t)
	key := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	w.register(w.alice, key)
	key.Counter = 1

	other := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	cases := []struct {
		name string
		do   func() error
	}{
		{"another site's origin", func() error { k := *key; k.Origin = "https://evil.example.net"; _, _, e := w.signIn(&k, nil); return e }},
		{"a look-alike origin", func() error {
			k := *key
			k.Origin = "https://chat.example.org.evil.net"
			_, _, e := w.signIn(&k, nil)
			return e
		}},
		{"another site's id in the signed data", func() error { k := *key; k.RPID = "evil.example.net"; _, _, e := w.signIn(&k, nil); return e }},
		{"no user verification", func() error { k := *key; k.UV = false; _, _, e := w.signIn(&k, nil); return e }},
		{"no user presence", func() error { k := *key; k.UP = false; _, _, e := w.signIn(&k, nil); return e }},
		{"a creation answer used to sign in", func() error {
			_, _, e := w.signIn(key, func(a []byte, cd *[]byte) { *cd = passkeytest.ClientData("webauthn.create", "x", site) })
			return e
		}},
		{"a different challenge", func() error {
			_, _, e := w.signIn(key, func(a []byte, cd *[]byte) {
				*cd = passkeytest.ClientData("webauthn.get", passkeytest.B64.EncodeToString([]byte("not the one")), site)
			})
			return e
		}},
		{"a signature from another key", func() error {
			id, assertion, _ := w.svc.BeginLogin()
			_, _, e := w.svc.FinishLogin(id, key.Assert(challengeOf(t, assertion), other.Priv, nil), w.lookup)
			return e
		}},
		{"a credential nobody registered", func() error { _, _, e := w.signIn(other, nil); return e }},
		{"someone else's user handle", func() error { k := *key; k.Handle = []byte(w.bob.ID); _, _, e := w.signIn(&k, nil); return e }},
	}
	for _, c := range cases {
		err := c.do()
		if err == nil {
			t.Errorf("%s was accepted", c.name)
		}
		t.Logf("%-42s -> %v", c.name, err)
	}
	// And after all that the real thing still works.
	if _, _, err := w.signIn(key, nil); err != nil {
		t.Errorf("a good sign-in failed afterwards: %v", err)
	}
}

func TestACeremonyWorksOnceAndExpires(t *testing.T) {
	w := newWorld(t)
	key := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	w.register(w.alice, key)
	key.Counter = 1

	id, assertion, _ := w.svc.BeginLogin()
	good := key.Assert(challengeOf(t, assertion), nil, nil)
	if _, _, err := w.svc.FinishLogin(id, good, w.lookup); err != nil {
		t.Fatalf("first use: %v", err)
	}
	// The same answer again (a replay) is refused: the ceremony is gone.
	key.Counter = 2
	replay := key.Assert(challengeOf(t, assertion), nil, nil)
	if _, _, err := w.svc.FinishLogin(id, replay, w.lookup); !errors.Is(err, ErrNoCeremony) {
		t.Errorf("replay: %v, want ErrNoCeremony", err)
	}
	// A refused answer also uses the ceremony up.
	id, assertion, _ = w.svc.BeginLogin()
	bad := passkeytest.New(t, "chat.example.org", site, nil)
	if _, _, err := w.svc.FinishLogin(id, bad.Assert(challengeOf(t, assertion), nil, nil), w.lookup); err == nil {
		t.Fatal("forged answer accepted")
	}
	key.Counter = 3
	if _, _, err := w.svc.FinishLogin(id, key.Assert(challengeOf(t, assertion), nil, nil), w.lookup); !errors.Is(err, ErrNoCeremony) {
		t.Errorf("a retry after a failure: %v, want ErrNoCeremony", err)
	}
	// An unknown id, and an expired one.
	if _, _, err := w.svc.FinishLogin("made-up", good, w.lookup); !errors.Is(err, ErrNoCeremony) {
		t.Errorf("unknown ceremony: %v", err)
	}
	id, assertion, _ = w.svc.BeginLogin()
	key.Counter = 4
	late := key.Assert(challengeOf(t, assertion), nil, nil)
	w.now = w.now.Add(CeremonyTTL + time.Second)
	if _, _, err := w.svc.FinishLogin(id, late, w.lookup); !errors.Is(err, ErrNoCeremony) {
		t.Errorf("expired ceremony: %v", err)
	}
}

func TestACopiedDeviceIsNoticed(t *testing.T) {
	w := newWorld(t)
	key := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	w.register(w.alice, key)
	key.Counter = 5
	_, cred, err := w.signIn(key, nil)
	if err != nil || cred.Authenticator.CloneWarning {
		t.Fatalf("first: %v %+v", err, cred)
	}
	w.stored[string(key.CredID)].SignCount = cred.Authenticator.SignCount
	// The counter goes backwards: another copy of the key is in use.
	key.Counter = 3
	_, cred, err = w.signIn(key, nil)
	if err != nil {
		t.Fatalf("the library refuses outright: %v", err)
	}
	if !cred.Authenticator.CloneWarning {
		t.Error("a counter that went backwards raised no warning")
	}
	// Devices that always report 0 are fine.
	z := passkeytest.New(t, "chat.example.org", site, []byte(w.bob.ID))
	w.register(w.bob, z)
	if _, cred, err := w.signIn(z, nil); err != nil || cred.Authenticator.CloneWarning {
		t.Errorf("a device that reports 0: %v %+v", err, cred)
	}
}

func TestRegistrationIsForTheSamePersonWhoStartedIt(t *testing.T) {
	w := newWorld(t)
	creation, _ := w.svc.BeginRegistration(w.alice)
	key := passkeytest.New(t, "chat.example.org", site, []byte(w.bob.ID))
	// Bob cannot finish Alice's ceremony.
	if _, err := w.svc.FinishRegistration(w.bob, key.Create(challengeOf(t, creation), nil)); !errors.Is(err, ErrNoCeremony) {
		t.Errorf("bob finished alice's registration: %v", err)
	}
	// Alice's is still there, and used up by one finish.
	k2 := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	if _, err := w.svc.FinishRegistration(w.alice, k2.Create(challengeOf(t, creation), nil)); err != nil {
		t.Errorf("alice's own: %v", err)
	}
	if _, err := w.svc.FinishRegistration(w.alice, k2.Create(challengeOf(t, creation), nil)); !errors.Is(err, ErrNoCeremony) {
		t.Errorf("a second finish: %v", err)
	}
}

func TestRegistrationRefusesForgedAnswers(t *testing.T) {
	w := newWorld(t)
	for name, mod := range map[string]func(k *passkeytest.SoftKey){
		"another origin":       func(k *passkeytest.SoftKey) { k.Origin = "https://evil.example.net" },
		"another site's id":    func(k *passkeytest.SoftKey) { k.RPID = "evil.example.net" },
		"no user verification": func(k *passkeytest.SoftKey) { k.UV = false },
	} {
		creation, _ := w.svc.BeginRegistration(w.alice)
		k := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
		mod(k)
		if _, err := w.svc.FinishRegistration(w.alice, k.Create(challengeOf(t, creation), nil)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	creation, _ := w.svc.BeginRegistration(w.alice)
	k := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	if _, err := w.svc.FinishRegistration(w.alice, k.Create(challengeOf(t, creation), func(a []byte, cd *[]byte) {
		*cd = passkeytest.ClientData("webauthn.get", challengeOf(t, creation), site) // wrong ceremony type
	})); err == nil {
		t.Error("a sign-in answer was accepted as a registration")
	}
	creation, _ = w.svc.BeginRegistration(w.alice)
	if _, err := w.svc.FinishRegistration(w.alice, k.Create(passkeytest.B64.EncodeToString([]byte("another challenge")), nil)); err == nil {
		t.Error("a wrong challenge was accepted")
	}
	_ = creation
	// Garbage in the body.
	w.svc.BeginRegistration(w.alice)
	if _, err := w.svc.FinishRegistration(w.alice, httptest.NewRequest("POST", "/", strings.NewReader("{not json"))); err == nil {
		t.Error("garbage accepted")
	}
}

func TestAlreadyRegisteredDevicesAreExcluded(t *testing.T) {
	w := newWorld(t)
	key := passkeytest.New(t, "chat.example.org", site, []byte(w.alice.ID))
	w.register(w.alice, key)
	w.alice.Credentials = []webauthn.Credential{Credential(w.stored[string(key.CredID)])}
	creation, err := w.svc.BeginRegistration(w.alice)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(creation)
	if !strings.Contains(string(b), passkeytest.B64.EncodeToString(key.CredID)) {
		t.Errorf("the existing passkey is not in the exclude list: %s", b)
	}
}

func TestWaitingCeremoniesAreBounded(t *testing.T) {
	w := newWorld(t)
	var err error
	n := 0
	for ; n < maxCeremonies+10; n++ {
		if _, _, err = w.svc.BeginLogin(); err != nil {
			break
		}
	}
	if !errors.Is(err, ErrBusy) || n != maxCeremonies {
		t.Fatalf("stopped at %d with %v, want ErrBusy at %d", n, err, maxCeremonies)
	}
	// When they expire the room comes back.
	w.now = w.now.Add(CeremonyTTL + time.Second)
	if _, _, err := w.svc.BeginLogin(); err != nil {
		t.Errorf("after expiry: %v", err)
	}
}
