// Package backup writes and reads KoreChat backup files.
//
// A backup is a gzip compressed stream of JSON lines. The first line is a
// Header; every other line is a Record. Writing and reading both stream, so a
// backup with millions of messages never has to fit in memory.
//
// Two scopes exist. A user backup holds one person's own data and settings
// and can only be restored into the account of whoever uploads it. An
// instance backup (admins only) holds every account.
//
// Restoring never deletes anything: it adds what is missing, and can bring
// settings back from the file. Secrets (password hashes, network passwords,
// the directory lookup password) are only ever written sealed under a
// passphrase; without one they are left out.
package backup

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"golang.org/x/crypto/scrypt"

	"github.com/koree/korechat/internal/secrets"
)

const (
	Format        = "korechat-backup"
	Version       = 1 // the newest file format this build reads and writes
	ScopeUser     = "user"
	ScopeInstance = "instance"
)

// Errors a caller can tell apart.
var (
	ErrFormat     = errors.New("this is not a KoreChat backup file")
	ErrNewer      = errors.New("this backup was made by a newer KoreChat than this one")
	ErrScope      = errors.New("this backup is for a different purpose")
	ErrPassphrase = errors.New("the passphrase is wrong, or one is needed")
	ErrTooBig     = errors.New("the backup holds more than this server accepts")
)

// Header is the first line of a backup.
type Header struct {
	Format    string    `json:"format"`
	Version   int       `json:"version"`
	Scope     string    `json:"scope"`
	CreatedAt time.Time `json:"created_at"`
	History   bool      `json:"history"` // message history is included
	Sealed    bool      `json:"sealed"`  // secrets are included, sealed under a passphrase
	Salt      string    `json:"salt,omitempty"`
	Check     string    `json:"check,omitempty"` // sealed constant, so a wrong passphrase is caught early
}

// Record is every other line.
type Record struct {
	T string          `json:"t"`           // what kind of record
	U string          `json:"u,omitempty"` // the account it belongs to (instance backups)
	D json.RawMessage `json:"d"`
}

// Record kinds.
const (
	kUser       = "user"
	kNetwork    = "network"
	kLogSetting = "log_setting"
	kSaved      = "saved"
	kInput      = "input"
	kMarker     = "marker"
	kReaction   = "reaction"
	kMessage    = "message"
	kSetting    = "setting"
	kScheduled  = "scheduled"
)

// UserData is an account. In a user backup only the preferences are used.
type UserData struct {
	Username     string    `json:"username"`
	DisplayName  string    `json:"display_name"`
	Role         string    `json:"role,omitempty"`
	AuthSource   string    `json:"auth_source,omitempty"`
	PasswordHash string    `json:"password_hash,omitempty"` // sealed
	CreatedAt    time.Time `json:"created_at"`

	Theme               string `json:"theme"`
	SidebarCollapsed    string `json:"sidebar_collapsed"`
	SidebarNetworkOrder string `json:"sidebar_network_order"`
	SidebarStarred      string `json:"sidebar_starred"`
	SidebarMuted        string `json:"sidebar_muted"`
	SidebarIgnored      string `json:"sidebar_ignored"`
	DefaultChannels     string `json:"default_channels"`
}

// NetworkData is an IRC network. The ID is the one in the file; restoring
// gives it a new one.
type NetworkData struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Host          string   `json:"host"`
	Port          int      `json:"port"`
	TLS           bool     `json:"tls"`
	TLSInsecure   bool     `json:"tls_insecure"`
	Nick          string   `json:"nick"`
	AltNick       string   `json:"alt_nick"`
	Username      string   `json:"username"`
	Realname      string   `json:"realname"`
	AutoJoin      []string `json:"auto_join"`
	OnConnect     []string `json:"on_connect"`
	JoinedChans   []string `json:"joined_chans"`
	SASLMechanism string   `json:"sasl_mechanism"`
	SASLUsername  string   `json:"sasl_username"`
	RequireSASL   bool     `json:"require_sasl"`
	ClientCert    string   `json:"client_cert"`
	// Sealed:
	Password     string `json:"password,omitempty"`
	SASLPassword string `json:"sasl_password,omitempty"`
	ClientKey    string `json:"client_key,omitempty"`
}

type logSettingData struct {
	Enabled       bool `json:"enabled"`
	RetentionDays int  `json:"retention_days"`
}

