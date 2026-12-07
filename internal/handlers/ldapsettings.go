package handlers

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/certs"
	"github.com/koree/korechat/internal/config"
	"github.com/koree/korechat/internal/ldapauth"
	"github.com/koree/korechat/internal/secrets"
)

const (
	settingLDAP     = "ldap"
	settingLDAPPass = "ldap.bind_password"
	sealContext     = "ldap.bind_password"
)

// ldapMaker builds a directory client from settings. Tests replace it.
var ldapMaker = func(c config.LDAP) (Directory, error) { return ldapauth.New(c) }

// SetLDAPSettings tells the API what the environment set (those settings are
// locked) and how to seal a saved lookup password, then applies the settings
// in force: the environment plus anything saved from the admin panel.
func (a *API) SetLDAPSettings(env config.LDAP, box *secrets.Box) error {
	a.ldapEnv, a.box = env, box
	return a.ApplyLDAP()
}

// savedLDAP reads what the admin panel saved. A missing or damaged saved
// password is reported as "" so sign-in is not blocked by a bad row.
func (a *API) savedLDAP() (saved config.LDAPSaved, password string, hasPassword bool, err error) {
	row, ok, err := a.store.GetSetting(settingLDAP)
	if err != nil {
		return saved, "", false, err
	}
	if ok {
		if err := json.Unmarshal([]byte(row.Value), &saved); err != nil {
			log.Printf("ldap: saved settings are unreadable and are ignored: %v", err)
			saved = config.LDAPSaved{}
		}
	}
	prow, ok, err := a.store.GetSetting(settingLDAPPass)
	if err != nil || !ok {
		return saved, "", false, err
	}
	hasPassword = true
	if !a.box.Enabled() {
		log.Printf("ldap: a lookup password is saved but SETTINGS_KEY is not set, so it cannot be used")
		return saved, "", true, nil
	}
	pw, err := a.box.Open(prow.Value, sealContext)
	if err != nil {
		log.Printf("ldap: the saved lookup password cannot be opened (%v); set the key it was saved with, or save the password again", err)
		return saved, "", true, nil
	}
	return saved, pw, true, nil
}

// effectiveLDAP is what is in force right now.
func (a *API) effectiveLDAP() (config.LDAP, error) {
	saved, pw, _, err := a.savedLDAP()
	if err != nil {
		return config.LDAP{}, err
	}
	return config.MergeLDAP(a.ldapEnv, saved, pw), nil
}

// ApplyLDAP makes the settings in force take effect without a restart: it
// builds a new client, swaps it in, and updates the re-check schedule. With
// no URL, directory sign-in is switched off. If the settings do not work the
// old client stays and the error is returned.
func (a *API) ApplyLDAP() error {
	eff, err := a.effectiveLDAP()
	if err != nil {
		return err
	}
	if !eff.Enabled() {
		a.SetDirectory(nil)
		a.SetRecheckInterval(0)
		return nil
	}
	if err := eff.Validate(); err != nil {
		return err
	}
	d, err := ldapMaker(eff)
	if err != nil {
		return err
	}
	a.SetDirectory(d)
	a.SetRecheckInterval(eff.RecheckEvery)
	return nil
}

// ldapSettingsView is what the admin page shows. Never the password.
type ldapSettingsView struct {
	config.LDAPSaved
	Enabled          bool            `json:"enabled"`
	Locked           map[string]bool `json:"locked"`             // set by the environment; cannot be changed here
	PasswordSet      bool            `json:"bind_password_set"`  // a lookup password is in use
	PasswordFrom     string          `json:"bind_password_from"` // "environment", "saved" or ""
	CanSavePassword  bool            `json:"can_save_password"`  // SETTINGS_KEY is set
	SavedAt          *time.Time      `json:"saved_at,omitempty"`
	SavedBy          string          `json:"saved_by,omitempty"`
	AllowPlaintext   bool            `json:"allow_plaintext"` // environment only
	HasCAFile        bool            `json:"has_ca_file"`     // environment only
	CACerts          []certs.Info    `json:"ca_certs"`        // what the pasted certificate says about itself
	HasSavedSettings bool            `json:"has_saved_settings"`
}

