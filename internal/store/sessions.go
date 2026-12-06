package store

import (
	"database/sql"
	"errors"
	"time"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/users"
)

// SessionState is what the server checks about a person on each request:
// whether they still exist, are switched on, their current role, and the
// moment before which sessions no longer count.
func (s *DB) SessionState(userID string) (auth.SessionState, error) {
	var (
		role      string
		disabled  sql.NullTime
		validFrom sql.NullTime
	)
	err := s.db.QueryRow(`SELECT role, disabled_at, sessions_valid_from FROM users WHERE id=$1`, userID).
		Scan(&role, &disabled, &validFrom)
	if err == sql.ErrNoRows {
		return auth.SessionState{}, nil // Exists is false
	}
	if err != nil {
		return auth.SessionState{}, err
	}
	st := auth.SessionState{Exists: true, Role: role, Disabled: disabled.Valid}
	if validFrom.Valid {
		st.ValidFrom = validFrom.Time
	}
	return st, nil
}

// DisableUser switches an account off and ends every session it has. The
// account, its networks and its history stay.
func (s *DB) DisableUser(userID string) error {
	_, err := s.db.Exec(`UPDATE users SET disabled_at = NOW(), sessions_valid_from = NOW() WHERE id=$1`, userID)
	return err
}

// EnableUser switches an account back on. Sessions ended earlier stay ended.
func (s *DB) EnableUser(userID string) error {
	_, err := s.db.Exec(`UPDATE users SET disabled_at = NULL WHERE id=$1`, userID)
	return err
}

// RevokeSessions ends every session the person has now, so they sign in again.
func (s *DB) RevokeSessions(userID string) error {
	_, err := s.db.Exec(`UPDATE users SET sessions_valid_from = NOW() WHERE id=$1`, userID)
	return err
}

// MarkDirectoryChecked records that the directory confirmed this person now.
func (s *DB) MarkDirectoryChecked(userID string) error {
	_, err := s.db.Exec(`UPDATE users SET directory_checked_at = NOW() WHERE id=$1`, userID)
	return err
}

// UserState is the switched-off and last-confirmed times shown to admins.
type UserState struct {
	DisabledAt *time.Time `json:"disabled_at"`
	CheckedAt  *time.Time `json:"directory_checked_at"`
}

// UserStates returns UserState for everyone, keyed by user id.
func (s *DB) UserStates() (map[string]UserState, error) {
	rows, err := s.db.Query(`SELECT id, disabled_at, directory_checked_at FROM users`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]UserState{}
	for rows.Next() {
		var (
			id  string
			d   sql.NullTime
			chk sql.NullTime
		)
		if err := rows.Scan(&id, &d, &chk); err != nil {
			return nil, err
		}
		var st UserState
		if d.Valid {
			t := d.Time
			st.DisabledAt = &t
		}
		if chk.Valid {
			t := chk.Time
			st.CheckedAt = &t
		}
		out[id] = st
	}
	return out, rows.Err()
}

// DirectoryUsers lists the accounts the directory is responsible for.
func (s *DB) DirectoryUsers() ([]*users.User, error) {
	all, err := s.ListUsers()
	if err != nil {
		return nil, err
	}
	var out []*users.User
	for _, u := range all {
		if u.FromDirectory() {
			out = append(out, u)
		}
	}
	return out, nil
}

// ErrNotLocal means the account is not a local one, so there is nothing to move.
var ErrNotLocal = errors.New("this account is already a directory account")

// ErrLastAdmin means the change would leave no administrator at all.
var ErrLastAdmin = errors.New("this would leave no administrator")

// MoveToDirectory turns a local account into a directory account in one step:
// the stored password goes, the passkeys go (a directory account cannot use
// them), every session ends, and the name and role follow the directory. The
// account keeps its id, so networks, history, saved items and settings stay.
// It refuses when the account is not local, and when it would take the last
// administrator's role away.
func (s *DB) MoveToDirectory(userID, displayName string, role users.Role) (*users.User, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	// One move at a time, so two of them cannot both see "another admin exists".
	if _, err := tx.Exec(`SELECT pg_advisory_xact_lock(7214)`); err != nil {
		return nil, err
	}
	var source, current string
	if err := tx.QueryRow(`SELECT auth_source, role FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&source, &current); err != nil {
		return nil, err
	}
	if source != users.SourceLocal {
		return nil, ErrNotLocal
	}
	if role == "" {
		role = users.Role(current)
	}
	if current == string(users.RoleAdmin) && role != users.RoleAdmin {
		var others int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM users WHERE role='admin' AND id<>$1 AND disabled_at IS NULL`, userID).Scan(&others); err != nil {
			return nil, err
		}
		if others == 0 {
			return nil, ErrLastAdmin
		}
	}
	if _, err := tx.Exec(`UPDATE users SET auth_source=$1, password_hash='', role=$2,
		display_name = CASE WHEN $3 <> '' THEN $3 ELSE display_name END,
		directory_checked_at=NOW(), sessions_valid_from=NOW(), updated_at=NOW() WHERE id=$4`,
		users.SourceLDAP, string(role), displayName, userID); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`DELETE FROM passkeys WHERE user_id=$1`, userID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetUserByID(userID)
}

// LocalAdminCount is how many switched-on local accounts are administrators:
// the ones who can still sign in when the directory is down.
func (s *DB) LocalAdminCount() (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE role='admin' AND auth_source=$1 AND disabled_at IS NULL`, users.SourceLocal).Scan(&n)
	return n, err
}

// LocalUsers lists the local accounts, for the administrator's preview of a
// move to the directory.
func (s *DB) LocalUsers() ([]*users.User, error) {
	all, err := s.ListUsers()
	if err != nil {
		return nil, err
	}
	out := all[:0]
	for _, u := range all {
		if !u.FromDirectory() {
			out = append(out, u)
		}
	}
	return out, nil
}
