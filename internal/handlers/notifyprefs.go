package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/koree/korechat/internal/auth"
)

// maxNotifyPrefs bounds what one person can store.
const maxNotifyPrefs = 32 << 10

// NotifyPrefsGet GET /api/v1/notify-prefs: the person's saved notification
// settings, so a new device starts with the same ones. found is false until
// they save some.
func (a *API) NotifyPrefsGet(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	raw, updated, found, err := a.store.UserNotifyPrefs(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the notification settings")
		return
	}
	if !found {
		writeJSON(w, http.StatusOK, map[string]interface{}{"found": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"found": true, "prefs": json.RawMessage(raw), "updated_at": updated})
}

// NotifyPrefsPut PUT /api/v1/notify-prefs: save them. Only the person's own
// record can be read or changed.
func (a *API) NotifyPrefsPut(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req struct {
		Prefs json.RawMessage `json:"prefs"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxNotifyPrefs+1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	var probe map[string]json.RawMessage
	if len(req.Prefs) == 0 || len(req.Prefs) > maxNotifyPrefs || json.Unmarshal(req.Prefs, &probe) != nil || probe == nil {
		writeErr(w, http.StatusBadRequest, "the notification settings are not valid")
		return
	}
	if err := a.store.SaveUserNotifyPrefs(claims.UserID, string(req.Prefs)); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not save the notification settings")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
