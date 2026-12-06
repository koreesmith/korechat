package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/ldapauth"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/users"
)

// Moving a local account to the directory.
//
// The account keeps its id, so networks, history and settings stay. Matching
// names are NOT proof of the same person, so a person moving their own
// account must prove both: the local password and the directory password.
// An administrator moving people vouches for the match, sees a preview first
// and must confirm it.

const moveOfferTTL = time.Minute

type cachedMoveOffer struct {
	offer moveOffer
	at    time.Time
}

// moveOffer is what the sign-in page of an account is told about moving.
type moveOffer struct {
	Available      bool   `json:"available"`
	Reason         string `json:"reason,omitempty"`     // why not: off, already, not_found, not_allowed, unavailable
	RoleAfter      string `json:"role_after,omitempty"` // the role the account would have afterwards
	RoleChanges    bool   `json:"role_changes"`
	Passkeys       int    `json:"passkeys"` // passkeys that would be removed
	LastLocalAdmin bool   `json:"last_local_admin"`
}

// moveCheck is the directory's answer for one local account, from a lookup
// that needs no password.
type moveCheck struct {
	Status    string // found, not_found, not_allowed, error
	Detail    string
	RoleAfter users.Role
}

func (a *API) checkMove(ctx context.Context, u *users.User) moveCheck {
	res := a.directory().Test(ctx, u.Username)
	switch {
	case res.Error != "" && !res.Connected:
		return moveCheck{Status: "error", Detail: "the directory could not be reached"}
	case res.Error != "":
		return moveCheck{Status: "error", Detail: res.Error}
	case res.Found == nil || !*res.Found:
		return moveCheck{Status: "not_found"}
	case res.Allowed != nil && !*res.Allowed:
		return moveCheck{Status: "not_allowed"}
	}
	role := u.Role
	if res.Admin != nil { // an admin filter is set: the directory decides
		role = users.RoleUser
		if *res.Admin {
			role = users.RoleAdmin
		}
	}
	return moveCheck{Status: "found", RoleAfter: role}
}

// MoveOffer GET /api/v1/profile/directory-move
// Whether this person could move their local account to the directory, and
// what would change.
func (a *API) MoveOffer(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	u, err := a.store.GetUserByID(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "user not found")
		return
	}
	switch {
	case !a.hasDirectory():
		writeJSON(w, http.StatusOK, moveOffer{Reason: "off"})
		return
	case u.FromDirectory():
		writeJSON(w, http.StatusOK, moveOffer{Reason: "already"})
		return
	}
	a.moveMu.Lock()
	if c, ok := a.moveOffers[u.ID]; ok && time.Since(c.at) < moveOfferTTL {
		a.moveMu.Unlock()
		writeJSON(w, http.StatusOK, c.offer)
		return
	}
	a.moveMu.Unlock()

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	chk := a.checkMove(ctx, u)
	offer := moveOffer{Reason: chk.Status}
	switch chk.Status {
	case "found":
		offer.Available, offer.Reason = true, ""
		offer.RoleAfter, offer.RoleChanges = string(chk.RoleAfter), chk.RoleAfter != u.Role
		if pks, err := a.store.UserPasskeys(u.ID); err == nil {
			offer.Passkeys = len(pks)
		}
		if u.Role == users.RoleAdmin {
			if n, err := a.store.LocalAdminCount(); err == nil && n <= 1 {
				offer.LastLocalAdmin = true
			}
		}
	case "error":
		offer.Reason = "unavailable"
	}
	if chk.Status != "error" { // do not keep "the directory is down"
		a.moveMu.Lock()
		if a.moveOffers == nil || len(a.moveOffers) > 1000 {
			a.moveOffers = map[string]cachedMoveOffer{}
		}
		a.moveOffers[u.ID] = cachedMoveOffer{offer: offer, at: time.Now()}
		a.moveMu.Unlock()
	}
	writeJSON(w, http.StatusOK, offer)
}

