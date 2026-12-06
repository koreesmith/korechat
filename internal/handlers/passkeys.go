package handlers

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/passkey"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/users"
)

// passkeyState is everything passkeys need: the service and the limits that
// slow down abuse of the endpoints that anyone can reach.
type passkeyState struct {
	svc     *passkey.Service
	started *attemptLimiter // sign-ins started, per address: each one holds memory until it ends
	failed  *attemptLimiter // sign-ins that failed, per address
	addTry  *attemptLimiter // wrong passwords when adding a passkey, per person and address
}

// SetPasskeys turns passkey sign-in on. Call it once at start with a working
// service; without it the endpoints answer that passkeys are not available.
func (a *API) SetPasskeys(s *passkey.Service) {
	if s == nil {
		a.passkeys = nil
		return
	}
	a.passkeys = &passkeyState{
		svc:     s,
		started: newAttemptLimiter(30, time.Minute),
		failed:  newAttemptLimiter(10, 5*time.Minute),
		addTry:  newAttemptLimiter(8, 5*time.Minute),
	}
}

const maxPasskeyBody = 64 << 10

func (a *API) needPasskeys(w http.ResponseWriter) *passkeyState {
	if a.passkeys == nil {
		writeErr(w, http.StatusNotFound, "passkeys are not available on this server")
		return nil
	}
	return a.passkeys
}

// passkeyUser builds the ceremony's view of a person and their passkeys.
func (a *API) passkeyUser(u *users.User) (*passkey.User, []*store.Passkey, error) {
	list, err := a.store.UserPasskeys(u.ID)
	if err != nil {
		return nil, nil, err
	}
	pu := &passkey.User{ID: u.ID, Name: u.Username, DisplayName: u.DisplayName}
	if pu.DisplayName == "" {
		pu.DisplayName = u.Username
	}
	for _, p := range list {
		pu.Credentials = append(pu.Credentials, passkey.Credential(p))
	}
	return pu, list, nil
}

// PasskeyConfig GET /api/v1/auth/passkeys/config
// Lets the sign-in page know whether to offer passkeys.
func (a *API) PasskeyConfig(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"available": a.passkeys != nil})
}

