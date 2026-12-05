package logging

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// History pages through one conversation with keyset pagination on
// (timestamp, id). There is no COUNT and no OFFSET, so a page costs the same
// at the start of a long history as at the end, and rows that share a
// timestamp are never skipped or repeated.

const (
	defaultHistoryLimit = 100
	maxHistoryLimit     = 300
)

// Kinds of rows a history page contains.
const (
	KindChat       = "chat"       // PRIVMSG and NOTICE (default)
	KindMembership = "membership" // JOIN PART QUIT KICK MODE
	KindAll        = "all"
)

// HistoryParams selects a conversation and a position in it.
type HistoryParams struct {
	NetworkID    string
	Channel      string // channel window
	Conversation string // direct message partner
	ServerOnly   bool   // status window
	Kind         string // chat, membership or all

	// Position. At most one of Before, After, Around is used, in that order.
	Before string // cursor: rows strictly older
	After  string // cursor: rows strictly newer
	Around string // cursor: this row plus rows on both sides

	BeforeTime time.Time // rows strictly older than this time
	AfterTime  time.Time // rows at or after this time

	Limit int
}

// HistoryEntry is a log row plus its cursor.
type HistoryEntry struct {
	*Entry
	Cursor string `json:"cursor"`
}

// HistoryPage is one page, oldest first.
type HistoryPage struct {
	Entries     []*HistoryEntry `json:"entries"`
	HasOlder    bool            `json:"has_older"`
	HasNewer    bool            `json:"has_newer"`
	OlderCursor string          `json:"older_cursor"`
	NewerCursor string          `json:"newer_cursor"`
}

// MakeCursor encodes a row position. Postgres keeps microseconds, so this
// round-trips exactly.
func MakeCursor(ts time.Time, id int64) string {
	return strconv.FormatInt(ts.UnixMicro(), 10) + "." + strconv.FormatInt(id, 10)
}

// ParseCursor decodes a cursor made by MakeCursor.
func ParseCursor(c string) (time.Time, int64, error) {
	a, b, ok := strings.Cut(c, ".")
	if !ok {
		return time.Time{}, 0, fmt.Errorf("bad cursor")
	}
	us, err1 := strconv.ParseInt(a, 10, 64)
	id, err2 := strconv.ParseInt(b, 10, 64)
	if err1 != nil || err2 != nil {
		return time.Time{}, 0, fmt.Errorf("bad cursor")
	}
	return time.UnixMicro(us).UTC(), id, nil
}

