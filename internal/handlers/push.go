package handlers

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/push"
	"github.com/koree/korechat/internal/store"
)

// SetPush turns browser push on. Without it the push routes say it is off.
func (a *API) SetPush(svc *push.Service) { a.push = svc }

type pushLimiter struct {
	mu   sync.Mutex
	last map[string]time.Time
}

// allow lets a person send a test push at most every few seconds.
func (l *pushLimiter) allow(user string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.last == nil {
		l.last = map[string]time.Time{}
	}
	if t, ok := l.last[user]; ok && now.Sub(t) < 5*time.Second {
		return false
	}
	l.last[user] = now
	return true
}

// PushConfig GET /api/v1/push/config: whether push is available and the key
// the browser subscribes with.
func (a *API) PushConfig(w http.ResponseWriter, r *http.Request) {
	if a.push == nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{"enabled": false, "reason": "Push notifications are not set up on this server."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"enabled": true, "public_key": a.push.PublicKey(), "max_devices": store.MaxPushSubsPerUser})
}

type pushSubscribeReq struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
	Prefs       json.RawMessage `json:"prefs"`
	IncludeText bool            `json:"include_text"`
	Label       string          `json:"label"`
}

func decodeB64(s string) ([]byte, bool) {
	s = strings.TrimRight(s, "=")
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		b, err = base64.RawStdEncoding.DecodeString(s)
	}
	return b, err == nil
}

// PushSubscribe PUT /api/v1/push/subscription: register this device, or
// update its settings.
func (a *API) PushSubscribe(w http.ResponseWriter, r *http.Request) {
	if a.push == nil {
		writeErr(w, http.StatusServiceUnavailable, "push notifications are not set up on this server")
		return
	}
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req pushSubscribeReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if !push.ValidEndpoint(req.Endpoint) {
		writeErr(w, http.StatusBadRequest, "the push address must be an https address")
		return
	}
	if k, ok := decodeB64(req.Keys.P256dh); !ok || len(k) != 65 || k[0] != 4 {
		writeErr(w, http.StatusBadRequest, "the device key is not valid")
		return
	}
	if k, ok := decodeB64(req.Keys.Auth); !ok || len(k) != 16 {
		writeErr(w, http.StatusBadRequest, "the device secret is not valid")
		return
	}
	prefs := "{}"
	if len(req.Prefs) > 0 && string(req.Prefs) != "null" {
		var probe map[string]interface{}
		if len(req.Prefs) > 16<<10 || json.Unmarshal(req.Prefs, &probe) != nil || probe == nil {
			writeErr(w, http.StatusBadRequest, "the notification settings are not valid")
			return
		}
		prefs = string(req.Prefs)
	}
	label := strings.TrimSpace(req.Label)
	if len(label) > 64 {
		label = label[:64]
	}
	if err := a.store.SavePushSub(&store.PushSub{UserID: claims.UserID, Endpoint: req.Endpoint, P256dh: req.Keys.P256dh,
		Auth: req.Keys.Auth, Prefs: prefs, IncludeText: req.IncludeText, Label: label}); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not save the device")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// PushUnsubscribe DELETE /api/v1/push/subscription: forget this device.
func (a *API) PushUnsubscribe(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req struct {
		Endpoint string `json:"endpoint"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil || req.Endpoint == "" {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if err := a.store.DeletePushSub(claims.UserID, req.Endpoint); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not remove the device")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// PushTest POST /api/v1/push/test: send a notification to this device now and
// say what the push service answered, so "it did not arrive" has a reason.
func (a *API) PushTest(w http.ResponseWriter, r *http.Request) {
	if a.push == nil {
		writeErr(w, http.StatusServiceUnavailable, "push notifications are not set up on this server")
		return
	}
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req struct {
		Endpoint string `json:"endpoint"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil || req.Endpoint == "" {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	sub, err := a.store.PushSubByEndpoint(claims.UserID, req.Endpoint)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not look the device up")
		return
	}
	if sub == nil {
		writeErr(w, http.StatusNotFound, "this device is not registered; turn push notifications on first")
		return
	}
	if !a.pushTests.allow(claims.UserID, time.Now()) {
		writeErr(w, http.StatusTooManyRequests, "wait a few seconds between tests")
		return
	}
	switch err := a.push.Test(sub); err {
	case nil:
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
	case push.ErrGone:
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "gone": true, "error": "The browser's push service no longer knows this device. Turn push notifications off and on again."})
	default:
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": false, "error": err.Error()})
	}
}
