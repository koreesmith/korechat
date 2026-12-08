package store

import (
	"database/sql"
	"errors"
	"time"
)

// Limits on what one person can have waiting, so the table cannot grow
// without bound.
const (
	MaxScheduledPerUser = 50
	MaxScheduledAhead   = 90 * 24 * time.Hour
	MaxScheduledBytes   = 400 // one IRC line leaves room for the prefix and target
	// KeepFinished is how long sent, dropped and cancelled messages stay in the list.
	KeepFinished = 24 * time.Hour
)

var (
	ErrScheduleLimit    = errors.New("too many waiting messages")
	ErrScheduleNotFound = errors.New("no such waiting message")
	ErrScheduleState    = errors.New("that message is no longer waiting")
)

// Scheduled is one message waiting to be sent.
type Scheduled struct {
	ID         int64      `json:"id"`
	UserID     string     `json:"-"`
	NetworkID  string     `json:"network_id"`
	Target     string     `json:"target"`
	Text       string     `json:"text"`
	Action     bool       `json:"action"`
	DueAt      time.Time  `json:"due_at"`
	TZ         string     `json:"tz"`
	WhenBack   bool       `json:"when_back"`
	LatestAt   *time.Time `json:"latest_at,omitempty"`
	OnLatest   string     `json:"on_latest"` // send | drop
	Status     string     `json:"status"`
	Note       string     `json:"note,omitempty"`
	Attempts   int        `json:"attempts"`
	RetryAt    *time.Time `json:"retry_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

const schedCols = `id, user_id, network_id, target, text, action, due_at, tz, when_back, latest_at, on_latest, status, note, attempts, retry_at, created_at, finished_at`

func scanSched(r interface{ Scan(...interface{}) error }) (*Scheduled, error) {
	m := &Scheduled{}
	var latest, retry, fin sql.NullTime
	if err := r.Scan(&m.ID, &m.UserID, &m.NetworkID, &m.Target, &m.Text, &m.Action, &m.DueAt, &m.TZ, &m.WhenBack, &latest,
		&m.OnLatest, &m.Status, &m.Note, &m.Attempts, &retry, &m.CreatedAt, &fin); err != nil {
		return nil, err
	}
	if latest.Valid {
		m.LatestAt = &latest.Time
	}
	if retry.Valid {
		m.RetryAt = &retry.Time
	}
	if fin.Valid {
		m.FinishedAt = &fin.Time
	}
	return m, nil
}

// activeStatuses are the ones that count against the limit and can be edited.
const activeStatuses = `('waiting','sending','missed','failed')`

// CreateScheduled stores a message. It fails with ErrScheduleLimit when the
// person already has MaxScheduledPerUser waiting.
func (s *DB) CreateScheduled(m *Scheduled) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var n int
	// Serialise a person's creates so two at once cannot both slip under the limit.
	if _, err := tx.Exec(`SELECT 1 FROM users WHERE id=$1 FOR UPDATE`, m.UserID); err != nil {
		return err
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM scheduled_messages WHERE user_id=$1 AND status IN `+activeStatuses, m.UserID).Scan(&n); err != nil {
		return err
	}
	if n >= MaxScheduledPerUser {
		return ErrScheduleLimit
	}
	if m.OnLatest == "" {
		m.OnLatest = "send"
	}
	err = tx.QueryRow(`INSERT INTO scheduled_messages (user_id, network_id, target, text, action, due_at, tz, when_back, latest_at, on_latest)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, status, created_at`,
		m.UserID, m.NetworkID, m.Target, m.Text, m.Action, m.DueAt.UTC(), m.TZ, m.WhenBack, m.LatestAt, m.OnLatest).Scan(&m.ID, &m.Status, &m.CreatedAt)
	if err != nil {
		return err
	}
	return tx.Commit()
}

