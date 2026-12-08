package push

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/hkdf"

	"github.com/koree/korechat/internal/store"
)

// fakeBrowser is a push subscription with its own keys, so a test can open
// what the server sent exactly as a browser would (RFC 8291).
type fakeBrowser struct {
	priv *ecdh.PrivateKey
	auth []byte
}

func newBrowser(t *testing.T) *fakeBrowser {
	t.Helper()
	k, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	a := make([]byte, 16)
	rand.Read(a)
	return &fakeBrowser{priv: k, auth: a}
}

func (b *fakeBrowser) p256dh() string {
	return base64.RawURLEncoding.EncodeToString(b.priv.PublicKey().Bytes())
}
func (b *fakeBrowser) authKey() string { return base64.RawURLEncoding.EncodeToString(b.auth) }

// open decrypts an aes128gcm push body.
func (b *fakeBrowser) open(t *testing.T, body []byte) []byte {
	t.Helper()
	if len(body) < 21+65+16 {
		t.Fatalf("body too short: %d", len(body))
	}
	salt := body[:16]
	idLen := int(body[20])
	asPub := body[21 : 21+idLen]
	ct := body[21+idLen:]
	pub, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		t.Fatal(err)
	}
	secret, err := b.priv.ECDH(pub)
	if err != nil {
		t.Fatal(err)
	}
	keyInfo := append(append([]byte("WebPush: info\x00"), b.priv.PublicKey().Bytes()...), asPub...)
	ikm := make([]byte, 32)
	io.ReadFull(hkdf.New(sha256.New, secret, b.auth, keyInfo), ikm)
	cek := make([]byte, 16)
	io.ReadFull(hkdf.New(sha256.New, ikm, salt, []byte("Content-Encoding: aes128gcm\x00")), cek)
	nonce := make([]byte, 12)
	io.ReadFull(hkdf.New(sha256.New, ikm, salt, []byte("Content-Encoding: nonce\x00")), nonce)
	blk, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(blk)
	plain, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		t.Fatalf("the payload does not open with this device's keys: %v", err)
	}
	i := len(plain) - 1
	for i >= 0 && plain[i] == 0 {
		i--
	}
	if i < 0 || plain[i] != 2 {
		t.Fatalf("bad padding delimiter")
	}
	return plain[:i]
}

// fakePushService stands in for a browser's push service.
type fakePushService struct {
	*httptest.Server
	mu     sync.Mutex
	got    []pushed
	status map[string]int // path -> status to answer with (default 201)
}

type pushed struct {
	path    string
	body    []byte
	auth    string
	ttl     string
	urgency string
}

func newFakePushService(t *testing.T) *fakePushService {
	f := &fakePushService{status: map[string]int{}}
	f.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.got = append(f.got, pushed{r.URL.Path, b, r.Header.Get("Authorization"), r.Header.Get("TTL"), r.Header.Get("Urgency")})
		code := f.status[r.URL.Path]
		f.mu.Unlock()
		if code == 0 {
			code = http.StatusCreated
		}
		w.WriteHeader(code)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakePushService) pushes() []pushed {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]pushed(nil), f.got...)
}

func (f *fakePushService) endpoint(name string) string { return f.URL + "/push/" + name }

// verifyVAPID checks the Authorization header is a valid VAPID signature by
// the server's key, for the push service the request went to.
func verifyVAPID(t *testing.T, header string, k *Keys, wantAud string) {
	t.Helper()
	if !strings.HasPrefix(header, "vapid ") {
		t.Fatalf("Authorization %q is not a VAPID header", header)
	}
	var tok, key string
	for _, part := range strings.Split(strings.TrimPrefix(header, "vapid "), ",") {
		part = strings.TrimSpace(part)
		if strings.HasPrefix(part, "t=") {
			tok = strings.TrimPrefix(part, "t=")
		}
		if strings.HasPrefix(part, "k=") {
			key = strings.TrimPrefix(part, "k=")
		}
	}
	if key != k.Public {
		t.Errorf("k=%s, want the server's public key", key)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(k.Public)
	x, y := new(big.Int).SetBytes(raw[1:33]), new(big.Int).SetBytes(raw[33:65])
	pub := &ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}
	claims := jwt.MapClaims{}
	if _, err := jwt.ParseWithClaims(tok, claims, func(*jwt.Token) (interface{}, error) { return pub, nil }, jwt.WithValidMethods([]string{"ES256"})); err != nil {
		t.Errorf("the VAPID token does not verify: %v", err)
	}
	if aud, _ := claims["aud"].(string); aud != wantAud {
		t.Errorf("aud = %q, want %q", aud, wantAud)
	}
	if sub, _ := claims["sub"].(string); !strings.HasPrefix(sub, "mailto:") && !strings.HasPrefix(sub, "https:") {
		t.Errorf("sub = %q", sub)
	}
}

// memStore is the service's database, in memory.
type memStore struct {
	mu       sync.Mutex
	subs     map[string][]*store.PushSub
	failures map[int64]int
	deleted  []int64
	own      map[string]string // a person's saved settings
}

func (m *memStore) UserPushSubs(u string) ([]*store.PushSub, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]*store.PushSub(nil), m.subs[u]...), nil
}
func (m *memStore) UserNotifyPrefs(u string) (string, time.Time, bool, error) {
	v, ok := m.own[u]
	return v, time.Time{}, ok, nil
}

func (m *memStore) DeletePushSubID(id int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.deleted = append(m.deleted, id)
	for u, list := range m.subs {
		out := list[:0:0]
		for _, s := range list {
			if s.ID != id {
				out = append(out, s)
			}
		}
		m.subs[u] = out
	}
	return nil
}
func (m *memStore) PushSent(id int64, ok bool) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ok {
		m.failures[id] = 0
	} else {
		m.failures[id]++
	}
	return m.failures[id], nil
}

func decode(t *testing.T, b []byte) Payload {
	t.Helper()
	var p Payload
	if err := json.Unmarshal(b, &p); err != nil {
		t.Fatalf("payload %q: %v", b, err)
	}
	return p
}

var _ = fmt.Sprint
