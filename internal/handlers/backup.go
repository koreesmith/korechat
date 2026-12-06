package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/backup"
	"github.com/koree/korechat/internal/networks"
)

const (
	minBackupPassphrase = 10
	maxBackupUpload     = 8 << 30 // compressed bytes accepted in one restore
)

// connectNew starts the connections for networks a restore created. A seam
// for tests, which must never open a connection to a chat server.
var connectNew = func(a *API, n *networks.Network) { a.bncMgr.AddNetwork(n) }

type exportRequest struct {
	History    bool   `json:"history"`
	Passphrase string `json:"passphrase"`
}

func checkPassphrase(w http.ResponseWriter, p string, required bool) bool {
	if p == "" && !required {
		return true
	}
	if len(p) < minBackupPassphrase {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("the passphrase must be at least %d characters", minBackupPassphrase))
		return false
	}
	return true
}

// busy lets one backup or restore run at a time: they are heavy and a second
// would only compete with the first.
func (a *API) busy(w http.ResponseWriter) bool {
	if !a.backupMu.TryLock() {
		writeErr(w, http.StatusConflict, "another backup or restore is running; try again when it has finished")
		return false
	}
	return true
}

func downloadName(prefix string) string {
	return fmt.Sprintf("%s-%s.korechat-backup.gz", prefix, time.Now().UTC().Format("2006-01-02"))
}

// ExportMyBackup streams the signed-in person's own data and settings. It is
// a POST so the passphrase is never in a URL or a log.
func (a *API) ExportMyBackup(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req exportRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if !checkPassphrase(w, req.Passphrase, false) || !a.busy(w) {
		return
	}
	defer a.backupMu.Unlock()
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+downloadName("korechat-"+safeFile(claims.Username))+`"`)
	w.Header().Set("Cache-Control", "no-store")
	if err := backup.ExportUser(r.Context(), a.store.RawDB(), claims.UserID, w, backup.ExportOptions{History: req.History, Passphrase: req.Passphrase}); err != nil {
		// The status line has gone; all that can be done is to say so.
		log.Printf("backup: export for %s failed: %v", claims.Username, err)
		return
	}
	log.Printf("backup: %s exported their own data (history=%v, secrets=%v)", claims.Username, req.History, req.Passphrase != "")
}

func safeFile(s string) string {
	var b strings.Builder
	for _, c := range s {
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' {
			b.WriteRune(c)
		}
	}
	if b.Len() == 0 {
		return "user"
	}
	return b.String()
}

// AdminExportBackup streams every account. The passphrase is required, since
// the file carries password hashes and network passwords.
func (a *API) AdminExportBackup(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	var req exportRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if !checkPassphrase(w, req.Passphrase, true) || !a.busy(w) {
		return
	}
	defer a.backupMu.Unlock()

	var settings []backup.SettingData
	var note string
	if v, ok, err := a.store.GetSetting(settingLDAP); err == nil && ok {
		settings = append(settings, backup.SettingData{Key: settingLDAP, Value: v.Value})
		if p, ok, err := a.store.GetSetting(settingLDAPPass); err == nil && ok {
			if plain, err := a.box.Open(p.Value, sealContext); err == nil && plain != "" {
				settings = append(settings, backup.SettingData{Key: settingLDAPPass, Value: plain, Secret: true})
			} else {
				note = "the saved directory lookup password could not be read with this server's SETTINGS_KEY, so it is not in the backup"
			}
		}
	}
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+downloadName("korechat-instance")+`"`)
	w.Header().Set("Cache-Control", "no-store")
	if note != "" {
		w.Header().Set("X-Backup-Note", note)
	}
	if err := backup.ExportInstance(r.Context(), a.store.RawDB(), w, backup.ExportOptions{History: req.History, Passphrase: req.Passphrase}, settings); err != nil {
		log.Printf("backup: instance export by %s failed: %v", claims.Username, err)
		return
	}
	log.Printf("backup: %s exported the whole instance (history=%v)", claims.Username, req.History)
}

// restoreForm is what the upload form says besides the file.
type restoreForm struct {
	passphrase    string
	history       bool
	applySettings bool
	dryRun        bool
	existingUsers string
}

