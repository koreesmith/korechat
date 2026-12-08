package push

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"

	"github.com/koree/korechat/internal/bnc"
	"github.com/koree/korechat/internal/store"
)

// Store is what the service needs from the database.
type Store interface {
	UserPushSubs(userID string) ([]*store.PushSub, error)
	DeletePushSubID(id int64) error
	PushSent(id int64, ok bool) (int, error)
	// UserNotifyPrefs is the person's own saved settings; found is false when
	// they have none, and each device's copy is used instead.
	UserNotifyPrefs(userID string) (prefs string, updated time.Time, found bool, err error)
}

// Disabled says whether an account is switched off or gone, so it gets nothing.
type Disabled func(userID string) bool

// HTTPClient is what sends the request; tests give it a fake push service.
type HTTPClient = webpush.HTTPClient

const (
	maxFailures    = 10               // consecutive failures before a device is dropped
	minInterval    = 10 * time.Second // per device and window; later ones are collapsed by the tag
	sendTimeout    = 15 * time.Second
	maxPayloadText = 120
)

// Service sends pushes.
type Service struct {
	db       Store
	keys     *Keys
	client   HTTPClient
	subject  string
	disabled Disabled
	now      func() time.Time

	mu   sync.Mutex
	last map[string]time.Time // "subID|window" -> last push, for pacing
	sem  chan struct{}        // bounds sends in flight
}

// New makes a service. subject is the contact the push services may use
// (a mailto: or https: address); client should refuse private addresses.
func New(db Store, keys *Keys, client HTTPClient, subject string, disabled Disabled) *Service {
	return &Service{db: db, keys: keys, client: client, subject: subject, disabled: disabled, now: time.Now,
		last: map[string]time.Time{}, sem: make(chan struct{}, 16)}
}

// PublicKey is what the page needs to subscribe.
func (s *Service) PublicKey() string { return s.keys.Public }

// Payload is what the service worker receives. It is encrypted for the
// device, so the push service only sees that something was sent.
type Payload struct {
	Title  string `json:"title"`
	Body   string `json:"body"`
	Tag    string `json:"tag"`
	NetID  string `json:"net,omitempty"`
	Window string `json:"window,omitempty"`
	Kind   string `json:"kind"`
}

// Handle is the bouncer's callback for a message nobody was attached to see.
// It returns at once; sending happens in the background.
func (s *Service) Handle(ev bnc.PushEvent) {
	go s.deliverEvent(ev)
}

func (s *Service) deliverEvent(ev bnc.PushEvent) {
	if s.disabled != nil && s.disabled(ev.UserID) {
		return
	}
	subs, err := s.db.UserPushSubs(ev.UserID)
	if err != nil || len(subs) == 0 {
		return
	}
	now := s.now()
	own := s.ownPrefs(ev.UserID)
	for _, sub := range subs {
		prefs := prefsFor(sub, own)
		if !prefs.Wants(ev.NetworkID, ev.Window, ev.DM, ev.Mention, ev.Text, now) {
			continue
		}
		if !s.pace(sub.ID, ev.NetworkID+"::"+ev.Window, now) {
			continue
		}
		s.send(sub, eventPayload(ev, sub.IncludeText))
	}
}

// ownPrefs is the person's saved settings, or nil when they have none.
func (s *Service) ownPrefs(userID string) *Prefs {
	raw, _, found, err := s.db.UserNotifyPrefs(userID)
	if err != nil || !found {
		return nil
	}
	p := ParsePrefs(raw)
	return &p
}

// prefsFor: the person's own settings when they have saved any, so every
// device follows the same rules; otherwise what the device sent. The device's
// time zone is kept, because quiet hours are read in it.
func prefsFor(sub *store.PushSub, own *Prefs) Prefs {
	dev := ParsePrefs(sub.Prefs)
	if own == nil {
		return dev
	}
	p := *own
	if p.TZ == "" {
		p.TZ = dev.TZ
	}
	return p
}

func eventPayload(ev bnc.PushEvent, withText bool) Payload {
	p := Payload{Tag: "kc-" + ev.NetworkID + "-" + strings.ToLower(ev.Window), NetID: ev.NetworkID, Window: ev.Window}
	if ev.DM {
		p.Kind, p.Title, p.Body = "dm", ev.Nick, "Sent you a direct message"
	} else {
		p.Kind, p.Title, p.Body = "mention", ev.Window, ev.Nick+" mentioned you"
		if !ev.Mention {
			p.Body = ev.Nick + " used a word you listen for"
		}
	}
	if withText {
		p.Body = clipText(ev.Text)
		if !ev.DM {
			p.Body = ev.Nick + ": " + p.Body
		}
	}
	return p
}

func clipText(t string) string {
	r := []rune(strings.Join(strings.Fields(t), " "))
	if len(r) > maxPayloadText {
		return string(r[:maxPayloadText]) + "…"
	}
	return string(r)
}

