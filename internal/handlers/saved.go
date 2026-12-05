package handlers

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/store"
)

// A reminder must lie in the future, and not absurdly far ahead.
const maxRemindAhead = 366 * 24 * time.Hour

// GetSaved GET /api/v1/saved
func (a *API) GetSaved(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	list, err := a.store.ListSaved(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not load saved items")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// SaveItem POST /api/v1/saved
// Keeps a message, or changes the reminder on one already kept.
//
//	{network_id, target, msgid, nick, text, msg_time?, remind_at?, clear_reminder?}
func (a *API) SaveItem(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var body struct {
		NetworkID     string     `json:"network_id"`
		Target        string     `json:"target"`
		MsgID         string     `json:"msgid"`
		Nick          string     `json:"nick"`
		Text          string     `json:"text"`
		MsgTime       *time.Time `json:"msg_time"`
		RemindAt      *time.Time `json:"remind_at"`
		ClearReminder bool       `json:"clear_reminder"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if _, err := a.store.GetNetwork(claims.UserID, body.NetworkID); err != nil {
		writeErr(w, http.StatusNotFound, "network not found")
		return
	}
	mode := store.KeepReminder
	switch {
	case body.ClearReminder:
		mode = store.ClearReminder
	case body.RemindAt != nil:
		now := time.Now()
		if !body.RemindAt.After(now) || body.RemindAt.After(now.Add(maxRemindAhead)) {
			writeErr(w, http.StatusBadRequest, "the reminder must be in the future, within a year")
			return
		}
		mode = store.SetReminder
	}
	it, err := a.store.SaveItem(claims.UserID, &store.SavedItem{
		NetworkID: body.NetworkID, Target: body.Target, MsgID: body.MsgID,
		Nick: body.Nick, Text: body.Text, MsgTime: body.MsgTime,
	}, mode, body.RemindAt)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, it)
}

// DeleteSaved DELETE /api/v1/saved/{id}
func (a *API) DeleteSaved(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid id")
		return
	}
	ok, err := a.store.DeleteSaved(claims.UserID, id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not remove it")
		return
	}
	if !ok {
		writeErr(w, http.StatusNotFound, "not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
