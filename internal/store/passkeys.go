package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

// Passkey is one WebAuthn credential a person can sign in with. Only the
// public half is kept.
type Passkey struct {
	ID             string
	UserID         string
	CredentialID   []byte
	PublicKey      []byte
	SignCount      uint32
	AAGUID         []byte
	Transports     []string
	BackupEligible bool
	BackupState    bool
	Name           string
	CreatedAt      time.Time
	LastUsedAt     *time.Time
}

// MaxPasskeysPerUser bounds how many one person can register.
const MaxPasskeysPerUser = 20

var (
	// ErrTooManyPasskeys is returned when a person already has the maximum.
	ErrTooManyPasskeys = errors.New("too many passkeys")
	// ErrPasskeyExists is returned when the credential is already registered.
	ErrPasskeyExists = errors.New("passkey already registered")
	// ErrNoPasskey is returned when a person has no such passkey.
	ErrNoPasskey = errors.New("no such passkey")
)

func newPasskeyID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

const passkeyCols = `id, user_id, credential_id, public_key, sign_count, aaguid, transports, backup_eligible, backup_state, name, created_at, last_used_at`

func scanPasskey(sc interface{ Scan(...interface{}) error }) (*Passkey, error) {
	var p Passkey
	var sc32 int64
	var tr string
	var last sql.NullTime
	if err := sc.Scan(&p.ID, &p.UserID, &p.CredentialID, &p.PublicKey, &sc32, &p.AAGUID, &tr, &p.BackupEligible, &p.BackupState, &p.Name, &p.CreatedAt, &last); err != nil {
		return nil, err
	}
	p.SignCount = uint32(sc32)
	if tr != "" {
		p.Transports = strings.Split(tr, ",")
	}
	if last.Valid {
		t := last.Time
		p.LastUsedAt = &t
	}
	return &p, nil
}

// AddPasskey stores a new credential for a person.
func (s *DB) AddPasskey(p *Passkey) (*Passkey, error) {
	id, err := newPasskeyID()
	if err != nil {
		return nil, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM passkeys WHERE user_id=$1`, p.UserID).Scan(&n); err != nil {
		return nil, err
	}
	if n >= MaxPasskeysPerUser {
		return nil, ErrTooManyPasskeys
	}
	var taken bool
	if err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM passkeys WHERE credential_id=$1)`, p.CredentialID).Scan(&taken); err != nil {
		return nil, err
	}
	if taken {
		return nil, ErrPasskeyExists
	}
	row := tx.QueryRow(`INSERT INTO passkeys (id, user_id, credential_id, public_key, sign_count, aaguid, transports, backup_eligible, backup_state, name)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING `+passkeyCols,
		id, p.UserID, p.CredentialID, p.PublicKey, int64(p.SignCount), p.AAGUID, strings.Join(p.Transports, ","), p.BackupEligible, p.BackupState, p.Name)
	out, err := scanPasskey(row)
	if err != nil {
		return nil, err
	}
	return out, tx.Commit()
}

// UserPasskeys lists a person's passkeys, oldest first.
func (s *DB) UserPasskeys(userID string) ([]*Passkey, error) {
	rows, err := s.db.Query(`SELECT `+passkeyCols+` FROM passkeys WHERE user_id=$1 ORDER BY created_at, id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Passkey
	for rows.Next() {
		p, err := scanPasskey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PasskeyByCredential finds a passkey from the id the authenticator reports.
func (s *DB) PasskeyByCredential(credentialID []byte) (*Passkey, error) {
	p, err := scanPasskey(s.db.QueryRow(`SELECT `+passkeyCols+` FROM passkeys WHERE credential_id=$1`, credentialID))
	if err == sql.ErrNoRows {
		return nil, ErrNoPasskey
	}
	return p, err
}

// RecordPasskeyUse stores the new counter and backup state after a sign-in.
func (s *DB) RecordPasskeyUse(id string, signCount uint32, backupState bool) error {
	_, err := s.db.Exec(`UPDATE passkeys SET sign_count=$2, backup_state=$3, last_used_at=NOW() WHERE id=$1`, id, int64(signCount), backupState)
	return err
}

// RenamePasskey changes a person's own passkey's name.
func (s *DB) RenamePasskey(userID, id, name string) error {
	res, err := s.db.Exec(`UPDATE passkeys SET name=$3 WHERE id=$1 AND user_id=$2`, id, userID, name)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNoPasskey
	}
	return nil
}

// DeletePasskey removes a person's own passkey.
func (s *DB) DeletePasskey(userID, id string) error {
	res, err := s.db.Exec(`DELETE FROM passkeys WHERE id=$1 AND user_id=$2`, id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNoPasskey
	}
	return nil
}
