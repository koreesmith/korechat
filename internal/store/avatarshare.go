package store

import "database/sql"

// AvatarShared reports whether this person's avatar may be published to the
// IRC networks they use. It is on unless they switched it off; a person who
// does not exist counts as off.
func (s *DB) AvatarShared(userID string) (bool, error) {
	var on bool
	err := s.db.QueryRow(`SELECT share_avatar FROM users WHERE id=$1`, userID).Scan(&on)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return on, err
}

// SetAvatarShared records the person's choice.
func (s *DB) SetAvatarShared(userID string, on bool) error {
	_, err := s.db.Exec(`UPDATE users SET share_avatar=$1 WHERE id=$2`, on, userID)
	return err
}
