package handlers

import (
	"net/http"

	"github.com/koree/korechat/internal/auth"
)

// previewSlots caps how many outside fetches run at once, so a busy channel
// cannot turn the server into a request cannon.
var previewSlots = make(chan struct{}, 8)

func takeSlot(w http.ResponseWriter) bool {
	select {
	case previewSlots <- struct{}{}:
		return true
	default:
		writeErr(w, http.StatusTooManyRequests, "busy, try again shortly")
		return false
	}
}

// GetPreview GET /api/v1/preview?url=
// Returns the title, description and picture of a link, fetched by the server
// so the person's browser never contacts the site.
func (a *API) GetPreview(w http.ResponseWriter, r *http.Request) {
	if !takeSlot(w) {
		return
	}
	defer func() { <-previewSlots }()
	p, err := a.preview.Get(r.Context(), r.URL.Query().Get("url"))
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=1800")
	writeJSON(w, http.StatusOK, p)
}

// GetPreviewImage GET /api/v1/preview/image?url=
// Serves a picture from elsewhere through this server, for link previews,
// pictures posted inline and profile pictures.
func (a *API) GetPreviewImage(w http.ResponseWriter, r *http.Request) {
	if !takeSlot(w) {
		return
	}
	defer func() { <-previewSlots }()
	data, ct, err := a.preview.Image(r.Context(), r.URL.Query().Get("url"))
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	h := w.Header()
	h.Set("Content-Type", ct)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", "private, max-age=86400")
	w.Write(data)
}

// GetReactions GET /api/v1/reactions?network_id=&target=
// Returns the emoji reactions in one window so a page can show them under the
// messages it has loaded.
func (a *API) GetReactions(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	netID, target := r.URL.Query().Get("network_id"), r.URL.Query().Get("target")
	if netID == "" || target == "" {
		writeErr(w, http.StatusBadRequest, "network_id and target are required")
		return
	}
	if _, err := a.store.GetNetwork(claims.UserID, netID); err != nil {
		writeErr(w, http.StatusNotFound, "network not found")
		return
	}
	list, err := a.logger.ListReactions(claims.UserID, netID, target)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not load reactions")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// GetThread GET /api/v1/thread?network_id=&msgid=
// Returns a message with the replies around it, oldest first.
func (a *API) GetThread(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	netID, msgID := r.URL.Query().Get("network_id"), r.URL.Query().Get("msgid")
	if netID == "" || msgID == "" {
		writeErr(w, http.StatusBadRequest, "network_id and msgid are required")
		return
	}
	if _, err := a.store.GetNetwork(claims.UserID, netID); err != nil {
		writeErr(w, http.StatusNotFound, "network not found")
		return
	}
	list, err := a.logger.Thread(claims.UserID, netID, msgID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not load the thread")
		return
	}
	writeJSON(w, http.StatusOK, list)
}
