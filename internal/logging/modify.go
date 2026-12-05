package logging

import (
	"log"
	"strings"
)

// A modification is an edit (+draft/edit on a PRIVMSG) or a deletion (REDACT)
// of a message already saved.
type modification struct {
	Redact bool
	MsgID  string
	Nick   string // who sent the edit or deletion
	Text   string // the new text, for an edit
}

// splitLine separates tags, prefix, command and the rest of a raw line.
func splitLine(raw string) (tags map[string]string, prefix, cmd, rest string) {
	line := strings.TrimRight(raw, "\r\n")
	tags = map[string]string{}
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return
		}
		for _, t := range strings.Split(line[1:sp], ";") {
			k, v, _ := strings.Cut(t, "=")
			tags[k] = unescapeTag(v)
		}
		line = strings.TrimLeft(line[sp+1:], " ")
	}
	if strings.HasPrefix(line, ":") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return
		}
		prefix, line = line[1:sp], strings.TrimLeft(line[sp+1:], " ")
	}
	cmd, rest, _ = strings.Cut(line, " ")
	return tags, prefix, strings.ToUpper(cmd), rest
}

// parseModification returns nil for anything that is not an edit or deletion.
func parseModification(raw string) *modification {
	tags, prefix, cmd, rest := splitLine(raw)
	if prefix == "" || strings.HasPrefix(prefix, "*") {
		return nil
	}
	nick := nickFrom(prefix)
	switch cmd {
	case "REDACT":
		f := strings.Fields(rest)
		if len(f) < 2 {
			return nil
		}
		return &modification{Redact: true, MsgID: f[1], Nick: nick}
	case "PRIVMSG":
		id := tags["+draft/edit"]
		if id == "" {
			return nil
		}
		parts := strings.SplitN(rest, " ", 2)
		if len(parts) < 2 {
			return nil
		}
		text := strings.TrimPrefix(parts[1], ":")
		if text == "" {
			return nil
		}
		return &modification{MsgID: id, Nick: nick, Text: text}
	}
	return nil
}

// LogModification applies an edit or deletion to the saved message and
// reports whether the line was one, so the caller does not log it as a new
// message. Nothing is changed when the person keeps no logs.
func (l *Logger) LogModification(userID, networkID, rawLine string) bool {
	m := parseModification(rawLine)
	if m == nil {
		return false
	}
	if s, err := l.cachedSettings(userID); err != nil || !s.Enabled {
		return true
	}
	var err error
	if m.Redact {
		// The server decided who may delete, and only relays what it allowed.
		_, err = l.db.Exec(`UPDATE message_logs SET text='', redacted=true
			WHERE user_id=$1 AND network_id=$2 AND msgid=$3`, userID, networkID, m.MsgID)
		if err == nil {
			_, err = l.db.Exec(`DELETE FROM reactions WHERE user_id=$1 AND network_id=$2 AND msgid=$3`, userID, networkID, m.MsgID)
		}
	} else {
		// Only the author may edit, so the sender must match.
		_, err = l.db.Exec(`UPDATE message_logs SET text=$4, edited=true
			WHERE user_id=$1 AND network_id=$2 AND msgid=$3 AND lower(nick)=lower($5) AND NOT redacted`,
			userID, networkID, m.MsgID, m.Text, m.Nick)
	}
	if err != nil {
		log.Printf("logging: modification: %v", err)
	}
	return true
}
