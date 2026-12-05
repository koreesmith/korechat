package logging

import "fmt"

const (
	maxThreadDepth = 10
	maxThreadRows  = 200
)

// Thread returns the whole conversation a message belongs to: the first
// message in the chain it replies to, then every reply under it, oldest
// first. It returns nothing if the message is unknown.
func (l *Logger) Thread(userID, networkID, msgID string) ([]*Entry, error) {
	root := msgID
	for i := 0; i < maxThreadDepth; i++ {
		var parent string
		err := l.db.QueryRow(`SELECT reply_to FROM message_logs WHERE user_id=$1 AND network_id=$2 AND msgid=$3 ORDER BY id LIMIT 1`,
			userID, networkID, root).Scan(&parent)
		if err != nil || parent == "" {
			break
		}
		root = parent
	}
	rows, err := l.db.Query(fmt.Sprintf(`
		WITH RECURSIVE t(msgid, depth) AS (
			SELECT $3::text, 0
			UNION
			SELECT m.msgid, t.depth + 1
			  FROM message_logs m JOIN t ON m.reply_to = t.msgid
			 WHERE m.user_id=$1 AND m.network_id=$2 AND m.msgid <> '' AND t.depth < %d
		)
		SELECT id, user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid, target, reply_to, edited, redacted
		  FROM message_logs
		 WHERE user_id=$1 AND network_id=$2 AND type IN ('PRIVMSG','NOTICE')
		   AND (msgid IN (SELECT msgid FROM t) OR reply_to IN (SELECT msgid FROM t))
		 ORDER BY timestamp, id LIMIT %d`, maxThreadDepth, maxThreadRows), userID, networkID, root)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Entry{}
	for rows.Next() {
		e := &Entry{}
		if err := rows.Scan(&e.ID, &e.UserID, &e.NetworkID, &e.NetworkName, &e.Channel, &e.Nick, &e.Type,
			&e.Text, &e.Timestamp, &e.MsgID, &e.Target, &e.ReplyTo, &e.Edited, &e.Redacted); err != nil {
			return nil, err
		}
		e.UserID = ""
		out = append(out, e)
	}
	return out, rows.Err()
}