// PasskeyLoginBegin POST /api/v1/auth/passkeys/login/begin
func (a *API) PasskeyLoginBegin(w http.ResponseWriter, r *http.Request) {
	ps := a.needPasskeys(w)
	if ps == nil {
		return
	}
	key := loginKey(r, "passkey-begin")
	if !ps.started.Allow(key) {
		writeErr(w, http.StatusTooManyRequests, "too many attempts, try again in a minute")
		return
	}
	ps.started.Fail(key) // every start counts, successful or not
	id, options, err := ps.svc.BeginLogin()
	if errors.Is(err, passkey.ErrBusy) {
		writeErr(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	if err != nil {
		log.Printf("passkeys: could not start a sign-in: %v", err)
		writeErr(w, http.StatusInternalServerError, "could not start the sign-in")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"session": id, "options": options})
}

// PasskeyLoginFinish POST /api/v1/auth/passkeys/login/finish?session=ID
// The body is the device's answer.
func (a *API) PasskeyLoginFinish(w http.ResponseWriter, r *http.Request) {
	ps := a.needPasskeys(w)
	if ps == nil {
		return
	}
	key := loginKey(r, "passkey")
	if !ps.failed.Allow(key) {
		writeErr(w, http.StatusTooManyRequests, "too many failed attempts, try again in a few minutes")
		return
	}
	fail := func(why string, err error) {
		ps.failed.Fail(key)
		log.Printf("passkeys: sign-in refused: %s: %v", why, err)
		writeErr(w, http.StatusUnauthorized, "passkey sign-in failed")
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxPasskeyBody)

	var found *store.Passkey
	var account *users.User
	who, cred, err := ps.svc.FinishLogin(r.URL.Query().Get("session"), r, func(rawID, handle []byte) (*passkey.User, error) {
		p, err := a.store.PasskeyByCredential(rawID)
		if err != nil {
			return nil, err
		}
		u, err := a.store.GetUserByID(p.UserID)
		if err != nil {
			return nil, err
		}
		if len(handle) > 0 && string(handle) != u.ID {
			return nil, errors.New("the device named someone else")
		}
		// The same rules as a password sign-in. Directory people are decided
		// by the directory, which a passkey cannot ask.
		if u.FromDirectory() {
			return nil, errors.New("directory accounts do not use passkeys")
		}
		if st, err := a.store.SessionState(u.ID); err == nil && st.Disabled {
			return nil, errors.New("the account is switched off")
		}
		pu, _, err := a.passkeyUser(u)
		if err != nil {
			return nil, err
		}
		found, account = p, u
		return pu, nil
	})
	if err != nil {
		if errors.Is(err, passkey.ErrNoCeremony) {
			ps.failed.Fail(key)
			writeErr(w, http.StatusUnauthorized, "that sign-in has expired, try again")
			return
		}
		fail("answer not accepted", err)
		return
	}
	if who == nil || found == nil || account == nil {
		fail("no account", errors.New("lookup did not run"))
		return
	}
	// A counter that went backwards means the key may have been copied. Refuse
	// and leave the stored counter alone so the real device is not locked out
	// by the copy; the person can still use their password.
	if cred.Authenticator.CloneWarning {
		fail("the passkey's counter went backwards for "+account.Username, errors.New("possible copied passkey"))
		return
	}
	if err := a.store.RecordPasskeyUse(found.ID, cred.Authenticator.SignCount, cred.Flags.BackupState); err != nil {
		log.Printf("passkeys: could not record use: %v", err)
	}
	if err := auth.IssueToken(w, r, a.jwtSecret, account.ID, account.Username, account.DisplayName, string(account.Role)); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not issue session")
		return
	}
	ps.failed.Reset(key)
	writeJSON(w, http.StatusOK, account.Safe())
}

// passkeyJSON is what the page is shown about a passkey. Nothing secret.
func passkeyJSON(p *store.Passkey) map[string]interface{} {
	m := map[string]interface{}{
		"id": p.ID, "name": p.Name, "created_at": p.CreatedAt, "synced": p.BackupState,
	}
	if p.LastUsedAt != nil {
		m["last_used_at"] = *p.LastUsedAt
	} else {
		m["last_used_at"] = nil
	}
	return m
}

// ListPasskeys GET /api/v1/profile/passkeys
func (a *API) ListPasskeys(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	u, err := a.store.GetUserByID(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "user not found")
		return
	}
	list, err := a.store.UserPasskeys(u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	out := make([]map[string]interface{}, 0, len(list))
	for _, p := range list {
		out = append(out, passkeyJSON(p))
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"available": a.passkeys != nil,
		"allowed":   !u.FromDirectory(), // directory accounts are signed in by the directory
		"max":       store.MaxPasskeysPerUser,
		"passkeys":  out,
	})
}