func viewOf(eff config.LDAP) config.LDAPSaved {
	tls := eff.StartTLS
	secs := int(eff.RecheckEvery.Seconds())
	return config.LDAPSaved{
		URL: eff.URL, BindDN: eff.BindDN, UserBase: eff.UserBase, UserFilter: eff.UserFilter,
		UsernameAttr: eff.UsernameAttr, DisplayAttr: eff.DisplayAttr, AllowFilter: eff.AllowFilter,
		AdminFilter: eff.AdminFilter, GroupBase: eff.GroupBase, StartTLS: &tls, RecheckSecond: &secs,
		CACert: eff.CACertPEM,
	}
}

// AdminLDAPSettings GET /api/v1/admin/ldap/settings
func (a *API) AdminLDAPSettings(w http.ResponseWriter, r *http.Request) {
	_, _, hasPW, err := a.savedLDAP()
	eff, err2 := a.effectiveLDAP()
	if err != nil || err2 != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the settings")
		return
	}
	v := ldapSettingsView{
		LDAPSaved: viewOf(eff), Enabled: eff.Enabled(), Locked: a.ldapEnv.Locked,
		CanSavePassword: a.box.Enabled(), AllowPlaintext: eff.AllowPlaintext, HasCAFile: eff.CAFile != "",
	}
	if v.Locked == nil {
		v.Locked = map[string]bool{}
	}
	if parsed, err := certs.Parse(eff.CACertPEM, time.Now()); err == nil {
		v.CACerts = certs.Describe(parsed)
	} else {
		v.CACerts = []certs.Info{} // saved earlier, expired since: shown as none
	}
	switch {
	case a.ldapEnv.Locked["bind_password"] && a.ldapEnv.BindPassword != "":
		v.PasswordSet, v.PasswordFrom = true, "environment"
	case hasPW:
		v.PasswordSet, v.PasswordFrom = true, "saved"
	}
	if row, ok, _ := a.store.GetSetting(settingLDAP); ok {
		t := row.UpdatedAt
		v.SavedAt, v.SavedBy, v.HasSavedSettings = &t, row.UpdatedBy, true
	}
	writeJSON(w, http.StatusOK, v)
}

type ldapSettingsBody struct {
	config.LDAPSaved
	BindPassword      *string `json:"bind_password"`       // nil or "" keeps what is there
	ClearBindPassword bool    `json:"clear_bind_password"` // remove the saved password
	Username          string  `json:"username"`            // for the test: look this person up
}

// candidate works out the settings that saving this body would give, without
// saving anything. Locked settings in the body are ignored.
func (a *API) candidate(b ldapSettingsBody) (config.LDAP, config.LDAPSaved, string, error) {
	saved := b.LDAPSaved.Clean()
	_, curPW, _, err := a.savedLDAP()
	if err != nil {
		return config.LDAP{}, saved, "", err
	}
	pw := curPW
	switch {
	case b.ClearBindPassword:
		pw = ""
	case b.BindPassword != nil && *b.BindPassword != "":
		pw = *b.BindPassword
	}
	return config.MergeLDAP(a.ldapEnv, saved, pw), saved, pw, nil
}

func decodeSettings(w http.ResponseWriter, r *http.Request) (ldapSettingsBody, bool) {
	var b ldapSettingsBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&b); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return b, false
	}
	return b, true
}

