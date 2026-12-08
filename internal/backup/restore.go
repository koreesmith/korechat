package backup

import (
	"bufio"
	"compress/gzip"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lib/pq"

	"github.com/koree/korechat/internal/config"
	"github.com/koree/korechat/internal/store"
)

// RestoreOptions say how to restore.
type RestoreOptions struct {
	Scope         string // ScopeUser or ScopeInstance: what the caller expects the file to be
	UserID        string // user scope: the account the data goes into, and only that one
	Passphrase    string
	DryRun        bool   // do everything, then roll back, so the report is exactly what would happen
	History       bool   // restore message history when the file has it
	ApplySettings bool   // let the file overwrite preferences (and, for an instance, the directory settings)
	ExistingUsers string // instance scope: "skip" (default) leaves accounts that already exist alone, "merge" adds the file's data to them

	// SealSetting seals the directory lookup password for this server (with
	// SETTINGS_KEY). Nil when this server has no key.
	SealSetting func(plain string) (string, error)

	MaxRecords int   // 0 means the default
	MaxBytes   int64 // decompressed size, 0 means the default
}

const (
	defaultMaxRecords = 100_000_000
	defaultMaxBytes   = 64 << 30
	maxLine           = 4 << 20
)

// NewNetwork is a network the restore created, for the caller to connect once
// the restore has been committed.
type NewNetwork struct{ UserID, NetworkID string }

// Report says what a restore did, or with a dry run what it would do.
type Report struct {
	Scope     string    `json:"scope"`
	CreatedAt time.Time `json:"created_at"`
	History   bool      `json:"file_has_history"`
	Sealed    bool      `json:"file_has_secrets"`
	DryRun    bool      `json:"dry_run"`

	AccountsCreated  int  `json:"accounts_created"`
	AccountsMerged   int  `json:"accounts_merged"`
	AccountsSkipped  int  `json:"accounts_skipped"`
	AdminsCreated    int  `json:"admins_created"`
	NeedPassword     int  `json:"accounts_needing_a_password"`
	NetworksCreated  int  `json:"networks_created"`
	NetworksMatched  int  `json:"networks_matched"`
	SavedAdded       int  `json:"saved_added"`
	ScheduledAdded   int  `json:"scheduled_added"`
	InputAdded       int  `json:"input_history_added"`
	MarkersSet       int  `json:"read_markers_set"`
	ReactionsAdded   int  `json:"reactions_added"`
	MessagesAdded    int  `json:"messages_added"`
	MessagesExisting int  `json:"messages_already_there"`
	SettingsApplied  bool `json:"settings_applied"`
	DirectoryApplied bool `json:"directory_settings_applied"`

	Warnings   []string     `json:"warnings"`
	NewNetwork []NewNetwork `json:"-"`
}

func (r *Report) warn(format string, a ...interface{}) {
	if len(r.Warnings) < 20 {
		r.Warnings = append(r.Warnings, fmt.Sprintf(format, a...))
	}
}

func newID(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%s-%d-%s", prefix, time.Now().UnixNano(), hex.EncodeToString(b))
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for !utf8.ValidString(s) && len(s) > 0 {
		s = s[:len(s)-1]
	}
	return s
}

func validRole(r string) string {
	if r == "admin" {
		return "admin"
	}
	return "user"
}

type account struct {
	id   string
	skip bool
	nets map[string]string // network id in the file -> id here
}

