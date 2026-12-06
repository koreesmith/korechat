package logging

import "time"

// UnreadWindow is how much of one window is still unread.
type UnreadWindow struct {
	NetworkID   string `json:"network_id"`
	Target      string `json:"target"`       // lowercase channel or partner
	Name        string `json:"name"`         // the window name as last written (channel, or partner nick)
	Count       int    `json:"count"`        // chat lines after the marker, not written by the user
	Mentions    int    `json:"mentions"`     // of those, lines containing the user's nick
	FirstCursor string `json:"first_cursor"` // cursor of the first unread line
}

// Unread lists the windows with unread lines, using each window's read
// marker. Lines the user wrote themselves never count.
func (l *Logger) Unread(userID string) ([]*UnreadWindow, error) {
	rows, err := l.db.Query(`
		SELECT m.network_id, m.target, COUNT(*),
		       COUNT(*) FILTER (WHERE n.nick <> '' AND strpos(lower(g.text), lower(n.nick)) > 0),
		       (array_agg(g.timestamp ORDER BY g.timestamp, g.id))[1],
		       (array_agg(g.id        ORDER BY g.timestamp, g.id))[1],
		       (array_agg(CASE WHEN g.channel <> '' THEN g.channel ELSE g.nick END ORDER BY g.timestamp DESC, g.id DESC))[1]
		  FROM read_markers m
		  JOIN networks n ON n.id = m.network_id AND n.user_id = m.user_id
		  JOIN message_logs g
		    ON g.user_id = m.user_id AND g.network_id = m.network_id
		   AND lower(CASE WHEN g.channel <> '' THEN g.channel ELSE g.target END) = m.target
		   AND g.type IN ('PRIVMSG','NOTICE')
		   AND (g.timestamp, g.id) > (m.cursor_ts, m.cursor_id)
		   AND lower(g.nick) <> lower(n.nick)
		 WHERE m.user_id = $1
		 GROUP BY m.network_id, m.target`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*UnreadWindow{}
	for rows.Next() {
		w := &UnreadWindow{}
		var ts time.Time
		var id int64
		if err := rows.Scan(&w.NetworkID, &w.Target, &w.Count, &w.Mentions, &ts, &id, &w.Name); err != nil {
			return nil, err
		}
		w.FirstCursor = MakeCursor(ts, id)
		out = append(out, w)
	}
	return out, rows.Err()
}
