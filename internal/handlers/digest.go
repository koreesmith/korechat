package handlers

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/push"
)

// GetDigest GET /api/v1/digest[?all=1]
// A summary of what the person has not read, built from the same read markers
// as /unread: places with mentions and replies first, then direct messages,
// then the busiest channels, with a few lines each. Muted windows are left
// out unless they mention the person. Without ?all=1 it holds the first ten
// places and says how many there are in total.
func (a *API) GetDigest(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	enabled := true
	if s, err := a.logger.GetSettings(claims.UserID); err == nil {
		enabled = s.Enabled
	}
	if !enabled {
		writeJSON(w, http.StatusOK, map[string]interface{}{"enabled": false, "places": []interface{}{}, "total": 0})
		return
	}
	ws, err := a.logger.DigestWindows(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not build the summary")
		return
	}
	muted := map[string][]string{}
	if u, err := a.store.GetUserByID(claims.UserID); err == nil && u != nil && u.SidebarMuted != "" {
		_ = json.Unmarshal([]byte(u.SidebarMuted), &muted)
	}
	var prefs push.Prefs
	if raw, _, found, err := a.store.UserNotifyPrefs(claims.UserID); err == nil && found {
		prefs = push.ParsePrefs(raw)
	}
	silenced := func(netID, name string) bool {
		for _, m := range muted[netID] {
			if strings.EqualFold(m, name) {
				return true
			}
		}
		return prefs.Silenced(netID, name)
	}
	d := logging.BuildDigest(ws, logging.DigestOptions{Silenced: silenced, All: r.URL.Query().Get("all") == "1"})
	writeJSON(w, http.StatusOK, map[string]interface{}{"enabled": true, "places": d.Places, "total": d.Total})
}