// Restore reads a backup and adds what it holds. It never deletes. All of it
// happens in one transaction: if anything fails, nothing is changed.
func Restore(ctx context.Context, db *sql.DB, in io.Reader, o RestoreOptions) (rep *Report, err error) {
	if o.MaxRecords <= 0 {
		o.MaxRecords = defaultMaxRecords
	}
	if o.MaxBytes <= 0 {
		o.MaxBytes = defaultMaxBytes
	}
	if o.ExistingUsers == "" {
		o.ExistingUsers = "skip"
	}
	gz, err := gzip.NewReader(in)
	if err != nil {
		return nil, ErrFormat
	}
	defer gz.Close()
	sc := bufio.NewScanner(io.LimitReader(gz, o.MaxBytes+1))
	sc.Buffer(make([]byte, 64<<10), maxLine)

	if !sc.Scan() {
		return nil, ErrFormat
	}
	var h Header
	if json.Unmarshal(sc.Bytes(), &h) != nil || h.Format != Format {
		return nil, ErrFormat
	}
	if h.Version > Version {
		return nil, ErrNewer
	}
	if h.Version < 1 {
		return nil, ErrFormat
	}
	if h.Scope != o.Scope {
		return nil, fmt.Errorf("%w: it is a %s backup, and a %s backup is needed here", ErrScope, h.Scope, o.Scope)
	}
	var sealer *Sealer
	if h.Sealed {
		if sealer, err = openSealer(h, o.Passphrase); err != nil {
			return nil, err
		}
	}
	rep = &Report{Scope: h.Scope, CreatedAt: h.CreatedAt, History: h.History, Sealed: h.Sealed, DryRun: o.DryRun, Warnings: []string{}}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil || o.DryRun {
			tx.Rollback()
		}
	}()
	p := &restorer{ctx: ctx, tx: tx, o: o, rep: rep, sealer: sealer, accounts: map[string]*account{}}
	if o.Scope == ScopeUser {
		p.accounts[""] = &account{id: o.UserID, nets: map[string]string{}}
	}

	n := 0
	for sc.Scan() {
		if n++; n > o.MaxRecords {
			return nil, ErrTooBig
		}
		if err = ctx.Err(); err != nil {
			return nil, err
		}
		var rec Record
		if json.Unmarshal(sc.Bytes(), &rec) != nil {
			return nil, fmt.Errorf("%w: a line is damaged (record %d)", ErrFormat, n)
		}
		if err = p.record(rec); err != nil {
			return nil, err
		}
	}
	if err = sc.Err(); err != nil {
		if err == bufio.ErrTooLong {
			err = fmt.Errorf("%w: a line is far too long", ErrFormat)
		} else if err != nil && !strings.Contains(err.Error(), "context") {
			err = fmt.Errorf("%w: %v", ErrFormat, err)
		}
		return nil, err
	}
	if err = p.finish(); err != nil {
		return nil, err
	}
	if !o.DryRun {
		if err = tx.Commit(); err != nil {
			return nil, err
		}
	}
	return rep, nil
}

// pendingPrefs are preferences to write once every network is known, because
// they refer to networks by id and those ids change.
type pendingPrefs struct {
	a        *account
	d        UserData
	takeName bool
}

type restorer struct {
	pending  []pendingPrefs
	msgs     [][]interface{} // message rows waiting to be written together
	ctx      context.Context
	tx       *sql.Tx
	o        RestoreOptions
	rep      *Report
	sealer   *Sealer
	accounts map[string]*account
	orphaned int
	unknown  int
	badRows  int
}

const msgBatch = 500

// flushMessages writes the waiting messages in one statement. Rows that are
// already there (or repeat within the batch) are skipped by the database.
func (p *restorer) flushMessages() error {
	if len(p.msgs) == 0 {
		return nil
	}
	const cols = 13
	var sb strings.Builder
	sb.WriteString(`INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid, target, reply_to, edited, redacted) VALUES `)
	args := make([]interface{}, 0, len(p.msgs)*cols)
	for i, row := range p.msgs {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteByte('(')
		for c := 0; c < cols; c++ {
			if c > 0 {
				sb.WriteByte(',')
			}
			fmt.Fprintf(&sb, "$%d", i*cols+c+1)
		}
		sb.WriteByte(')')
		args = append(args, row...)
	}
	sb.WriteString(` ON CONFLICT DO NOTHING`)
	res, err := p.tx.ExecContext(p.ctx, sb.String(), args...)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	p.rep.MessagesAdded += int(n)
	p.rep.MessagesExisting += len(p.msgs) - int(n)
	p.msgs = p.msgs[:0]
	return nil
}

func (p *restorer) finish() error {
	if err := p.flushMessages(); err != nil {
		return err
	}
	for _, pp := range p.pending {
		if err := p.applyPrefs(pp); err != nil {
			return err
		}
	}
	if p.orphaned > 0 {
		p.rep.warn("%d records referred to a network that is not in the file and were left out", p.orphaned)
	}
	if p.unknown > 0 {
		p.rep.warn("%d records of a kind this version does not know were left out", p.unknown)
	}
	if p.badRows > 0 {
		p.rep.warn("%d records were not valid and were left out", p.badRows)
	}
	return nil
}

func (p *restorer) acct(u string) *account {
	if p.o.Scope == ScopeUser {
		return p.accounts[""]
	}
	a := p.accounts[u]
	if a == nil || a.skip {
		return nil
	}
	return a
}