// readRestoreForm reads the small fields that come before the file, then
// returns the file part still unread, so a very large upload is streamed.
func readRestoreForm(r *http.Request) (restoreForm, *multipart.Part, error) {
	var f restoreForm
	mr, err := r.MultipartReader()
	if err != nil {
		return f, nil, errors.New("send the backup as a form upload")
	}
	for {
		p, err := mr.NextPart()
		if err != nil {
			return f, nil, errors.New("the form has no file; the file must come last")
		}
		if p.FormName() == "file" {
			return f, p, nil
		}
		v, _ := io.ReadAll(io.LimitReader(p, 4<<10))
		s := string(v)
		switch p.FormName() {
		case "passphrase":
			f.passphrase = s
		case "history":
			f.history, _ = strconv.ParseBool(s)
		case "apply_settings":
			f.applySettings, _ = strconv.ParseBool(s)
		case "dry_run":
			f.dryRun, _ = strconv.ParseBool(s)
		case "existing_users":
			f.existingUsers = s
		}
	}
}

func (a *API) restore(w http.ResponseWriter, r *http.Request, scope string) {
	claims, _ := auth.ClaimsFromCtx(r.Context())
	r.Body = http.MaxBytesReader(w, r.Body, maxBackupUpload)
	f, file, err := readRestoreForm(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if f.existingUsers != "" && f.existingUsers != "skip" && f.existingUsers != "merge" {
		writeErr(w, http.StatusBadRequest, `existing_users must be "skip" or "merge"`)
		return
	}
	if !a.busy(w) {
		return
	}
	defer a.backupMu.Unlock()

	opts := backup.RestoreOptions{
		Scope: scope, UserID: claims.UserID, Passphrase: f.passphrase, DryRun: f.dryRun,
		History: f.history, ApplySettings: f.applySettings, ExistingUsers: f.existingUsers,
	}
	if scope == backup.ScopeInstance && a.box.Enabled() {
		opts.SealSetting = func(plain string) (string, error) { return a.box.Seal(plain, sealContext) }
	}
	rep, err := backup.Restore(r.Context(), a.store.RawDB(), file, opts)
	if err != nil {
		code := http.StatusBadRequest
		switch {
		case errors.Is(err, backup.ErrNewer), errors.Is(err, backup.ErrTooBig):
			code = http.StatusUnprocessableEntity
		case errors.Is(err, backup.ErrFormat), errors.Is(err, backup.ErrScope), errors.Is(err, backup.ErrPassphrase):
		default:
			var mb *http.MaxBytesError
			if errors.As(err, &mb) {
				code = http.StatusRequestEntityTooLarge
			} else {
				log.Printf("backup: restore by %s failed: %v", claims.Username, err)
				code = http.StatusInternalServerError
				err = errors.New("the restore failed and nothing was changed")
			}
		}
		writeErr(w, code, err.Error())
		return
	}
	if !f.dryRun {
		log.Printf("backup: %s restored a %s backup: %d accounts added, %d networks added, %d messages added",
			claims.Username, scope, rep.AccountsCreated, rep.NetworksCreated, rep.MessagesAdded)
		for _, nn := range rep.NewNetwork {
			if st, err := a.store.SessionState(nn.UserID); err != nil || st.Disabled {
				continue
			}
			if n, err := a.store.GetNetwork(nn.UserID, nn.NetworkID); err == nil {
				connectNew(a, n)
			}
		}
		if scope == backup.ScopeInstance && rep.DirectoryApplied {
			if err := a.ApplyLDAP(); err != nil {
				rep.Warnings = append(rep.Warnings, "the restored directory settings do not work here, so directory sign-in stays as it was: "+err.Error())
			}
		}
	}
	writeJSON(w, http.StatusOK, rep)
}

// RestoreMyBackup restores a person's own backup into their own account.
func (a *API) RestoreMyBackup(w http.ResponseWriter, r *http.Request) {
	a.restore(w, r, backup.ScopeUser)
}

// AdminRestoreBackup restores a whole-instance backup.
func (a *API) AdminRestoreBackup(w http.ResponseWriter, r *http.Request) {
	a.restore(w, r, backup.ScopeInstance)
}
