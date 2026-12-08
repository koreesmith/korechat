package logging

import (
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// DigestLine is one line shown in the away digest.
type DigestLine struct {
	Nick string    `json:"nick"`
	Text string    `json:"text"` // clipped
	Time time.Time `json:"time"`
}

// DigestWindow is one window with unread lines, with a few of them to show.
type DigestWindow struct {
	NetworkID   string       `json:"network_id"`
	NetworkName string       `json:"network_name"`
	Target      string       `json:"target"`
	Name        string       `json:"name"`
	Kind        string       `json:"kind"` // "mention", "dm" or "channel", set by BuildDigest
	Count       int          `json:"count"`
	Mentions    int          `json:"mentions"`
	Replies     int          `json:"replies"` // unread lines that answer a message the person wrote
	FirstCursor string       `json:"first_cursor"`
	Latest      *DigestLine  `json:"latest,omitempty"`
	Lines       []DigestLine `json:"lines,omitempty"` // newest mentions and replies, a few
}

const (
	// DigestLinesPerWindow bounds the excerpts kept for one window, so a very
	// busy channel cannot make the digest slow or long.
	DigestLinesPerWindow = 3
	digestExcerptRunes   = 120
	// DigestPlaces is how many places the digest shows before "show all".
	DigestPlaces = 10
)

func clip(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n]) + "…"
}

// DigestWindows lists the windows with unread lines (the same markers and
// rules as Unread) with the newest line and up to DigestLinesPerWindow lines
// that mention the person or answer something they wrote. Lines the person
// wrote never count.
func (l *Logger) DigestWindows(userID string) ([]*DigestWindow, error) {
	rows, err := l.db.Query(`
		WITH u AS (
		  SELECT m.network_id, n.name AS net_name, m.target AS win,
		         g.id, g.timestamp, g.nick, left(g.text, 600) AS text, g.reply_to,
		         (n.nick <> '' AND strpos(lower(g.text), lower(n.nick)) > 0) AS mention,
		         CASE WHEN g.channel <> '' THEN g.channel ELSE g.nick END AS wname
		    FROM read_markers m
		    JOIN networks n ON n.id = m.network_id AND n.user_id = m.user_id
		    JOIN message_logs g
		      ON g.user_id = m.user_id AND g.network_id = m.network_id
		     AND lower(CASE WHEN g.channel <> '' THEN g.channel ELSE g.target END) = m.target
		     AND g.type IN ('PRIVMSG','NOTICE')
		     AND (g.timestamp, g.id) > (m.cursor_ts, m.cursor_id)
		     AND lower(g.nick) <> lower(n.nick)
		   WHERE m.user_id = $1
		), r AS (
		  SELECT u.*,
		         EXISTS (SELECT 1 FROM message_logs o
		                  WHERE o.user_id = $1 AND o.network_id = u.network_id AND u.reply_to <> ''
		                    AND o.msgid = u.reply_to AND lower(o.nick) = (SELECT lower(nick) FROM networks WHERE id = u.network_id AND user_id = $1)) AS reply
		    FROM u
		), t AS (
		  SELECT r.*,
		         COUNT(*) OVER w AS cnt,
		         COUNT(*) FILTER (WHERE mention) OVER w AS mentions,
		         COUNT(*) FILTER (WHERE reply) OVER w AS replies,
		         FIRST_VALUE(timestamp) OVER (PARTITION BY network_id, win ORDER BY timestamp, id) AS first_ts,
		         FIRST_VALUE(id) OVER (PARTITION BY network_id, win ORDER BY timestamp, id) AS first_id,
		         ROW_NUMBER() OVER (PARTITION BY network_id, win ORDER BY timestamp DESC, id DESC) AS rn_all,
		         ROW_NUMBER() OVER (PARTITION BY network_id, win, (mention OR reply) ORDER BY timestamp DESC, id DESC) AS rn_hit
		    FROM r
		  WINDOW w AS (PARTITION BY network_id, win)
		)
		SELECT network_id, net_name, win, wname, cnt, mentions, replies, first_ts, first_id,
		       id, timestamp, nick, text, (mention OR reply) AS hit, rn_all, rn_hit
		  FROM t
		 WHERE rn_all = 1 OR ((mention OR reply) AND rn_hit <= $2)
		 ORDER BY network_id, win, timestamp DESC, id DESC`, userID, DigestLinesPerWindow)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byKey := map[string]*DigestWindow{}
	var order []*DigestWindow
	for rows.Next() {
		var netID, netName, win, wname, nick, text string
		var cnt, mentions, replies int
		var firstTS, ts time.Time
		var firstID, id int64
		var hit bool
		var rnAll, rnHit int
		if err := rows.Scan(&netID, &netName, &win, &wname, &cnt, &mentions, &replies, &firstTS, &firstID, &id, &ts, &nick, &text, &hit, &rnAll, &rnHit); err != nil {
			return nil, err
		}
		k := netID + "\x00" + win
		w := byKey[k]
		if w == nil {
			w = &DigestWindow{NetworkID: netID, NetworkName: netName, Target: win, Name: wname, Count: cnt, Mentions: mentions, Replies: replies, FirstCursor: MakeCursor(firstTS, firstID)}
			byKey[k] = w
			order = append(order, w)
		}
		line := DigestLine{Nick: nick, Text: clip(text, digestExcerptRunes), Time: ts}
		if rnAll == 1 {
			c := line
			w.Latest = &c
			w.Name = wname
		}
		if hit && rnHit <= DigestLinesPerWindow {
			w.Lines = append(w.Lines, line)
		}
	}
	return order, rows.Err()
}

