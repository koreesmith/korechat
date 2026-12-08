package backup

import (
	"bufio"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"time"

	"github.com/lib/pq"
)

// ExportOptions say what goes into a backup.
type ExportOptions struct {
	History    bool   // include message history
	Passphrase string // when set, secrets are included, sealed under it
}

type writer struct {
	gz     *gzip.Writer
	bw     *bufio.Writer
	enc    *json.Encoder
	sealer *Sealer
}

func newWriter(w io.Writer, scope string, o ExportOptions) (*writer, error) {
	gz := gzip.NewWriter(w)
	bw := bufio.NewWriterSize(gz, 64<<10)
	enc := json.NewEncoder(bw)
	enc.SetEscapeHTML(false)
	h := Header{Format: Format, Version: Version, Scope: scope, CreatedAt: time.Now().UTC(), History: o.History}
	out := &writer{gz: gz, bw: bw, enc: enc}
	if o.Passphrase != "" {
		s, salt, check, err := newSealer(o.Passphrase)
		if err != nil {
			return nil, err
		}
		out.sealer, h.Sealed, h.Salt, h.Check = s, true, salt, check
	}
	if err := enc.Encode(h); err != nil {
		return nil, err
	}
	return out, nil
}

func (w *writer) rec(kind, user string, d interface{}) error {
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return w.enc.Encode(Record{T: kind, U: user, D: raw})
}

func (w *writer) close() error {
	if err := w.bw.Flush(); err != nil {
		return err
	}
	return w.gz.Close()
}

// ExportUser writes one person's own data and settings.
func ExportUser(ctx context.Context, db *sql.DB, userID string, out io.Writer, o ExportOptions) error {
	w, err := newWriter(out, ScopeUser, o)
	if err != nil {
		return err
	}
	if err := exportAccount(ctx, db, w, userID, "", false, o); err != nil {
		return err
	}
	return w.close()
}

// ExportInstance writes every account with its data, and the given settings.
// A passphrase is required: the file holds password hashes.
func ExportInstance(ctx context.Context, db *sql.DB, out io.Writer, o ExportOptions, settings []SettingData) error {
	if o.Passphrase == "" {
		return ErrPassphrase
	}
	w, err := newWriter(out, ScopeInstance, o)
	if err != nil {
		return err
	}
	rows, err := db.QueryContext(ctx, `SELECT id FROM users ORDER BY created_at, id`)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		if err := exportAccount(ctx, db, w, id, id, true, o); err != nil {
			return err
		}
	}
	for _, s := range settings {
		if !allowedSettings[s.Key] {
			continue
		}
		if s.Secret {
			sealed, err := w.sealer.seal(s.Value, "setting:"+s.Key)
			if err != nil {
				return err
			}
			s.Value = sealed
		}
		if err := w.rec(kSetting, "", s); err != nil {
			return err
		}
	}
	return w.close()
}

