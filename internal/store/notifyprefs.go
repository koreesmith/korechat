package store

import (
	"database/sql"
	"time"
)

// UserNotifyPrefs returns a person's saved notification settings (JSON) and
// when they were saved. found is false when they never saved any.
func (s *DB) UserNotifyPrefs(userID string) (prefs string, updated time.Time, found bool, err error) {
	err = s.db.QueryRow(`SELECT prefs, updated_at FROM user_notify_prefs WHERE user_id=$1`, userID).Scan(&prefs, &updated)
	if err == sql.ErrNoRows {
		return "", time.Time{}, false, nil
	}
	if err != nil {
		return "", time.Time{}, false, err
	}
	return prefs, updated, true, nil
}

// SaveUserNotifyPrefs stores a person's notification settings.
func (s *DB) SaveUserNotifyPrefs(userID, prefs string) error {
	_, err := s.db.Exec(`INSERT INTO user_notify_prefs (user_id, prefs) VALUES ($1,$2)
		ON CONFLICT (user_id) DO UPDATE SET prefs=EXCLUDED.prefs, updated_at=NOW()`, userID, prefs)
	return err
}
