package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/koree/korechat/internal/auth"
)

// SetPublicURL sets the https address people reach KoreChat at. Avatars are
// published to IRC networks as links under it; without it none are.
func (a *API) SetPublicURL(u string) { a.publicURL = strings.TrimRight(u, "/") }

// SetAvatarRepublisher says how to make the IRC connections refresh a
// person's published avatar.
func (a *API) SetAvatarRepublisher(fn func(userID string, force bool)) { a.republish = fn }

func (a *API) refreshPublishedAvatar(userID string, force bool) {
	if a.republish != nil && a.publicURL != "" {
		a.republish(userID, force)
	}
}

// PublishedAvatarURL is the address to publish as this person's avatar on
// IRC networks, or "" when there is none: no public address is set up, they
// have no avatar, they switched sharing off, or they do not exist. The
// address carries a version so other clients fetch a new picture when it
// changes.
func (a *API) PublishedAvatarURL(userID string) string {
	if a.publicURL == "" {
		return ""
	}
	u, err := a.store.GetUserByID(userID)
	if err != nil || u == nil || u.AvatarURL == "" || !strings.HasPrefix(u.AvatarURL, "/avatars/") {
		return ""
	}
	if on, err := a.store.AvatarShared(userID); err != nil || !on {
		return ""
	}
	file := filepath.Base(u.AvatarURL)
	version := u.UpdatedAt.Unix()
	if fi, err := os.Stat(filepath.Join(a.avatarDir, file)); err == nil {
		version = fi.ModTime().Unix()
	} else if os.IsNotExist(err) {
		return "" // the file is gone: do not advertise a broken link
	}
	return fmt.Sprintf("%s/avatars/%s?v=%d", a.publicURL, file, version)
}

// GetAvatarSharing GET /api/v1/profile/avatar-sharing
func (a *API) GetAvatarSharing(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	on, err := a.store.AvatarShared(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the setting")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"available": a.publicURL != "", // false: the administrator has not set PUBLIC_URL
		"share":     on,
	})
}

// PutAvatarSharing PUT /api/v1/profile/avatar-sharing {share: bool}
func (a *API) PutAvatarSharing(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var body struct {
		Share *bool `json:"share"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body); err != nil || body.Share == nil {
		writeErr(w, http.StatusBadRequest, "share must be true or false")
		return
	}
	if err := a.store.SetAvatarShared(claims.UserID, *body.Share); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not save the setting")
		return
	}
	a.refreshPublishedAvatar(claims.UserID, !*body.Share) // switching off clears what we set
	writeJSON(w, http.StatusOK, map[string]interface{}{"available": a.publicURL != "", "share": *body.Share})
}