func (l *Logger) History(userID string, p HistoryParams) (*HistoryPage, error) {
	if p.Limit <= 0 {
		p.Limit = defaultHistoryLimit
	}
	if p.Limit > maxHistoryLimit {
		p.Limit = maxHistoryLimit
	}
	qp := QueryParams{
		NetworkID: p.NetworkID, Channel: p.Channel,
		Conversation: p.Conversation, ServerOnly: p.ServerOnly,
	}
	switch p.Kind {
	case KindMembership:
		qp.MembershipOnly = true
	case KindAll:
	default:
		qp.ChatOnly = true
	}
	// Direct messages and the status window only ever hold chat lines.
	if p.Conversation != "" || p.ServerOnly {
		qp.MembershipOnly = false
		qp.ChatOnly = true
	}
	base, baseArgs := l.buildWhere(userID, qp)

	fetch := func(extra string, extraArgs []interface{}, desc bool, limit int) ([]*HistoryEntry, error) {
		where := base
		args := append([]interface{}{}, baseArgs...)
		if extra != "" {
			// Renumber the extra placeholders after the base ones.
			// Highest first, so a renumbered placeholder is never matched again.
			for i := len(extraArgs) - 1; i >= 0; i-- {
				extra = strings.Replace(extra, fmt.Sprintf("$%d", i+1), fmt.Sprintf("$%d", len(args)+i+1), 1)
			}
			where += " AND " + extra
			args = append(args, extraArgs...)
		}
		order := "timestamp DESC, id DESC"
		if !desc {
			order = "timestamp ASC, id ASC"
		}
		args = append(args, limit)
		rows, err := l.db.Query(fmt.Sprintf(`
			SELECT id, user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid, target, reply_to, edited, redacted
			FROM message_logs WHERE %s ORDER BY %s LIMIT $%d`, where, order, len(args)), args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []*HistoryEntry
		for rows.Next() {
			e := &Entry{}
			if err := rows.Scan(&e.ID, &e.UserID, &e.NetworkID, &e.NetworkName,
				&e.Channel, &e.Nick, &e.Type, &e.Text, &e.Timestamp, &e.MsgID, &e.Target, &e.ReplyTo, &e.Edited, &e.Redacted); err != nil {
				return nil, err
			}
			out = append(out, &HistoryEntry{Entry: e, Cursor: MakeCursor(e.Timestamp, e.ID)})
		}
		return out, rows.Err()
	}
	reverse := func(s []*HistoryEntry) {
		for i, j := 0, len(s)-1; i < j; i, j = i+1, j-1 {
			s[i], s[j] = s[j], s[i]
		}
	}

	page := &HistoryPage{Entries: []*HistoryEntry{}}
	var err error
	switch {
	case p.Before != "" || !p.BeforeTime.IsZero():
		var rows []*HistoryEntry
		if p.Before != "" {
			ts, id, perr := ParseCursor(p.Before)
			if perr != nil {
				return nil, perr
			}
			rows, err = fetch("(timestamp, id) < ($1, $2)", []interface{}{ts, id}, true, p.Limit+1)
		} else {
			rows, err = fetch("timestamp < $1", []interface{}{p.BeforeTime}, true, p.Limit+1)
		}
		if err != nil {
			return nil, err
		}
		if len(rows) > p.Limit {
			page.HasOlder = true
			rows = rows[:p.Limit]
		}
		reverse(rows)
		page.Entries = rows
		page.HasNewer = true // the caller already has newer rows

	case p.After != "" || !p.AfterTime.IsZero():
		var rows []*HistoryEntry
		if p.After != "" {
			ts, id, perr := ParseCursor(p.After)
			if perr != nil {
				return nil, perr
			}
			rows, err = fetch("(timestamp, id) > ($1, $2)", []interface{}{ts, id}, false, p.Limit+1)
		} else {
			rows, err = fetch("timestamp >= $1", []interface{}{p.AfterTime}, false, p.Limit+1)
		}
		if err != nil {
			return nil, err
		}
		if len(rows) > p.Limit {
			page.HasNewer = true
			rows = rows[:p.Limit]
		}
		page.Entries = rows
		page.HasOlder = true

	case p.Around != "":
		ts, id, perr := ParseCursor(p.Around)
		if perr != nil {
			return nil, perr
		}
		half := p.Limit / 2
		older, err := fetch("(timestamp, id) <= ($1, $2)", []interface{}{ts, id}, true, half+1)
		if err != nil {
			return nil, err
		}
		newer, err := fetch("(timestamp, id) > ($1, $2)", []interface{}{ts, id}, false, half+1)
		if err != nil {
			return nil, err
		}
		if len(older) > half {
			page.HasOlder = true
			older = older[:half]
		}
		if len(newer) > half {
			page.HasNewer = true
			newer = newer[:half]
		}
		reverse(older)
		page.Entries = append(older, newer...)

	default: // the latest page
		rows, err := fetch("", nil, true, p.Limit+1)
		if err != nil {
			return nil, err
		}
		if len(rows) > p.Limit {
			page.HasOlder = true
			rows = rows[:p.Limit]
		}
		reverse(rows)
		page.Entries = rows
	}
	if err != nil {
		return nil, err
	}
	if page.Entries == nil {
		page.Entries = []*HistoryEntry{} // JSON [] rather than null
	}
	if n := len(page.Entries); n > 0 {
		page.OlderCursor = page.Entries[0].Cursor
		page.NewerCursor = page.Entries[n-1].Cursor
	}
	return page, nil
}

// CursorForMsgID finds the cursor of a message by its server msgid, within
// one user's logs. Used to jump to a message.
func (l *Logger) CursorForMsgID(userID, networkID, msgid string) (string, error) {
	var ts time.Time
	var id int64
	err := l.db.QueryRow(
		`SELECT timestamp, id FROM message_logs WHERE user_id=$1 AND network_id=$2 AND msgid=$3 ORDER BY id LIMIT 1`,
		userID, networkID, msgid).Scan(&ts, &id)
	if err != nil {
		return "", err
	}
	return MakeCursor(ts, id), nil
}