func (p *restorer) record(rec Record) error {
	if rec.T == kSetting {
		return p.setting(rec)
	}
	if rec.T == kUser {
		return p.user(rec)
	}
	a := p.acct(rec.U)
	if a == nil {
		return nil // an account that was skipped, or one the file never introduced
	}
	switch rec.T {
	case kNetwork:
		return p.network(a, rec)
	case kLogSetting:
		var d logSettingData
		if json.Unmarshal(rec.D, &d) != nil || d.RetentionDays < 0 {
			p.badRows++
			return nil
		}
		q := `INSERT INTO log_settings (user_id, enabled, retention_days) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO NOTHING`
		if p.o.ApplySettings {
			q = `INSERT INTO log_settings (user_id, enabled, retention_days) VALUES ($1,$2,$3)
				ON CONFLICT (user_id) DO UPDATE SET enabled=EXCLUDED.enabled, retention_days=EXCLUDED.retention_days, updated_at=NOW()`
		}
		_, err := p.tx.ExecContext(p.ctx, q, a.id, d.Enabled, d.RetentionDays)
		return err
	case kSaved:
		var d savedData
		net, ok := p.decode(a, rec, &d, func() string { return d.NetworkID })
		if !ok {
			return nil
		}
		if d.MsgID == "" || d.Target == "" {
			p.badRows++
			return nil
		}
		res, err := p.tx.ExecContext(p.ctx, `INSERT INTO saved_items (user_id, network_id, target, msgid, nick, text, msg_time, remind_at, reminded_at, created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (user_id, network_id, msgid) DO NOTHING`,
			a.id, net, clip(d.Target, 256), clip(d.MsgID, 256), clip(d.Nick, 128), clip(d.Text, 16<<10), nz(d.MsgTime), d.RemindAt, d.RemindedAt, nz(d.CreatedAt))
		return p.added(res, err, &p.rep.SavedAdded)
	case kScheduled:
		var d scheduledData
		net, ok := p.decode(a, rec, &d, func() string { return d.NetworkID })
		if !ok {
			return nil
		}
		onLatest := d.OnLatest
		if onLatest != "drop" {
			onLatest = "send"
		}
		if d.Text == "" || len(d.Text) > store.MaxScheduledBytes || strings.ContainsAny(d.Text, "\r\n\x00") || d.Target == "" || len(d.Target) > 64 || strings.ContainsAny(d.Target, " ,\r\n\x00\x01") || d.DueAt.IsZero() {
			p.badRows++
			return nil
		}
		// The same limit as scheduling by hand, so a restore cannot overfill it.
		var n int
		if err := p.tx.QueryRowContext(p.ctx, `SELECT COUNT(*) FROM scheduled_messages WHERE user_id=$1 AND status IN ('waiting','sending','missed','failed')`, a.id).Scan(&n); err != nil {
			return err
		}
		if n >= store.MaxScheduledPerUser {
			p.badRows++
			return nil
		}
		res, err := p.tx.ExecContext(p.ctx, `INSERT INTO scheduled_messages (user_id, network_id, target, text, action, due_at, tz, when_back, latest_at, on_latest, created_at)
			SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 WHERE NOT EXISTS (
			  SELECT 1 FROM scheduled_messages WHERE user_id=$1 AND network_id=$2 AND target=$3 AND text=$4 AND due_at=$6 AND status IN ('waiting','sending','missed','failed'))`,
			a.id, net, d.Target, d.Text, d.Action, d.DueAt.UTC(), clip(d.TZ, 64), d.WhenBack && !strings.ContainsAny(d.Target[:1], "#&!+"), d.LatestAt, onLatest, nz(d.CreatedAt))
		return p.added(res, err, &p.rep.ScheduledAdded)
	case kInput:
		var d inputData
		net, ok := p.decode(a, rec, &d, func() string { return d.NetworkID })
		if !ok {
			return nil
		}
		if d.Text == "" {
			p.badRows++
			return nil
		}
		res, err := p.tx.ExecContext(p.ctx, `INSERT INTO input_history (user_id, network_id, target, text, created_at)
			SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS (SELECT 1 FROM input_history WHERE user_id=$1 AND network_id=$2 AND target=$3 AND text=$4 AND created_at=$5)`,
			a.id, net, clip(d.Target, 256), clip(d.Text, 16<<10), nz(d.CreatedAt))
		return p.added(res, err, &p.rep.InputAdded)
	case kMarker:
		var d markerData
		net, ok := p.decode(a, rec, &d, func() string { return d.NetworkID })
		if !ok {
			return nil
		}
		// The position is a time; the row number it was paired with does not
		// carry over to this database, so it starts at 0.
		res, err := p.tx.ExecContext(p.ctx, `INSERT INTO read_markers (user_id, network_id, target, cursor_ts, cursor_id)
			VALUES ($1,$2,$3,$4,0) ON CONFLICT (user_id, network_id, target) DO UPDATE
			SET cursor_ts = EXCLUDED.cursor_ts, cursor_id = 0, updated_at = NOW() WHERE read_markers.cursor_ts < EXCLUDED.cursor_ts`,
			a.id, net, clip(d.Target, 256), nz(d.CursorTS))
		return p.added(res, err, &p.rep.MarkersSet)
	case kReaction:
		var d reactionData
		net, ok := p.decode(a, rec, &d, func() string { return d.NetworkID })
		if !ok {
			return nil
		}
		if d.MsgID == "" || d.Emoji == "" || d.Nick == "" {
			p.badRows++
			return nil
		}
		res, err := p.tx.ExecContext(p.ctx, `INSERT INTO reactions (user_id, network_id, target, msgid, nick, emoji, created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
			a.id, net, clip(d.Target, 256), clip(d.MsgID, 256), clip(d.Nick, 128), clip(d.Emoji, 64), nz(d.CreatedAt))
		return p.added(res, err, &p.rep.ReactionsAdded)
	case kMessage:
		if !p.o.History {
			return nil
		}
		var d messageData
		net, ok := p.decode(a, rec, &d, func() string { return d.NetworkID })
		if !ok {
			return nil
		}
		if d.Type == "" || d.Timestamp.IsZero() {
			p.badRows++
			return nil
		}
		p.msgs = append(p.msgs, []interface{}{a.id, net, clip(d.NetworkName, 256), clip(d.Channel, 256), clip(d.Nick, 128), clip(d.Type, 32),
			clip(d.Text, 16<<10), d.Timestamp, clip(d.MsgID, 256), clip(d.Target, 256), clip(d.ReplyTo, 256), d.Edited, d.Redacted})
		if len(p.msgs) >= msgBatch {
			return p.flushMessages()
		}
		return nil
	default:
		p.unknown++
		return nil
	}
}

func nz(t time.Time) time.Time {
	if t.IsZero() {
		return time.Now().UTC()
	}
	return t
}

// decode reads a record's data and finds the network here that its network id
// in the file stands for.
func (p *restorer) decode(a *account, rec Record, d interface{}, netID func() string) (string, bool) {
	if json.Unmarshal(rec.D, d) != nil {
		p.badRows++
		return "", false
	}
	net, ok := a.nets[netID()]
	if !ok {
		p.orphaned++
		return "", false
	}
	return net, true
}

func (p *restorer) added(res sql.Result, err error, counter *int) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		*counter++
	}
	return nil
}

func (p *restorer) user(rec Record) error {
	var d UserData
	if json.Unmarshal(rec.D, &d) != nil {
		p.badRows++
		return nil
	}
	if p.o.Scope == ScopeUser {
		if p.o.ApplySettings {
			p.pending = append(p.pending, pendingPrefs{a: p.accounts[""], d: d, takeName: true})
			p.rep.SettingsApplied = true
		}
		return nil
	}

	username := strings.TrimSpace(d.Username)
	if username == "" || len(username) > 128 || strings.ContainsAny(username, "\x00\r\n\t ") {
		p.badRows++
		p.accounts[rec.U] = &account{skip: true}
		return nil
	}
	var id, source string
	err := p.tx.QueryRowContext(p.ctx, `SELECT id, auth_source FROM users WHERE lower(username)=lower($1)`, username).Scan(&id, &source)
	switch {
	case err == nil:
		if p.o.ExistingUsers != "merge" {
			p.rep.AccountsSkipped++
			p.accounts[rec.U] = &account{skip: true}
			return nil
		}
		p.rep.AccountsMerged++
		p.accounts[rec.U] = &account{id: id, nets: map[string]string{}}
		if p.o.ApplySettings {
			p.pending = append(p.pending, pendingPrefs{a: p.accounts[rec.U], d: d, takeName: source != "ldap"})
		}
		return nil
	case err != sql.ErrNoRows:
		return err
	}

	hash, err := p.sealer.open(d.PasswordHash, "user:password_hash")
	if err != nil {
		return err
	}
	source = d.AuthSource
	if source != "ldap" {
		source = "local"
	}
	if source == "local" && !strings.HasPrefix(hash, "$2") {
		hash = "" // no usable password came with it
		p.rep.NeedPassword++
	}
	role := validRole(d.Role)
	id = newID("usr")
	now := time.Now().UTC()
	if _, err := p.tx.ExecContext(p.ctx, `INSERT INTO users (id, username, password_hash, display_name, role, auth_source, created_at, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		id, username, hash, clip(d.DisplayName, 256), role, source, nz(d.CreatedAt), now); err != nil {
		return err
	}
	p.rep.AccountsCreated++
	if role == "admin" {
		p.rep.AdminsCreated++
	}
	acct := &account{id: id, nets: map[string]string{}}
	p.accounts[rec.U] = acct
	p.pending = append(p.pending, pendingPrefs{a: acct, d: d, takeName: false})
	return nil
}

// applyPrefs overwrites a person's preferences with the file's, pointing the
// ones that name networks at the networks they now have. A display name is
// only taken for accounts whose name lives here, not in a directory.
func (p *restorer) applyPrefs(pp pendingPrefs) error {
	d, m := pp.d, pp.a.nets
	_, err := p.tx.ExecContext(p.ctx, `UPDATE users SET
		theme = CASE WHEN $2 <> '' THEN $2 ELSE theme END,
		sidebar_collapsed = CASE WHEN $3 <> '' THEN $3 ELSE sidebar_collapsed END,
		sidebar_network_order = CASE WHEN $4 <> '' THEN $4 ELSE sidebar_network_order END,
		sidebar_starred = CASE WHEN $5 <> '' THEN $5 ELSE sidebar_starred END,
		sidebar_muted = CASE WHEN $6 <> '' THEN $6 ELSE sidebar_muted END,
		sidebar_ignored = CASE WHEN $7 <> '' THEN $7 ELSE sidebar_ignored END,
		default_channels = CASE WHEN $8 <> '' THEN $8 ELSE default_channels END,
		display_name = CASE WHEN $9 AND $10 <> '' THEN $10 ELSE display_name END,
		updated_at = NOW()
		WHERE id = $1`,
		pp.a.id, clip(d.Theme, 32), remapObject(d.SidebarCollapsed, m), remapList(d.SidebarNetworkOrder, m),
		remapObject(d.SidebarStarred, m), remapObject(d.SidebarMuted, m), clip(d.SidebarIgnored, 1<<16),
		remapObject(d.DefaultChannels, m), pp.takeName, clip(d.DisplayName, 256))
	return err
}

// remapObject renames the keys of a JSON object that are network ids from the
// file to the ids they have now. Keys that are not network ids stay. Anything
// that is not a JSON object gives "", meaning "leave the setting alone".
func remapObject(raw string, m map[string]string) string {
	var in map[string]json.RawMessage
	if raw == "" || len(raw) > 1<<16 || json.Unmarshal([]byte(raw), &in) != nil || in == nil {
		return ""
	}
	out := make(map[string]json.RawMessage, len(in))
	for k, v := range in {
		if nk, ok := m[k]; ok {
			k = nk
		}
		out[k] = v
	}
	b, err := json.Marshal(out)
	if err != nil {
		return ""
	}
	return string(b)
}

// remapList does the same for a JSON list of network ids, dropping the ones
// that are not in the file's networks.
func remapList(raw string, m map[string]string) string {
	var in []string
	if raw == "" || len(raw) > 1<<16 || json.Unmarshal([]byte(raw), &in) != nil {
		return ""
	}
	out := []string{}
	for _, id := range in {
		if nk, ok := m[id]; ok {
			out = append(out, nk)
		}
	}
	b, _ := json.Marshal(out)
	return string(b)
}

func (p *restorer) network(a *account, rec Record) error {
	var d NetworkData
	if json.Unmarshal(rec.D, &d) != nil || d.ID == "" || d.Name == "" || d.Host == "" || d.Nick == "" || d.Port < 1 || d.Port > 65535 {
		p.badRows++
		return nil
	}
	var err error
	if d.Password, err = p.sealer.open(d.Password, "network:password"); err != nil {
		return err
	}
	if d.SASLPassword, err = p.sealer.open(d.SASLPassword, "network:sasl_password"); err != nil {
		return err
	}
	if d.ClientKey, err = p.sealer.open(d.ClientKey, "network:client_key"); err != nil {
		return err
	}
	for _, list := range []*[]string{&d.AutoJoin, &d.OnConnect, &d.JoinedChans} {
		if *list == nil {
			*list = []string{} // the columns do not accept NULL
		}
		if len(*list) > 500 {
			*list = (*list)[:500]
		}
		for i, s := range *list {
			(*list)[i] = clip(s, 512)
		}
	}

	var existing string
	err = p.tx.QueryRowContext(p.ctx, `SELECT id FROM networks WHERE user_id=$1 AND lower(name)=lower($2) AND lower(host)=lower($3) AND port=$4 LIMIT 1`,
		a.id, d.Name, d.Host, d.Port).Scan(&existing)
	switch {
	case err == nil:
		a.nets[d.ID] = existing
		p.rep.NetworksMatched++
		if p.o.ApplySettings {
			// Their settings from the file, but a secret only when the file has one.
			_, err = p.tx.ExecContext(p.ctx, `UPDATE networks SET tls=$2, tls_insecure=$3, nick=$4, alt_nick=$5, username=$6, realname=$7,
				auto_join=$8, on_connect=$9, sasl_mechanism=$10, sasl_username=$11, require_sasl=$12, client_cert=$13,
				password = CASE WHEN $14 <> '' THEN $14 ELSE password END,
				sasl_password = CASE WHEN $15 <> '' THEN $15 ELSE sasl_password END,
				client_key = CASE WHEN $16 <> '' THEN $16 ELSE client_key END, updated_at=NOW() WHERE id=$1 AND user_id=$17`,
				existing, d.TLS, d.TLSInsecure, clip(d.Nick, 64), clip(d.AltNick, 64), clip(d.Username, 128), clip(d.Realname, 256),
				pq.Array(d.AutoJoin), pq.Array(d.OnConnect), clip(d.SASLMechanism, 32), clip(d.SASLUsername, 256), d.RequireSASL,
				clip(d.ClientCert, 32<<10), d.Password, d.SASLPassword, d.ClientKey, a.id)
		}
		return err
	case err != sql.ErrNoRows:
		return err
	}
	id := newID("net")
	now := time.Now().UTC()
	if _, err := p.tx.ExecContext(p.ctx, `INSERT INTO networks (id, user_id, name, host, port, tls, password, nick, alt_nick, username, realname,
		auto_join, sasl_mechanism, sasl_username, sasl_password, on_connect, joined_chans, created_at, updated_at,
		tls_insecure, client_cert, client_key, require_sasl)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
		id, a.id, clip(d.Name, 128), clip(d.Host, 255), d.Port, d.TLS, d.Password, clip(d.Nick, 64), clip(d.AltNick, 64),
		clip(d.Username, 128), clip(d.Realname, 256), pq.Array(d.AutoJoin), clip(d.SASLMechanism, 32), clip(d.SASLUsername, 256),
		d.SASLPassword, pq.Array(d.OnConnect), pq.Array(d.JoinedChans), now, now, d.TLSInsecure, clip(d.ClientCert, 32<<10),
		d.ClientKey, d.RequireSASL); err != nil {
		return err
	}
	a.nets[d.ID] = id
	p.rep.NetworksCreated++
	p.rep.NewNetwork = append(p.rep.NewNetwork, NewNetwork{UserID: a.id, NetworkID: id})
	return nil
}

func (p *restorer) setting(rec Record) error {
	if p.o.Scope != ScopeInstance || !p.o.ApplySettings {
		return nil
	}
	var d SettingData
	if json.Unmarshal(rec.D, &d) != nil || !allowedSettings[d.Key] {
		p.badRows++
		return nil
	}
	value := d.Value
	if d.Secret {
		plain, err := p.sealer.open(d.Value, "setting:"+d.Key)
		if err != nil {
			return err
		}
		if p.o.SealSetting == nil {
			p.rep.warn("the directory lookup password was not restored: this server has no SETTINGS_KEY to keep it with; set one and restore again")
			return nil
		}
		if value, err = p.o.SealSetting(plain); err != nil {
			return err
		}
	} else if d.Key == "ldap" {
		var saved config.LDAPSaved
		if json.Unmarshal([]byte(d.Value), &saved) != nil {
			p.badRows++
			return nil
		}
	}
	if _, err := p.tx.ExecContext(p.ctx, `INSERT INTO app_settings (key, value, updated_by) VALUES ($1,$2,'backup restore')
		ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=NOW()`, d.Key, value); err != nil {
		return err
	}
	p.rep.DirectoryApplied = true
	return nil
}