// AdminLDAPSave PUT /api/v1/admin/ldap/settings
func (a *API) AdminLDAPSave(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	b, ok := decodeSettings(w, r)
	if !ok {
		return
	}
	newPW := b.BindPassword != nil && *b.BindPassword != "" && !a.ldapEnv.Locked["bind_password"]
	if newPW && !a.box.Enabled() {
		writeErr(w, http.StatusConflict, "to save the lookup password here, set SETTINGS_KEY in the server's environment (openssl rand -hex 32) and restart; or set LDAP_BIND_PASSWORD instead")
		return
	}
	cand, saved, _, err := a.candidate(b)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the current settings")
		return
	}
	if cand.Enabled() {
		if err := cand.Validate(); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		if _, err := ldapMaker(cand); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	before, _ := a.effectiveLDAP()
	// Save the password first: if that fails nothing else has changed.
	switch {
	case b.ClearBindPassword && !a.ldapEnv.Locked["bind_password"]:
		if err := a.store.DeleteSetting(settingLDAPPass); err != nil {
			writeErr(w, http.StatusInternalServerError, "could not save")
			return
		}
	case newPW:
		sealed, err := a.box.Seal(*b.BindPassword, sealContext)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "could not seal the password")
			return
		}
		if err := a.store.PutSetting(settingLDAPPass, sealed, claims.Username); err != nil {
			writeErr(w, http.StatusInternalServerError, "could not save")
			return
		}
	}
	raw, _ := json.Marshal(saved)
	if err := a.store.PutSetting(settingLDAP, string(raw), claims.Username); err != nil {
		writeErr(w, http.StatusInternalServerError, "could not save")
		return
	}
	if err := a.ApplyLDAP(); err != nil {
		writeErr(w, http.StatusInternalServerError, "saved, but could not apply: "+err.Error())
		return
	}
	// Names of what changed, never values and never the password.
	log.Printf("ldap: settings saved by %s: changed %s%s", claims.Username, changedFields(before, cand),
		map[bool]string{true: ", lookup password replaced", false: ""}[newPW])
	a.AdminLDAPSettings(w, r)
}

// AdminLDAPTestSettings POST /api/v1/admin/ldap/settings/test
// Tries the settings in the body without saving them.
func (a *API) AdminLDAPTestSettings(w http.ResponseWriter, r *http.Request) {
	b, ok := decodeSettings(w, r)
	if !ok {
		return
	}
	cand, _, _, err := a.candidate(b)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the current settings")
		return
	}
	if !cand.Enabled() {
		writeErr(w, http.StatusBadRequest, "enter a server address (LDAP_URL) to test")
		return
	}
	if err := cand.Validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	d, err := ldapMaker(cand)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	writeJSON(w, http.StatusOK, d.Test(ctx, strings.TrimSpace(b.Username)))
}

// AdminLDAPBrowse POST /api/v1/admin/ldap/settings/browse
// Lists the groups and the field names of the directory the settings in the
// body point at, so they can be chosen from lists. Nothing is saved or changed.
func (a *API) AdminLDAPBrowse(w http.ResponseWriter, r *http.Request) {
	b, ok := decodeSettings(w, r)
	if !ok {
		return
	}
	cand, _, _, err := a.candidate(b)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not read the current settings")
		return
	}
	if !cand.Enabled() {
		writeErr(w, http.StatusBadRequest, "enter a server address first")
		return
	}
	if err := cand.Validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	d, err := ldapMaker(cand)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	out, err := d.Browse(ctx)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// AdminLDAPReset DELETE /api/v1/admin/ldap/settings
// Forgets everything saved from the admin panel, leaving the environment.
func (a *API) AdminLDAPReset(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	for _, k := range []string{settingLDAP, settingLDAPPass} {
		if err := a.store.DeleteSetting(k); err != nil {
			writeErr(w, http.StatusInternalServerError, "could not remove the saved settings")
			return
		}
	}
	if err := a.ApplyLDAP(); err != nil {
		writeErr(w, http.StatusInternalServerError, "removed, but the remaining settings do not work: "+err.Error())
		return
	}
	log.Printf("ldap: saved settings removed by %s", claims.Username)
	a.AdminLDAPSettings(w, r)
}

// changedFields names the settings that differ, for the log.
func changedFields(before, after config.LDAP) string {
	var out []string
	pairs := map[string][2]interface{}{
		"url": {before.URL, after.URL}, "bind_dn": {before.BindDN, after.BindDN}, "user_base": {before.UserBase, after.UserBase},
		"user_filter": {before.UserFilter, after.UserFilter}, "username_attr": {before.UsernameAttr, after.UsernameAttr},
		"display_attr": {before.DisplayAttr, after.DisplayAttr}, "allow_filter": {before.AllowFilter, after.AllowFilter},
		"admin_filter": {before.AdminFilter, after.AdminFilter}, "group_base": {before.GroupBase, after.GroupBase},
		"starttls": {before.StartTLS, after.StartTLS}, "recheck": {before.RecheckEvery, after.RecheckEvery},
		"ca_cert": {before.CACertPEM, after.CACertPEM},
	}
	for k, v := range pairs {
		if !reflect.DeepEqual(v[0], v[1]) {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	if len(out) == 0 {
		return "nothing"
	}
	return strings.Join(out, ", ")
}
