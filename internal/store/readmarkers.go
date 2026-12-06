package store

import (
	"strings"
	"time"
)

// maxCursorID is the largest row id. A marker at (time, maxCursorID) covers
// every row at or before that time.
const maxCursorID = "9223372036854775807"

// ReadMarker is how far a person has read one window: everything at or before
// (CursorTS, CursorID) is read. Target is the lowercase channel, or the
// lowercase partner of a direct message.
type ReadMarker struct {
	NetworkID string    `json:"network_id"`
	Target    string    `json:"target"`
	CursorTS  time.Time `json:"cursor_ts"`
	CursorID  int64     `json:"cursor_id"`
}

// AdvanceReadMarker moves a marker forward to the given time. It never moves
// back, so a slow device cannot un-read what another has read.
func (s *DB) AdvanceReadMarker(userID, networkID, target string, at time.Time) error {
	_, err := s.db.Exec(`
		INSERT INTO read_markers (user_id, network_id, target, cursor_ts, cursor_id)
		VALUES ($1, $2, $3, $4, `+maxCursorID+`)
		ON CONFLICT (user_id, network_id, target) DO UPDATE
		   SET cursor_ts = EXCLUDED.cursor_ts, cursor_id = EXCLUDED.cursor_id, updated_at = NOW()
		 WHERE (read_markers.cursor_ts, read_markers.cursor_id) < (EXCLUDED.cursor_ts, EXCLUDED.cursor_id)`,
		userID, networkID, strings.ToLower(target), at.UTC())
	return err
}

// MarkAllRead marks every window with saved messages as read up to now.
func (s *DB) MarkAllRead(userID string) error {
	_, err := s.db.Exec(`
		INSERT INTO read_markers (user_id, network_id, target, cursor_ts, cursor_id)
		SELECT DISTINCT user_id, network_id,
		       lower(CASE WHEN channel <> '' THEN channel ELSE target END), NOW(), `+maxCursorID+`
		  FROM message_logs
		 WHERE user_id = $1 AND type IN ('PRIVMSG','NOTICE') AND (channel <> '' OR target <> '')
		ON CONFLICT (user_id, network_id, target) DO UPDATE
		   SET cursor_ts = EXCLUDED.cursor_ts, cursor_id = EXCLUDED.cursor_id, updated_at = NOW()
		 WHERE (read_markers.cursor_ts, read_markers.cursor_id) < (EXCLUDED.cursor_ts, EXCLUDED.cursor_id)`,
		userID)
	if err != nil {
		return err
	}
	// Windows that have a marker but no saved lines yet.
	_, err = s.db.Exec(`
		UPDATE read_markers SET cursor_ts = NOW(), cursor_id = `+maxCursorID+`, updated_at = NOW()
		 WHERE user_id = $1 AND (cursor_ts, cursor_id) < (NOW(), `+maxCursorID+`)`, userID)
	return err
}