type savedData struct {
	NetworkID  string     `json:"network_id"`
	Target     string     `json:"target"`
	MsgID      string     `json:"msgid"`
	Nick       string     `json:"nick"`
	Text       string     `json:"text"`
	MsgTime    time.Time  `json:"msg_time"`
	RemindAt   *time.Time `json:"remind_at,omitempty"`
	RemindedAt *time.Time `json:"reminded_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

type inputData struct {
	NetworkID string    `json:"network_id"`
	Target    string    `json:"target"`
	Text      string    `json:"text"`
	CreatedAt time.Time `json:"created_at"`
}

// scheduledData is a message waiting to be sent later. Only messages that have
// not gone out are kept. On restore they come back as waiting; one whose time
// has passed is then handled as a message missed during downtime.
type scheduledData struct {
	NetworkID string     `json:"network_id"`
	Target    string     `json:"target"`
	Text      string     `json:"text"`
	Action    bool       `json:"action"`
	DueAt     time.Time  `json:"due_at"`
	TZ        string     `json:"tz"`
	WhenBack  bool       `json:"when_back"`
	LatestAt  *time.Time `json:"latest_at,omitempty"`
	OnLatest  string     `json:"on_latest"`
	CreatedAt time.Time  `json:"created_at"`
}

type markerData struct {
	NetworkID string    `json:"network_id"`
	Target    string    `json:"target"`
	CursorTS  time.Time `json:"cursor_ts"`
}

type reactionData struct {
	NetworkID string    `json:"network_id"`
	Target    string    `json:"target"`
	MsgID     string    `json:"msgid"`
	Nick      string    `json:"nick"`
	Emoji     string    `json:"emoji"`
	CreatedAt time.Time `json:"created_at"`
}

type messageData struct {
	NetworkID   string    `json:"network_id"`
	NetworkName string    `json:"network_name"`
	Channel     string    `json:"channel"`
	Nick        string    `json:"nick"`
	Type        string    `json:"type"`
	Text        string    `json:"text"`
	Timestamp   time.Time `json:"timestamp"`
	MsgID       string    `json:"msgid"`
	Target      string    `json:"target"`
	ReplyTo     string    `json:"reply_to"`
	Edited      bool      `json:"edited"`
	Redacted    bool      `json:"redacted"`
}

// SettingData is an instance setting (the directory settings). Secret values
// are sealed.
type SettingData struct {
	Key    string `json:"key"`
	Value  string `json:"value"`
	Secret bool   `json:"secret,omitempty"`
}

// Settings the instance backup carries and the restore accepts. Nothing else
// is read from a file, whatever it says.
var allowedSettings = map[string]bool{"ldap": true, "ldap.bind_password": true}

// ─── sealing under a passphrase ──────────────────────────────────────────────

const checkText = "korechat backup passphrase check"

// Sealer seals values under a key made from a passphrase.
type Sealer struct{ box *secrets.Box }

func deriveBox(passphrase string, salt []byte) (*secrets.Box, error) {
	key, err := scrypt.Key([]byte(passphrase), salt, 1<<15, 8, 1, 32)
	if err != nil {
		return nil, err
	}
	return secrets.New(hex.EncodeToString(key))
}

// newSealer starts a new sealed backup: it picks a salt and returns the
// header fields that let a reader derive the same key.
func newSealer(passphrase string) (*Sealer, string, string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, "", "", err
	}
	box, err := deriveBox(passphrase, salt)
	if err != nil {
		return nil, "", "", err
	}
	check, err := box.Seal(checkText, "backup:check")
	if err != nil {
		return nil, "", "", err
	}
	return &Sealer{box: box}, base64.RawStdEncoding.EncodeToString(salt), check, nil
}

// openSealer reads the key material from a header and checks the passphrase.
func openSealer(h Header, passphrase string) (*Sealer, error) {
	if passphrase == "" {
		return nil, ErrPassphrase
	}
	salt, err := base64.RawStdEncoding.DecodeString(h.Salt)
	if err != nil || len(salt) < 8 {
		return nil, ErrFormat
	}
	box, err := deriveBox(passphrase, salt)
	if err != nil {
		return nil, err
	}
	if got, err := box.Open(h.Check, "backup:check"); err != nil || got != checkText {
		return nil, ErrPassphrase
	}
	return &Sealer{box: box}, nil
}

func (s *Sealer) seal(plain, field string) (string, error) {
	if plain == "" {
		return "", nil
	}
	return s.box.Seal(plain, "backup:"+field)
}

func (s *Sealer) open(sealed, field string) (string, error) {
	if sealed == "" || s == nil {
		// Nothing sealed, or a file with no secrets: there is nothing to read.
		return "", nil
	}
	v, err := s.box.Open(sealed, "backup:"+field)
	if err != nil {
		return "", fmt.Errorf("%w (%s)", ErrFormat, field)
	}
	return v, nil
}