// pace allows one push per device and window every few seconds. The ones it
// refuses would only replace each other on the lock screen anyway.
func (s *Service) pace(subID int64, window string, now time.Time) bool {
	key := fmt.Sprintf("%d|%s", subID, strings.ToLower(window))
	s.mu.Lock()
	defer s.mu.Unlock()
	if t, ok := s.last[key]; ok && now.Sub(t) < minInterval {
		return false
	}
	if len(s.last) > 5000 {
		for k, t := range s.last {
			if now.Sub(t) > minInterval {
				delete(s.last, k)
			}
		}
	}
	s.last[key] = now
	return true
}

// Reminder pushes a saved message's reminder to a person's devices. It
// returns true when at least one device was reached. Quiet hours and pauses
// still apply; per-window levels do not, a reminder was asked for.
func (s *Service) Reminder(userID, netID, window, nick, text string) bool {
	if s.disabled != nil && s.disabled(userID) {
		return false
	}
	subs, err := s.db.UserPushSubs(userID)
	if err != nil {
		return false
	}
	now := s.now()
	own := s.ownPrefs(userID)
	reached := false
	for _, sub := range subs {
		if prefsFor(sub, own).Paused(now) {
			continue
		}
		p := Payload{Kind: "reminder", Title: "Reminder", Body: "A message you saved is due", Tag: "kc-reminder-" + netID + "-" + strings.ToLower(window), NetID: netID, Window: window}
		if sub.IncludeText {
			p.Body = strings.TrimSpace(nick + ": " + clipText(text))
		}
		if s.send(sub, p) == nil {
			reached = true
		}
	}
	return reached
}

// Notice tells a person's devices something that happened without a page
// open, such as a scheduled message that could not be sent. Their pause and
// quiet hours still apply. It returns true when a device was reached.
func (s *Service) Notice(userID, netID, window, title, body string) bool {
	if s.disabled != nil && s.disabled(userID) {
		return false
	}
	subs, err := s.db.UserPushSubs(userID)
	if err != nil {
		return false
	}
	now := s.now()
	own := s.ownPrefs(userID)
	reached := false
	for _, sub := range subs {
		if prefsFor(sub, own).Paused(now) {
			continue
		}
		p := Payload{Kind: "notice", Title: title, Body: body, Tag: "kc-notice-" + netID + "-" + strings.ToLower(window), NetID: netID, Window: window}
		if s.send(sub, p) == nil {
			reached = true
		}
	}
	return reached
}

// Test sends a notification to one device now, ignoring its settings, and
// says what happened.
func (s *Service) Test(sub *store.PushSub) error {
	return s.send(sub, Payload{Kind: "test", Title: "KoreChat", Body: "Push notifications are working on this device.", Tag: "kc-test"})
}

// ErrGone means the push service says the subscription no longer exists; the
// device has been removed.
var ErrGone = fmt.Errorf("the browser's push service says this subscription is gone")

// send delivers one payload to one device and keeps the books.
func (s *Service) send(sub *store.PushSub, p Payload) error {
	if !validEndpoint(sub.Endpoint) {
		_ = s.db.DeletePushSubID(sub.ID)
		return ErrGone
	}
	body, _ := json.Marshal(p)
	s.sem <- struct{}{}
	defer func() { <-s.sem }()
	ctx, cancel := context.WithTimeout(context.Background(), sendTimeout)
	defer cancel()
	resp, err := webpush.SendNotificationWithContext(ctx, body,
		&webpush.Subscription{Endpoint: sub.Endpoint, Keys: webpush.Keys{P256dh: sub.P256dh, Auth: sub.Auth}},
		&webpush.Options{HTTPClient: s.client, Subscriber: s.subject, VAPIDPublicKey: s.keys.Public, VAPIDPrivateKey: s.keys.Private,
			TTL: 3600, Urgency: webpush.UrgencyHigh, Topic: ""})
	if err != nil {
		s.failed(sub)
		return fmt.Errorf("could not reach the push service: %w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		_, _ = s.db.PushSent(sub.ID, true)
		return nil
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		// The browser dropped it (uninstalled, permission withdrawn, expired).
		_ = s.db.DeletePushSubID(sub.ID)
		return ErrGone
	default:
		s.failed(sub)
		return fmt.Errorf("the push service answered %d", resp.StatusCode)
	}
}

func (s *Service) failed(sub *store.PushSub) {
	n, _ := s.db.PushSent(sub.ID, false)
	if n >= maxFailures {
		log.Printf("push: dropping a device after %d failures in a row", n)
		_ = s.db.DeletePushSubID(sub.ID)
	}
}

// validEndpoint: https, a host, no credentials, a sensible length.
func validEndpoint(e string) bool {
	if len(e) == 0 || len(e) > 2048 {
		return false
	}
	u, err := url.Parse(e)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil
}

// ValidEndpoint is validEndpoint for the API.
func ValidEndpoint(e string) bool { return validEndpoint(e) }