// exportAccount writes one account: the account itself, then its networks and
// the rest, so a reader always sees a network before what refers to it.
func exportAccount(ctx context.Context, db *sql.DB, w *writer, userID, tag string, account bool, o ExportOptions) error {
	var u UserData
	err := db.QueryRowContext(ctx, `SELECT username, display_name, role, auth_source, password_hash, created_at,
		theme, sidebar_collapsed, sidebar_network_order, sidebar_starred, sidebar_muted, sidebar_ignored, default_channels
		FROM users WHERE id=$1`, userID).Scan(&u.Username, &u.DisplayName, &u.Role, &u.AuthSource, &u.PasswordHash, &u.CreatedAt,
		&u.Theme, &u.SidebarCollapsed, &u.SidebarNetworkOrder, &u.SidebarStarred, &u.SidebarMuted, &u.SidebarIgnored, &u.DefaultChannels)
	if err != nil {
		return err
	}
	if account {
		if w.sealer != nil {
			if u.PasswordHash, err = w.sealer.seal(u.PasswordHash, "user:password_hash"); err != nil {
				return err
			}
		} else {
			u.PasswordHash = ""
		}
	} else {
		// A person's own backup carries preferences, never who they are
		// allowed to be.
		u.PasswordHash, u.Role, u.AuthSource, u.Username = "", "", "", ""
	}
	if err := w.rec(kUser, tag, u); err != nil {
		return err
	}

	// Networks.
	nrows, err := db.QueryContext(ctx, `SELECT id, name, host, port, tls, tls_insecure, nick, alt_nick, username, realname,
		auto_join, on_connect, joined_chans, sasl_mechanism, sasl_username, require_sasl, client_cert, password, sasl_password, client_key
		FROM networks WHERE user_id=$1 ORDER BY created_at, id`, userID)
	if err != nil {
		return err
	}
	var nets []NetworkData
	for nrows.Next() {
		var n NetworkData
		if err := nrows.Scan(&n.ID, &n.Name, &n.Host, &n.Port, &n.TLS, &n.TLSInsecure, &n.Nick, &n.AltNick, &n.Username, &n.Realname,
			pq.Array(&n.AutoJoin), pq.Array(&n.OnConnect), pq.Array(&n.JoinedChans), &n.SASLMechanism, &n.SASLUsername,
			&n.RequireSASL, &n.ClientCert, &n.Password, &n.SASLPassword, &n.ClientKey); err != nil {
			nrows.Close()
			return err
		}
		nets = append(nets, n)
	}
	nrows.Close()
	for _, n := range nets {
		if w.sealer != nil {
			for _, f := range []struct {
				v *string
				k string
			}{{&n.Password, "network:password"}, {&n.SASLPassword, "network:sasl_password"}, {&n.ClientKey, "network:client_key"}} {
				if *f.v, err = w.sealer.seal(*f.v, f.k); err != nil {
					return err
				}
			}
		} else {
			n.Password, n.SASLPassword, n.ClientKey = "", "", ""
		}
		if err := w.rec(kNetwork, tag, n); err != nil {
			return err
		}
	}

	var ls logSettingData
	if err := db.QueryRowContext(ctx, `SELECT enabled, retention_days FROM log_settings WHERE user_id=$1`, userID).Scan(&ls.Enabled, &ls.RetentionDays); err == nil {
		if err := w.rec(kLogSetting, tag, ls); err != nil {
			return err
		}
	} else if err != sql.ErrNoRows {
		return err
	}

	// stream runs a query and writes one record per row.
	stream := func(query string, kind string, scan func(*sql.Rows) (interface{}, error)) error {
		rows, err := db.QueryContext(ctx, query, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			d, err := scan(rows)
			if err != nil {
				return err
			}
			if err := w.rec(kind, tag, d); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	if err := stream(`SELECT network_id, target, msgid, nick, text, msg_time, remind_at, reminded_at, created_at
		FROM saved_items WHERE user_id=$1 ORDER BY id`, kSaved, func(r *sql.Rows) (interface{}, error) {
		var d savedData
		var remind, reminded sql.NullTime
		if err := r.Scan(&d.NetworkID, &d.Target, &d.MsgID, &d.Nick, &d.Text, &d.MsgTime, &remind, &reminded, &d.CreatedAt); err != nil {
			return nil, err
		}
		if remind.Valid {
			d.RemindAt = &remind.Time
		}
		if reminded.Valid {
			d.RemindedAt = &reminded.Time
		}
		return d, nil
	}); err != nil {
		return err
	}
	if err := stream(`SELECT network_id, target, text, action, due_at, tz, when_back, latest_at, on_latest, created_at
		FROM scheduled_messages WHERE user_id=$1 AND status IN ('waiting','sending','missed','failed') ORDER BY id`, kScheduled,
		func(r *sql.Rows) (interface{}, error) {
			var d scheduledData
			var latest sql.NullTime
			if err := r.Scan(&d.NetworkID, &d.Target, &d.Text, &d.Action, &d.DueAt, &d.TZ, &d.WhenBack, &latest, &d.OnLatest, &d.CreatedAt); err != nil {
				return nil, err
			}
			if latest.Valid {
				d.LatestAt = &latest.Time
			}
			return d, nil
		}); err != nil {
		return err
	}
	if err := stream(`SELECT network_id, target, text, created_at FROM input_history WHERE user_id=$1 ORDER BY id`, kInput,
		func(r *sql.Rows) (interface{}, error) {
			var d inputData
			return d, r.Scan(&d.NetworkID, &d.Target, &d.Text, &d.CreatedAt)
		}); err != nil {
		return err
	}
	if err := stream(`SELECT network_id, target, cursor_ts FROM read_markers WHERE user_id=$1 ORDER BY network_id, target`, kMarker,
		func(r *sql.Rows) (interface{}, error) {
			var d markerData
			return d, r.Scan(&d.NetworkID, &d.Target, &d.CursorTS)
		}); err != nil {
		return err
	}
	if err := stream(`SELECT network_id, target, msgid, nick, emoji, created_at FROM reactions WHERE user_id=$1 ORDER BY created_at, msgid`, kReaction,
		func(r *sql.Rows) (interface{}, error) {
			var d reactionData
			return d, r.Scan(&d.NetworkID, &d.Target, &d.MsgID, &d.Nick, &d.Emoji, &d.CreatedAt)
		}); err != nil {
		return err
	}
	if o.History {
		if err := stream(`SELECT network_id, network_name, channel, nick, type, text, timestamp, msgid, target, reply_to, edited, redacted
			FROM message_logs WHERE user_id=$1 ORDER BY id`, kMessage, func(r *sql.Rows) (interface{}, error) {
			var d messageData
			return d, r.Scan(&d.NetworkID, &d.NetworkName, &d.Channel, &d.Nick, &d.Type, &d.Text, &d.Timestamp, &d.MsgID, &d.Target, &d.ReplyTo, &d.Edited, &d.Redacted)
		}); err != nil {
			return err
		}
	}
	return nil
}