// PasskeyRegisterBegin POST /api/v1/profile/passkeys/begin
// Adding a way to sign in needs the current password, so a session left open
// on a shared computer cannot be used to add a passkey for good.
func (a *API) PasskeyRegisterBegin(w http.ResponseWriter, r *http.Request) {
	ps := a.needPasskeys(w)
	if ps == nil {
		return
	}
	claims, _ := auth.ClaimsFromCtx(r.Context())
	u, err := a.store.GetUserByID(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.FromDirectory() {
		writeErr(w, http.StatusForbidden, "your account is signed in through the directory, which does not use passkeys")
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPasskeyBody)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	key := loginKey(r, u.Username)
	if !ps.addTry.Allow(key) {
		writeErr(w, http.StatusTooManyRequests, "too many wrong passwords, try again in a few minutes")
		return
	}
	if !u.CheckPassword(body.Password) {
		ps.addTry.Fail(key)
		writeErr(w, http.StatusForbidden, "that password is not right")
		return
	}
	ps.addTry.Reset(key)
	pu, list, err := a.passkeyUser(u)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	if len(list) >= store.MaxPasskeysPerUser {
		writeErr(w, http.StatusConflict, "you have the most passkeys allowed; remove one first")
		return
	}
	options, err := ps.svc.BeginRegistration(pu)
	if errors.Is(err, passkey.ErrBusy) {
		writeErr(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	if err != nil {
		log.Printf("passkeys: could not start registering for %s: %v", u.Username, err)
		writeErr(w, http.StatusInternalServerError, "could not start adding a passkey")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"options": options})
}

// cleanPasskeyName makes a name safe to show: no control characters, trimmed,
// at most 40 characters, "Passkey" when nothing is left.
func cleanPasskeyName(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 || r == ' ' || r == ' ' {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > 40 {
		s = string([]rune(s)[:40])
	}
	if s == "" {
		return "Passkey"
	}
	return s
}

// PasskeyRegisterFinish POST /api/v1/profile/passkeys/finish?name=...
// The body is the device's answer.
func (a *API) PasskeyRegisterFinish(w http.ResponseWriter, r *http.Request) {
	ps := a.needPasskeys(w)
	if ps == nil {
		return
	}
	claims, _ := auth.ClaimsFromCtx(r.Context())
	u, err := a.store.GetUserByID(claims.UserID)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.FromDirectory() {
		writeErr(w, http.StatusForbidden, "your account is signed in through the directory, which does not use passkeys")
		return
	}
	pu, _, err := a.passkeyUser(u)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxPasskeyBody)
	cred, err := ps.svc.FinishRegistration(pu, r)
	if errors.Is(err, passkey.ErrNoCeremony) {
		writeErr(w, http.StatusConflict, "that request has expired, start again")
		return
	}
	if err != nil {
		log.Printf("passkeys: registering for %s refused: %v", u.Username, err)
		writeErr(w, http.StatusUnprocessableEntity, "the passkey was not accepted")
		return
	}
	tr := make([]string, 0, len(cred.Transport))
	for _, t := range cred.Transport {
		tr = append(tr, string(t))
	}
	saved, err := a.store.AddPasskey(&store.Passkey{
		UserID: u.ID, CredentialID: cred.ID, PublicKey: cred.PublicKey, SignCount: cred.Authenticator.SignCount,
		AAGUID: cred.Authenticator.AAGUID, Transports: tr, BackupEligible: cred.Flags.BackupEligible,
		BackupState: cred.Flags.BackupState, Name: cleanPasskeyName(r.URL.Query().Get("name")),
	})
	switch {
	case errors.Is(err, store.ErrPasskeyExists):
		writeErr(w, http.StatusConflict, "that passkey is already registered")
		return
	case errors.Is(err, store.ErrTooManyPasskeys):
		writeErr(w, http.StatusConflict, "you have the most passkeys allowed; remove one first")
		return
	case err != nil:
		log.Printf("passkeys: could not store a passkey for %s: %v", u.Username, err)
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	log.Printf("passkeys: %s added a passkey", u.Username)
	writeJSON(w, http.StatusCreated, passkeyJSON(saved))
}

// RenamePasskey PATCH /api/v1/profile/passkeys/{id}
func (a *API) RenamePasskey(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var body struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPasskeyBody)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	name := cleanPasskeyName(body.Name)
	switch err := a.store.RenamePasskey(claims.UserID, chi.URLParam(r, "id"), name); {
	case errors.Is(err, store.ErrNoPasskey):
		writeErr(w, http.StatusNotFound, "no such passkey")
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "database error")
	default:
		writeJSON(w, http.StatusOK, map[string]string{"name": name})
	}
}

// DeletePasskey DELETE /api/v1/profile/passkeys/{id}
func (a *API) DeletePasskey(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	switch err := a.store.DeletePasskey(claims.UserID, chi.URLParam(r, "id")); {
	case errors.Is(err, store.ErrNoPasskey):
		writeErr(w, http.StatusNotFound, "no such passkey")
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "database error")
	default:
		log.Printf("passkeys: %s removed a passkey", claims.Username)
		writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
	}
}
