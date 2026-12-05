package store

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxSavedText  = 2000
	MaxSavedItems = 500
)

// SavedItem is a message a person kept for later, with an optional reminder.
type SavedItem struct {
	ID         int64      `json:"id"`
	NetworkID  string     `json:"network_id"`
	Target     string     `json:"target"`
	MsgID      string     `json:"msgid"`
	Nick       string     `json:"nick"`
	Text       string     `json:"text"`
	MsgTime    *time.Time `json:"msg_time,omitempty"`
	RemindAt   *time.Time `json:"remind_at,omitempty"`
	RemindedAt *time.Time `json:"reminded_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

// Reminder says how a SavedItem's reminder change is applied.
type Reminder int

const (
	KeepReminder  Reminder = iota // leave any reminder as it is
	SetReminder                   // remind at the given time
	ClearReminder                 // remove the reminder
)

func clipText(s string) string {
	if utf8.RuneCountInString(s) <= maxSavedText {
		return s
	}
	return string([]rune(s)[:maxSavedText])
}

// SaveItem keeps a message, or updates the reminder on one already kept. The
// message itself is copied, so it stays after the log is pruned.
func (s *DB) SaveItem(userID string, it *SavedItem, mode Reminder, at *time.Time) (*SavedItem, error) {
	if it.NetworkID == "" || it.MsgID == "" || it.Target == "" {
		return nil, errors.New("network_id, target and msgid are required")
	}
	if mode == SetReminder && at == nil {
		return nil, errors.New("a reminder needs a time")
	}
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM saved_items WHERE user_id=$1`, userID).Scan(&n); err != nil {
		return nil, err
	}
	if n >= MaxSavedItems {
		var exists bool
		s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM saved_items WHERE user_id=$1 AND network_id=$2 AND msgid=$3)`,
			userID, it.NetworkID, it.MsgID).Scan(&exists)
		if !exists {
			return nil, errors.New("too many saved items, remove some first")
		}
	}
	var remind *time.Time
	switch mode {
	case SetReminder:
		t := at.UTC()
		remind = &t
	}
	row := s.db.QueryRow(`
		INSERT INTO saved_items (user_id, network_id, target, msgid, nick, text, msg_time, remind_at)
		VALUES ($1,$2,lower($3),$4,$5,$6,$7,$8)
		ON CONFLICT (user_id, network_id, msgid) DO UPDATE SET
		  remind_at   = CASE $9::int WHEN 0 THEN saved_items.remind_at WHEN 1 THEN EXCLUDED.remind_at ELSE NULL END,
		  reminded_at = CASE $9::int WHEN 0 THEN saved_items.reminded_at ELSE NULL END
		RETURNING id, network_id, target, msgid, nick, text, msg_time, remind_at, reminded_at, created_at`,
		userID, it.NetworkID, it.Target, it.MsgID, strings.TrimSpace(it.Nick), clipText(it.Text), it.MsgTime, remind, int(mode))
	return scanSaved(row.Scan)
}

func scanSaved(scan func(...interface{}) error) (*SavedItem, error) {
	x := &SavedItem{}
	err := scan(&x.ID, &x.NetworkID, &x.Target, &x.MsgID, &x.Nick, &x.Text, &x.MsgTime, &x.RemindAt, &x.RemindedAt, &x.CreatedAt)
	return x, err
}

// ListSaved returns a person's saved items, newest first.
func (s *DB) ListSaved(userID string) ([]*SavedItem, error) {
	rows, err := s.db.Query(`
		SELECT id, network_id, target, msgid, nick, text, msg_time, remind_at, reminded_at, created_at
		  FROM saved_items WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT $2`, userID, MaxSavedItems)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*SavedItem{}
	for rows.Next() {
		x, err := scanSaved(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// DeleteSaved removes one saved item. It reports whether it existed.
func (s *DB) DeleteSaved(userID string, id int64) (bool, error) {
	res, err := s.db.Exec(`DELETE FROM saved_items WHERE user_id=$1 AND id=$2`, userID, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// DueReminder is a reminder whose time has come.
type DueReminder struct {
	UserID string
	Item   *SavedItem
}

// DueReminders lists reminders at or before now that were not delivered yet.
func (s *DB) DueReminders(now time.Time, limit int) ([]DueReminder, error) {
	rows, err := s.db.Query(`
		SELECT user_id, id, network_id, target, msgid, nick, text, msg_time, remind_at, reminded_at, created_at
		  FROM saved_items WHERE remind_at <= $1 AND reminded_at IS NULL
		 ORDER BY remind_at LIMIT $2`, now.UTC(), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []DueReminder
	for rows.Next() {
		d := DueReminder{Item: &SavedItem{}}
		x := d.Item
		if err := rows.Scan(&d.UserID, &x.ID, &x.NetworkID, &x.Target, &x.MsgID, &x.Nick, &x.Text, &x.MsgTime, &x.RemindAt, &x.RemindedAt, &x.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// MarkReminded records that a reminder was delivered, once.
func (s *DB) MarkReminded(id int64, at time.Time) error {
	_, err := s.db.Exec(`UPDATE saved_items SET reminded_at=$2 WHERE id=$1 AND reminded_at IS NULL`, id, at.UTC())
	return err
}