// MoveMine POST /api/v1/profile/directory-move {local_password, directory_password}
func (a *API) MoveMine(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var body struct {
		LocalPassword     string `json:"local_password"`
		DirectoryPassword string `json:"directory_password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	u, err := a.store.GetUserByID(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "user not found")
		return
	}
	if !a.hasDirectory() {
		writeErr(w, http.StatusConflict, "directory sign-in is not set up on this server")
		return
	}
	if u.FromDirectory() {
		writeErr(w, http.StatusConflict, "this account is already a directory account")
		return
	}
	if body.LocalPassword == "" || body.DirectoryPassword == "" {
		writeErr(w, http.StatusBadRequest, "enter both passwords")
		return
	}
	key := loginKey(r, u.Username)
	if !a.limiter.Allow(key) {
		writeErr(w, http.StatusTooManyRequests, "too many failed attempts, try again in a few minutes")
		return
	}
	// Both proofs, local first: a directory account that merely has the same
	// name must not be able to take this account over.
	if !u.CheckPassword(body.LocalPassword) {
		a.limiter.Fail(key)
		writeErr(w, http.StatusForbidden, "your current KoreChat password is not right")
		return
	}
	id, err := a.directory().Authenticate(r.Context(), u.Username, body.DirectoryPassword)
	switch {
	case errors.Is(err, ldapauth.ErrUnavailable):
		log.Printf("ldap: move for %q could not reach a verdict: %v", u.Username, err)
		writeErr(w, http.StatusServiceUnavailable, "the directory is unavailable right now; try again later")
		return
	case err != nil:
		a.limiter.Fail(key)
		writeErr(w, http.StatusForbidden, "your directory password is not right, or the directory does not let you in")
		return
	}
	if !strings.EqualFold(id.Username, u.Username) {
		log.Printf("ldap: move refused: %q is %q in the directory", u.Username, id.Username)
		writeErr(w, http.StatusConflict, "the directory knows you under a different name, so this account cannot be moved")
		return
	}
	moved, err := a.store.MoveToDirectory(u.ID, id.DisplayName, roleFor(id, u.Role))
	switch {
	case errors.Is(err, store.ErrLastAdmin):
		writeErr(w, http.StatusConflict, "you are the only administrator and the directory would make you an ordinary user. Ask for your directory account to be put in the admin group first")
		return
	case errors.Is(err, store.ErrNotLocal):
		writeErr(w, http.StatusConflict, "this account is already a directory account")
		return
	case err != nil:
		log.Printf("ldap: move of %q failed: %v", u.Username, err)
		writeErr(w, http.StatusInternalServerError, "could not move the account")
		return
	}
	a.limiter.Reset(key)
	a.forgetMoveOffer(u.ID)
	a.hooks.revoke(u.ID) // close their open browser connections
	auth.ClearToken(w, r)
	log.Printf("ldap: %q moved from a local account to the directory by themselves (role %s)", moved.Username, moved.Role)
	writeJSON(w, http.StatusOK, map[string]string{
		"status":  "moved",
		"message": "Your account now signs in with your directory password. Everything else stays as it was. Sign in again.",
	})
}

func (a *API) forgetMoveOffer(id string) {
	a.moveMu.Lock()
	delete(a.moveOffers, id)
	a.moveMu.Unlock()
}

// ─── Administrator: move many ─────────────────────────────────────────────────

// moveRow is one local account in the administrator's preview.
type moveRow struct {
	ID             string `json:"id"`
	Username       string `json:"username"`
	DisplayName    string `json:"display_name"`
	Role           string `json:"role"`
	RoleAfter      string `json:"role_after,omitempty"`
	Status         string `json:"status"` // found, not_found, not_allowed, error, not_checked
	Detail         string `json:"detail,omitempty"`
	Disabled       bool   `json:"disabled"`
	Self           bool   `json:"self"`
	LastLocalAdmin bool   `json:"last_local_admin"`
}

const (
	previewMax     = 500
	previewWorkers = 4
)

// AdminMovePreview GET /api/v1/admin/ldap/move
// Which local accounts the directory knows, without changing anything.
func (a *API) AdminMovePreview(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	if !a.hasDirectory() {
		writeErr(w, http.StatusConflict, "directory sign-in is not set up on this server")
		return
	}
	locals, err := a.store.LocalUsers()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the accounts")
		return
	}
	states, _ := a.store.UserStates()
	localAdmins, _ := a.store.LocalAdminCount()
	rows := make([]moveRow, len(locals))
	for i, u := range locals {
		rows[i] = moveRow{ID: u.ID, Username: u.Username, DisplayName: u.DisplayName, Role: string(u.Role), Status: "not_checked",
			Self: u.ID == claims.UserID, Disabled: states[u.ID].DisabledAt != nil,
			LastLocalAdmin: u.Role == users.RoleAdmin && localAdmins <= 1}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	sem := make(chan struct{}, previewWorkers)
	for i := range locals {
		if i >= previewMax {
			break
		}
		sem <- struct{}{}
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			defer func() { <-sem }()
			if ctx.Err() != nil {
				return
			}
			chk := a.checkMove(ctx, locals[i])
			rows[i].Status, rows[i].Detail = chk.Status, chk.Detail
			if chk.Status == "found" {
				rows[i].RoleAfter = string(chk.RoleAfter)
			}
		}(i)
	}
	wg.Wait()
	writeJSON(w, http.StatusOK, map[string]interface{}{"accounts": rows, "truncated": len(locals) > previewMax})
}

// AdminMove POST /api/v1/admin/ldap/move {user_ids: [...], confirm: true}
// Moves the chosen accounts. Each is looked up again first: the preview may
// be old.
func (a *API) AdminMove(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var body struct {
		UserIDs []string `json:"user_ids"`
		Confirm bool     `json:"confirm"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if !a.hasDirectory() {
		writeErr(w, http.StatusConflict, "directory sign-in is not set up on this server")
		return
	}
	if !body.Confirm {
		writeErr(w, http.StatusBadRequest, "confirm that accounts with the same name are the same people")
		return
	}
	if len(body.UserIDs) == 0 || len(body.UserIDs) > previewMax {
		writeErr(w, http.StatusBadRequest, "choose between 1 and 500 accounts")
		return
	}
	type skipped struct {
		Username string `json:"username"`
		Reason   string `json:"reason"`
	}
	moved := []string{} // never null in the answer
	skips := []skipped{}
	seen := map[string]bool{}
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	for _, id := range body.UserIDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		u, err := a.store.GetUserByID(id)
		if err != nil {
			skips = append(skips, skipped{id, "no such account"})
			continue
		}
		skip := func(why string) { skips = append(skips, skipped{u.Username, why}) }
		switch {
		case u.FromDirectory():
			skip("already a directory account")
			continue
		case u.ID == claims.UserID:
			skip("this is your own account: move it yourself in Settings, so you can see the result")
			continue
		}
		if u.Role == users.RoleAdmin {
			if n, err := a.store.LocalAdminCount(); err != nil || n <= 1 {
				skip("the last local administrator: keep one local admin who can sign in when the directory is down")
				continue
			}
		}
		chk := a.checkMove(ctx, u)
		switch chk.Status {
		case "not_found":
			skip("not found in the directory")
			continue
		case "not_allowed":
			skip("the directory does not let this person sign in")
			continue
		case "error":
			skip("could not ask the directory: " + chk.Detail)
			continue
		}
		if _, err := a.store.MoveToDirectory(u.ID, "", chk.RoleAfter); err != nil {
			if errors.Is(err, store.ErrLastAdmin) {
				skip("it would leave no administrator")
			} else {
				log.Printf("ldap: move of %q failed: %v", u.Username, err)
				skip("could not move it")
			}
			continue
		}
		a.forgetMoveOffer(u.ID)
		a.hooks.revoke(u.ID)
		moved = append(moved, u.Username)
		log.Printf("ldap: %q moved from a local account to the directory by %s (role %s)", u.Username, claims.Username, chk.RoleAfter)
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"moved": moved, "skipped": skips})
}
