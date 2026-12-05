package store

import (
	"database/sql"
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
