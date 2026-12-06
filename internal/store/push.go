package store

import (
	"database/sql"
	"time"
)

// PushSub is one device's browser push subscription.
type PushSub struct {
	ID          int64
	UserID      string
	Endpoint    string
	P256dh      string
	Auth        string
	Prefs       string // JSON, as the page sent it
	IncludeText bool
	Label       string
	Failures    int
	CreatedAt   time.Time
}

// MaxPushSubsPerUser bounds how many devices one person can register.
const MaxPushSubsPerUser = 10

// SavePushSub adds a device or updates it. The endpoint is unique: a device
// that signs in as someone else takes the subscription over. When a person
// already has the maximum, the oldest is dropped to make room.
func (s *DB) SavePushSub(sub *PushSub) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM push_subscriptions WHERE user_id=$1 AND endpoint<>$2`, sub.UserID, sub.Endpoint).Scan(&n); err != nil {
		return err
	}
	if n >= MaxPushSubsPerUser {
		if _, err := tx.Exec(`DELETE FROM push_subscriptions WHERE id IN (
			SELECT id FROM push_subscriptions WHERE user_id=$1 AND endpoint<>$2 ORDER BY created_at LIMIT $3)`,
			sub.UserID, sub.Endpoint, n-MaxPushSubsPerUser+1); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, prefs, include_text, label)
		VALUES ($1,$2,$3,$4,$5,$6,$7)
		ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth,
			prefs=EXCLUDED.prefs, include_text=EXCLUDED.include_text, label=EXCLUDED.label, failures=0`,
		sub.UserID, sub.Endpoint, sub.P256dh, sub.Auth, sub.Prefs, sub.IncludeText, sub.Label); err != nil {
		return err
	}
	return tx.Commit()
}

// UserPushSubs lists a person's devices.
func (s *DB) UserPushSubs(userID string) ([]*PushSub, error) {
	rows, err := s.db.Query(`SELECT id, user_id, endpoint, p256dh, auth, prefs, include_text, label, failures, created_at
		FROM push_subscriptions WHERE user_id=$1 ORDER BY id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*PushSub
	for rows.Next() {
		p := &PushSub{}
		if err := rows.Scan(&p.ID, &p.UserID, &p.Endpoint, &p.P256dh, &p.Auth, &p.Prefs, &p.IncludeText, &p.Label, &p.Failures, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PushSubByEndpoint finds one of a person's devices; nil when there is none.
func (s *DB) PushSubByEndpoint(userID, endpoint string) (*PushSub, error) {
	p := &PushSub{}
	err := s.db.QueryRow(`SELECT id, user_id, endpoint, p256dh, auth, prefs, include_text, label, failures, created_at
		FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2`, userID, endpoint).
		Scan(&p.ID, &p.UserID, &p.Endpoint, &p.P256dh, &p.Auth, &p.Prefs, &p.IncludeText, &p.Label, &p.Failures, &p.CreatedAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return p, err
}

// DeletePushSub removes one of a person's devices (signing out, turning it off).
func (s *DB) DeletePushSub(userID, endpoint string) error {
	_, err := s.db.Exec(`DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2`, userID, endpoint)
	return err
}

// DeletePushSubID removes a device by its id; used when the browser's push
// service says the subscription is gone.
func (s *DB) DeletePushSubID(id int64) error {
	_, err := s.db.Exec(`DELETE FROM push_subscriptions WHERE id=$1`, id)
	return err
}

// PushSent records that a push reached the push service (failures reset) or
// did not (failures counted). It returns the failure count now.
func (s *DB) PushSent(id int64, ok bool) (int, error) {
	if ok {
		_, err := s.db.Exec(`UPDATE push_subscriptions SET failures=0, last_sent_at=NOW() WHERE id=$1`, id)
		return 0, err
	}
	var n int
	err := s.db.QueryRow(`UPDATE push_subscriptions SET failures=failures+1 WHERE id=$1 RETURNING failures`, id).Scan(&n)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return n, err
}
