package logging

import (
	"log"
	"strings"
	"time"
)

// Reaction is one person's emoji on one message.
type Reaction struct {
	MsgID string `json:"msgid"`
	Nick  string `json:"nick"`
	Emoji string `json:"emoji"`
}

// maxEmojiBytes bounds what can be stored as a reaction. Real emoji, including
// flags and family sequences, fit comfortably.
const maxEmojiBytes = 64

// parsedReaction is a reaction or its removal read from a TAGMSG line.
type parsedReaction struct {
	Reaction
	Window string // lowercase channel, or lowercase partner of a direct message
	Remove bool
	At     time.Time
}

func unescapeTag(v string) string {
	if !strings.Contains(v, `\`) {
		return v
	}
	r := strings.NewReplacer(`\:`, ";", `\s`, " ", `\\`, `\`, `\r`, "\r", `\n`, "\n")
	return r.Replace(v)
}

// parseReaction reads a TAGMSG that reacts to a message with the draft
// +draft/react tag (and +draft/unreact to take one back). It returns nil for
// anything else. isChannel tells channels from nicks; ownNick decides which
// side of a direct message the window belongs to.
func parseReaction(raw, ownNick string, isChannel func(string) bool) *parsedReaction {
	line := strings.TrimRight(raw, "\r\n")
	if !strings.HasPrefix(line, "@") {
		return nil
	}
	sp := strings.Index(line, " ")
	if sp < 0 {
		return nil
	}
	tags := map[string]string{}
	for _, t := range strings.Split(line[1:sp], ";") {
		k, v, _ := strings.Cut(t, "=")
		tags[k] = unescapeTag(v)
	}
	rest := strings.TrimSpace(line[sp+1:])
	var prefix string
	if strings.HasPrefix(rest, ":") {
		i := strings.Index(rest, " ")
		if i < 0 {
			return nil
		}
		prefix, rest = rest[1:i], strings.TrimSpace(rest[i+1:])
	}
	fields := strings.Fields(rest)
	if len(fields) < 2 || !strings.EqualFold(fields[0], "TAGMSG") || prefix == "" || strings.HasPrefix(prefix, "*") {
		return nil
	}
	p := &parsedReaction{At: time.Now().UTC()}
	if v := tags["+draft/react"]; v != "" {
		p.Emoji = v
	} else if v := tags["+draft/unreact"]; v != "" {
		p.Emoji, p.Remove = v, true
	} else {
		return nil
	}
	p.MsgID = tags["+draft/reply"]
	if p.MsgID == "" || len(p.Emoji) > maxEmojiBytes || len(p.MsgID) > 200 {
		return nil
	}
	if t, err := time.Parse(time.RFC3339Nano, tags["time"]); err == nil {
		p.At = t.UTC()
	}
	p.Nick = nickFrom(prefix)
	target := fields[1]
	if isChannel(target) {
		p.Window = strings.ToLower(target)
	} else if strings.EqualFold(p.Nick, ownNick) {
		p.Window = strings.ToLower(target)
	} else {
		p.Window = strings.ToLower(p.Nick)
	}
	return p
}

// looksLikeChannel is the usual channel prefix test, used when the network's
// own CHANTYPES are not at hand.
func looksLikeChannel(name string) bool {
	return name != "" && strings.ContainsRune("#&+!", rune(name[0]))
}

// LogReaction stores a reaction line if the person keeps logs. It reports
// whether the line was a reaction, so callers can skip normal logging.
func (l *Logger) LogReaction(userID, networkID, ownNick, rawLine string, isChannel func(string) bool) bool {
	p := parseReaction(rawLine, ownNick, isChannel)
	if p == nil {
		return false
	}
	s, err := l.cachedSettings(userID)
	if err != nil || !s.Enabled {
		return true
	}
	if p.Remove {
		_, err = l.db.Exec(`DELETE FROM reactions WHERE user_id=$1 AND network_id=$2 AND msgid=$3 AND lower(nick)=lower($4) AND emoji=$5`,
			userID, networkID, p.MsgID, p.Nick, p.Emoji)
	} else {
		_, err = l.db.Exec(`
			INSERT INTO reactions (user_id, network_id, target, msgid, nick, emoji, created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
			userID, networkID, p.Window, p.MsgID, p.Nick, p.Emoji, p.At)
	}
	if err != nil {
		log.Printf("logging: reaction: %v", err)
	}
	return true
}

// ListReactions returns the reactions in one window, newest first, capped.
func (l *Logger) ListReactions(userID, networkID, target string) ([]Reaction, error) {
	rows, err := l.db.Query(`
		SELECT msgid, nick, emoji FROM reactions
		 WHERE user_id=$1 AND network_id=$2 AND target=lower($3)
		 ORDER BY created_at DESC LIMIT 5000`, userID, networkID, target)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Reaction{}
	for rows.Next() {
		var r Reaction
		if err := rows.Scan(&r.MsgID, &r.Nick, &r.Emoji); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
