package store

import (
	"strings"
)

// InputHistoryCap is how many lines are kept per window (channel, DM or
// server window) for each user.
const InputHistoryCap = 200

// maxInputLen guards the table against pasted walls of text. Anything longer
// is simply not remembered.
const maxInputLen = 4000

// Services whose windows and messages carry credentials. Nothing typed in a
// window with one of these nicks is remembered.
var credentialServices = map[string]bool{
	"nickserv": true, "ns": true, "authserv": true, "userserv": true,
	"saslserv": true, "q": true, "x": true, "loginserv": true,
}

// SensitiveInput reports whether a line typed into the window `target` should
// never be stored because it may carry a password or other credential.
func SensitiveInput(target, text string) bool {
	if credentialServices[normalizeService(target)] {
		return true
	}
	f := strings.Fields(strings.TrimSpace(text))
	if len(f) == 0 || !strings.HasPrefix(f[0], "/") {
		return false
	}
	cmd := strings.ToLower(strings.TrimPrefix(f[0], "/"))
	switch cmd {
	case "pass", "oper", "identify", "id", "ns", "nickserv", "authserv", "userserv",
		"sasl", "login", "auth", "authenticate", "ghost", "recover", "release":
		return true
	case "msg", "m", "query", "q", "notice", "privmsg", "squery":
		return len(f) > 1 && credentialServices[normalizeService(f[1])]
	case "quote", "raw":
		if len(f) > 1 {
			switch strings.ToLower(f[1]) {
			case "pass", "oper", "authenticate", "nickserv", "ns", "identify":
				return true
			case "privmsg", "notice":
				return len(f) > 2 && credentialServices[normalizeService(f[2])]
			}
		}
	}
	return false
}

// normalizeService lowercases a nick and drops a "@host" suffix, so
// "NickServ@services.libera.chat" matches "nickserv".
func normalizeService(nick string) string {
	nick = strings.ToLower(strings.TrimSpace(nick))
	if i := strings.Index(nick, "@"); i >= 0 {
		nick = nick[:i]
	}
	return nick
}

func historyTarget(target string) string { return strings.ToLower(strings.TrimSpace(target)) }

// AddInputHistory remembers a line the user sent in a window. It skips
// credentials, empty and oversized lines, and a line identical to the previous
// one, and keeps only the newest InputHistoryCap lines per window.
func (s *DB) AddInputHistory(userID, networkID, target, text string) error {
	text = strings.TrimSpace(text)
	t := historyTarget(target)
	if text == "" || len(text) > maxInputLen || SensitiveInput(t, text) {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Serialise writers for one window so the duplicate check and the trim see
	// each other's rows.
	if _, err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtext($1))`, userID+"|"+networkID+"|"+t); err != nil {
		return err
	}
	var last string
	err = tx.QueryRow(
		`SELECT text FROM input_history WHERE user_id=$1 AND network_id=$2 AND target=$3
		 ORDER BY id DESC LIMIT 1`, userID, networkID, t).Scan(&last)
	if err == nil && last == text {
		return tx.Commit()
	}
	if _, err := tx.Exec(
		`INSERT INTO input_history (user_id, network_id, target, text) VALUES ($1,$2,$3,$4)`,
		userID, networkID, t, text); err != nil {
		return err
	}
	if _, err := tx.Exec(
		`DELETE FROM input_history WHERE id IN (
		   SELECT id FROM input_history WHERE user_id=$1 AND network_id=$2 AND target=$3
		   ORDER BY id DESC OFFSET $4)`, userID, networkID, t, InputHistoryCap); err != nil {
		return err
	}
	return tx.Commit()
}

// ListInputHistory returns the remembered lines for a window, newest first.
func (s *DB) ListInputHistory(userID, networkID, target string, limit int) ([]string, error) {
	if limit <= 0 || limit > InputHistoryCap {
		limit = InputHistoryCap
	}
	rows, err := s.db.Query(
		`SELECT text FROM input_history WHERE user_id=$1 AND network_id=$2 AND target=$3
		 ORDER BY id DESC LIMIT $4`, userID, networkID, historyTarget(target), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