// DigestOptions says what to leave out and how much to show.
type DigestOptions struct {
	// Silenced reports a window the person has muted or set to nothing. It is
	// left out unless a line in it mentions them.
	Silenced func(networkID, name string) bool
	Limit    int  // places to return; DigestPlaces when 0
	All      bool // return every place, ignoring Limit
}

// Digest is what the page shows after an absence.
type Digest struct {
	Places []*DigestWindow `json:"places"`
	Total  int             `json:"total"` // places before the limit
}

func isChannelName(s string) bool { return s != "" && strings.ContainsRune("#&!+", rune(s[0])) }

// BuildDigest orders and trims windows:
//  1. places with mentions or replies to you, the most first;
//  2. direct messages, the most lines first;
//  3. the busiest channels.
//
// Muted windows are dropped unless they mention you (a muted direct message
// is dropped). Ties go to the newest line. At most Limit places come back,
// with Total saying how many there were.
func BuildDigest(ws []*DigestWindow, o DigestOptions) Digest {
	var keep []*DigestWindow
	for _, w := range ws {
		if w.Count == 0 {
			continue
		}
		dm := !isChannelName(w.Name)
		quiet := o.Silenced != nil && o.Silenced(w.NetworkID, w.Name)
		switch {
		case !dm && (w.Mentions > 0 || w.Replies > 0):
			w.Kind = "mention"
		case dm:
			if quiet {
				continue
			}
			w.Kind = "dm"
		default:
			if quiet {
				continue
			}
			w.Kind = "channel"
		}
		keep = append(keep, w)
	}
	rank := map[string]int{"mention": 0, "dm": 1, "channel": 2}
	newest := func(w *DigestWindow) time.Time {
		if w.Latest != nil {
			return w.Latest.Time
		}
		return time.Time{}
	}
	sort.SliceStable(keep, func(i, j int) bool {
		a, b := keep[i], keep[j]
		if rank[a.Kind] != rank[b.Kind] {
			return rank[a.Kind] < rank[b.Kind]
		}
		if a.Kind == "mention" {
			if am, bm := a.Mentions+a.Replies, b.Mentions+b.Replies; am != bm {
				return am > bm
			}
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return newest(a).After(newest(b))
	})
	d := Digest{Total: len(keep), Places: keep}
	limit := o.Limit
	if limit <= 0 {
		limit = DigestPlaces
	}
	if !o.All && len(keep) > limit {
		d.Places = keep[:limit]
	}
	if d.Places == nil {
		d.Places = []*DigestWindow{}
	}
	return d
}
