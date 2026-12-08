package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/store"
)

type scheduledReq struct {
	NetworkID string     `json:"network_id"`
	Target    string     `json:"target"`
	Text      string     `json:"text"`
	Action    bool       `json:"action"`
	DueAt     time.Time  `json:"due_at"`
	TZ        string     `json:"tz"`
	WhenBack  bool       `json:"when_back"`
	LatestAt  *time.Time `json:"latest_at"`
	OnLatest  string     `json:"on_latest"`
}

func isChannelTarget(t string) bool { return t != "" && strings.ContainsRune("#&!+", rune(t[0])) }

// check validates a request and turns it into a message to store. It returns
// the reason it was refused, "" when it is fine. now is a parameter for tests.
func (r *scheduledReq) check(now time.Time) (*store.Scheduled, string) {
	r.Text = strings.TrimSpace(r.Text)
	r.Target = strings.TrimSpace(r.Target)
	switch {
	case r.Text == "":
		return nil, "write a message first"
	case strings.ContainsAny(r.Text, "\r\n\x00"):
		return nil, "a scheduled message must be a single line"
	case len(r.Text) > store.MaxScheduledBytes:
		return nil, "that message is too long to schedule (" + strconv.Itoa(store.MaxScheduledBytes) + " bytes at most)"
	case strings.HasPrefix(r.Text, "/") && !strings.HasPrefix(r.Text, "//"):
		return nil, "only plain messages and /me can be scheduled"
	case r.Target == "" || len(r.Target) > 64 || strings.ContainsAny(r.Target, " ,\r\n\x00\x01") || !utf8.ValidString(r.Target):
		return nil, "that is not a channel or a nick"
	case r.DueAt.IsZero():
		return nil, "choose when it should be sent"
	case r.DueAt.Before(now.Add(-time.Minute)):
		return nil, "that time has already passed"
	case r.DueAt.After(now.Add(store.MaxScheduledAhead)):
		return nil, "messages can be scheduled up to 90 days ahead"
	case r.OnLatest != "" && r.OnLatest != "send" && r.OnLatest != "drop":
		return nil, "choose whether to send or drop the message at the latest time"
	}
	if r.WhenBack {
		if isChannelTarget(r.Target) {
			return nil, "holding a message until someone is back only works for direct messages"
		}
		if r.LatestAt == nil || !r.LatestAt.After(r.DueAt) {
			return nil, "choose a latest time after the time it is due"
		}
		if r.LatestAt.After(now.Add(store.MaxScheduledAhead)) {
			return nil, "the latest time must be within 90 days"
		}
	} else {
		r.LatestAt = nil
	}
	if len(r.TZ) > 64 {
		r.TZ = ""
	}
	m := &store.Scheduled{NetworkID: r.NetworkID, Target: r.Target, Text: r.Text, Action: r.Action, DueAt: r.DueAt, TZ: r.TZ,
		WhenBack: r.WhenBack, LatestAt: r.LatestAt, OnLatest: r.OnLatest}
	if strings.HasPrefix(m.Text, "//") { // "//" is a message that starts with a slash
		m.Text = m.Text[1:]
	}
	return m, ""
}

func (a *API) scheduledErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrScheduleNotFound):
		writeErr(w, http.StatusNotFound, "that message is no longer waiting")
	case errors.Is(err, store.ErrScheduleLimit):
		writeErr(w, http.StatusConflict, "you already have "+strconv.Itoa(store.MaxScheduledPerUser)+" messages waiting; send or cancel some first")
	default:
		writeErr(w, http.StatusInternalServerError, "could not save the message")
	}
}

// ScheduledList GET /api/v1/scheduled
// The person's waiting messages (and those finished in the last day), with
// their setting for messages missed during downtime and the limits.
func (a *API) ScheduledList(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	list, err := a.store.ListScheduled(claims.UserID, time.Now())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the waiting messages")
		return
	}
	policy, _ := a.store.SchedulePolicy(claims.UserID)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"messages": list, "late_policy": policy,
		"max": store.MaxScheduledPerUser, "max_days": int(store.MaxScheduledAhead / (24 * time.Hour)), "max_bytes": store.MaxScheduledBytes,
	})
}

// ScheduledCreate POST /api/v1/scheduled
func (a *API) ScheduledCreate(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req scheduledReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	m, why := req.check(time.Now())
	if why != "" {
		writeErr(w, http.StatusBadRequest, why)
		return
	}
	if n, err := a.store.GetNetwork(claims.UserID, req.NetworkID); err != nil || n == nil {
		writeErr(w, http.StatusNotFound, "network not found")
		return
	}
	m.UserID = claims.UserID
	if err := a.store.CreateScheduled(m); err != nil {
		a.scheduledErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

func scheduledID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	return id, err == nil && id > 0
}

// ScheduledUpdate PUT /api/v1/scheduled/{id}: change the text or time of a
// message that has not gone out. The network and person it is for stay.
func (a *API) ScheduledUpdate(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	id, ok := scheduledID(r)
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid id")
		return
	}
	cur, err := a.store.GetScheduled(claims.UserID, id)
	if err != nil {
		a.scheduledErr(w, err)
		return
	}
	var req scheduledReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.NetworkID, req.Target = cur.NetworkID, cur.Target
	m, why := req.check(time.Now())
	if why != "" {
		writeErr(w, http.StatusBadRequest, why)
		return
	}
	m.ID, m.UserID = id, claims.UserID
	if err := a.store.UpdateScheduled(m); err != nil {
		a.scheduledErr(w, err)
		return
	}
	got, _ := a.store.GetScheduled(claims.UserID, id)
	writeJSON(w, http.StatusOK, got)
}

// ScheduledSendNow POST /api/v1/scheduled/{id}/send
func (a *API) ScheduledSendNow(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	id, ok := scheduledID(r)
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid id")
		return
	}
	if err := a.store.SendScheduledNow(claims.UserID, id, time.Now()); err != nil {
		a.scheduledErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ScheduledDelete DELETE /api/v1/scheduled/{id}: cancel a waiting message, or
// clear a finished one from the list.
func (a *API) ScheduledDelete(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	id, ok := scheduledID(r)
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid id")
		return
	}
	err := a.store.CancelScheduled(claims.UserID, id)
	if errors.Is(err, store.ErrScheduleNotFound) {
		err = a.store.DeleteFinishedScheduled(claims.UserID, id)
	}
	if err != nil {
		a.scheduledErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// SchedulePolicyPut PUT /api/v1/scheduled/settings
// {"late_policy":"flag"|"send"}: what to do with a message found overdue
// after downtime.
func (a *API) SchedulePolicyPut(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req struct {
		LatePolicy string `json:"late_policy"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil || (req.LatePolicy != "flag" && req.LatePolicy != "send") {
		writeErr(w, http.StatusBadRequest, "choose flag or send")
		return
	}
	if err := a.store.SetSchedulePolicy(claims.UserID, req.LatePolicy); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not save the setting")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