// ListScheduled is a person's messages: the ones still to go, and those that
// finished in the last KeepFinished. Oldest due first.
func (s *DB) ListScheduled(userID string, now time.Time) ([]*Scheduled, error) {
	rows, err := s.db.Query(`SELECT `+schedCols+` FROM scheduled_messages
		WHERE user_id=$1 AND (status IN `+activeStatuses+` OR finished_at > $2)
		ORDER BY due_at, id`, userID, now.Add(-KeepFinished))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Scheduled{}
	for rows.Next() {
		m, err := scanSched(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// GetScheduled returns one of a person's messages.
func (s *DB) GetScheduled(userID string, id int64) (*Scheduled, error) {
	m, err := scanSched(s.db.QueryRow(`SELECT `+schedCols+` FROM scheduled_messages WHERE id=$1 AND user_id=$2`, id, userID))
	if err == sql.ErrNoRows {
		return nil, ErrScheduleNotFound
	}
	return m, err
}

// UpdateScheduled changes what a still-waiting (or missed or failed) message
// says and when it goes, and puts it back to waiting with fresh attempts.
func (s *DB) UpdateScheduled(m *Scheduled) error {
	res, err := s.db.Exec(`UPDATE scheduled_messages SET text=$3, action=$4, due_at=$5, tz=$6, when_back=$7, latest_at=$8, on_latest=$9,
		status='waiting', note='', attempts=0, retry_at=NULL, finished_at=NULL
		WHERE id=$1 AND user_id=$2 AND status IN ('waiting','missed','failed')`,
		m.ID, m.UserID, m.Text, m.Action, m.DueAt.UTC(), m.TZ, m.WhenBack, m.LatestAt, m.OnLatest)
	return oneRow(res, err)
}

// SendScheduledNow makes a message due right away.
func (s *DB) SendScheduledNow(userID string, id int64, now time.Time) error {
	res, err := s.db.Exec(`UPDATE scheduled_messages SET due_at=$3, when_back=FALSE, latest_at=NULL, status='waiting', note='',
		attempts=0, retry_at=NULL, finished_at=NULL
		WHERE id=$1 AND user_id=$2 AND status IN ('waiting','missed','failed')`, id, userID, now.UTC())
	return oneRow(res, err)
}

// CancelScheduled removes a message that has not gone out.
func (s *DB) CancelScheduled(userID string, id int64) error {
	res, err := s.db.Exec(`DELETE FROM scheduled_messages WHERE id=$1 AND user_id=$2 AND status IN ('waiting','missed','failed')`, id, userID)
	return oneRow(res, err)
}

// DeleteFinishedScheduled removes a sent or dropped entry from the list.
func (s *DB) DeleteFinishedScheduled(userID string, id int64) error {
	res, err := s.db.Exec(`DELETE FROM scheduled_messages WHERE id=$1 AND user_id=$2 AND status IN ('sent','dropped')`, id, userID)
	return oneRow(res, err)
}

func oneRow(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrScheduleNotFound
	}
	return nil
}

// DueScheduled lists waiting messages whose time has come (and whose next
// retry, if any, has too). Across all people, oldest first.
func (s *DB) DueScheduled(now time.Time, limit int) ([]*Scheduled, error) {
	rows, err := s.db.Query(`SELECT `+schedCols+` FROM scheduled_messages
		WHERE status='waiting' AND due_at <= $1 AND (retry_at IS NULL OR retry_at <= $1)
		ORDER BY due_at, id LIMIT $2`, now.UTC(), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Scheduled
	for rows.Next() {
		m, err := scanSched(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ClaimScheduled marks a waiting message as being sent, so only one sender
// handles it. false when someone else got it or it changed.
func (s *DB) ClaimScheduled(id int64) (bool, error) {
	res, err := s.db.Exec(`UPDATE scheduled_messages SET status='sending' WHERE id=$1 AND status='waiting'`, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// ReleaseScheduled gives a claimed message back to waiting, to look again at
// retryAt. countAttempt is false for a message only held for someone to come
// back, which is not a failed try.
func (s *DB) ReleaseScheduled(id int64, retryAt time.Time, note string, countAttempt bool) error {
	n := 0
	if countAttempt {
		n = 1
	}
	_, err := s.db.Exec(`UPDATE scheduled_messages SET status='waiting', attempts=attempts+$4, retry_at=$2, note=$3 WHERE id=$1`, id, retryAt.UTC(), note, n)
	return err
}

// FinishScheduled records how a message ended: sent, missed, failed or dropped.
func (s *DB) FinishScheduled(id int64, status, note string, now time.Time) error {
	_, err := s.db.Exec(`UPDATE scheduled_messages SET status=$2, note=$3, finished_at=$4 WHERE id=$1`, id, status, note, now.UTC())
	return err
}

// ResetStuckScheduled puts messages left in "sending" by a crash back to
// waiting. Called when the sender starts.
func (s *DB) ResetStuckScheduled() error {
	_, err := s.db.Exec(`UPDATE scheduled_messages SET status='waiting' WHERE status='sending'`)
	return err
}

// PurgeScheduled removes finished entries older than KeepFinished.
func (s *DB) PurgeScheduled(now time.Time) error {
	_, err := s.db.Exec(`DELETE FROM scheduled_messages WHERE status IN ('sent','dropped') AND finished_at < $1`, now.Add(-KeepFinished).UTC())
	return err
}

// SchedulePolicy is what to do with a message found overdue after downtime:
// "flag" (ask the person) or "send" (send it late).
func (s *DB) SchedulePolicy(userID string) (string, error) {
	var p string
	err := s.db.QueryRow(`SELECT late_policy FROM schedule_settings WHERE user_id=$1`, userID).Scan(&p)
	if err == sql.ErrNoRows {
		return "flag", nil
	}
	return p, err
}

func (s *DB) SetSchedulePolicy(userID, policy string) error {
	_, err := s.db.Exec(`INSERT INTO schedule_settings (user_id, late_policy) VALUES ($1,$2)
		ON CONFLICT (user_id) DO UPDATE SET late_policy=EXCLUDED.late_policy`, userID, policy)
	return err
}
