package store

import (
	"database/sql"
	"time"
)

// Setting is one saved administrator setting.
type Setting struct {
	Value     string
	UpdatedAt time.Time
	UpdatedBy string
}

// GetSetting returns a saved setting, and false when there is none.
func (s *DB) GetSetting(key string) (Setting, bool, error) {
	var v Setting
	err := s.db.QueryRow(`SELECT value, updated_at, updated_by FROM app_settings WHERE key=$1`, key).
		Scan(&v.Value, &v.UpdatedAt, &v.UpdatedBy)
	if err == sql.ErrNoRows {
		return Setting{}, false, nil
	}
	return v, err == nil, err
}

// PutSetting saves or replaces a setting and records who did it.
func (s *DB) PutSetting(key, value, by string) error {
	_, err := s.db.Exec(`INSERT INTO app_settings (key, value, updated_by) VALUES ($1,$2,$3)
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=NOW()`, key, value, by)
	return err
}

// DeleteSetting removes a saved setting. Removing one that is not there is fine.
func (s *DB) DeleteSetting(key string) error {
	_, err := s.db.Exec(`DELETE FROM app_settings WHERE key=$1`, key)
	return err
}
