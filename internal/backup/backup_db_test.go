package backup_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/backup"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

var ctx = context.Background()

type person struct {
	u   *users.User
	net string
}

// seed makes an account with a network, preferences and one of everything a
// backup carries.
func seed(t *testing.T, db *store.DB, name string, role users.Role, nmsgs int) person {
	t.Helper()
	u := &users.User{Username: name, Role: role, DisplayName: strings.ToUpper(name[:1]) + name[1:]}
	if err := u.SetPassword("password-of-" + name); err != nil {
		t.Fatal(err)
	}
	u, err := db.CreateUser(u)
	if err != nil {
		t.Fatal(err)
	}
	n, err := db.CreateNetwork(u.ID, &networks.Network{Name: "Libera", Host: "irc.libera.chat", Port: 6697, TLS: true, Nick: name,
		Password: "server-pass-" + name, SASLMechanism: "PLAIN", SASLUsername: name, SASLPassword: "sasl-pass-" + name,
		AutoJoin: []string{"#go-nuts", "#korechat"}})
	if err != nil {
		t.Fatal(err)
	}
	raw := db.RawDB()
	exec := func(q string, a ...interface{}) {
		t.Helper()
		if _, err := raw.Exec(q, a...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`UPDATE users SET theme='sepia', sidebar_starred=$2, sidebar_muted=$3, sidebar_network_order=$4, sidebar_collapsed=$5, default_channels=$6 WHERE id=$1`,
		u.ID, fmt.Sprintf(`{"%s":["#go-nuts"]}`, n.ID), fmt.Sprintf(`{"%s":["#quiet"]}`, n.ID), fmt.Sprintf(`["%s"]`, n.ID),
		fmt.Sprintf(`{"%s":true}`, n.ID), fmt.Sprintf(`{"%s":"#go-nuts"}`, n.ID))
	exec(`INSERT INTO log_settings (user_id, enabled, retention_days) VALUES ($1,true,30)`, u.ID)
	base := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	for i := 0; i < nmsgs; i++ {
		exec(`INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid) VALUES ($1,$2,'Libera','#go-nuts','bob','PRIVMSG',$3,$4,$5)`,
			u.ID, n.ID, fmt.Sprintf("line %d from %s", i, name), base.Add(time.Duration(i)*time.Minute), fmt.Sprintf("m-%s-%d", name, i))
	}
	exec(`INSERT INTO saved_items (user_id, network_id, target, msgid, nick, text, msg_time, remind_at) VALUES ($1,$2,'#go-nuts',$3,'bob','keep this',$4,$5)`,
		u.ID, n.ID, "m-"+name+"-0", base, base.Add(24*time.Hour))
	exec(`INSERT INTO input_history (user_id, network_id, target, text, created_at) VALUES ($1,$2,'#go-nuts','hello there',$3)`, u.ID, n.ID, base)
	exec(`INSERT INTO reactions (user_id, network_id, target, msgid, nick, emoji, created_at) VALUES ($1,$2,'#go-nuts',$3,'carol','👍',$4)`, u.ID, n.ID, "m-"+name+"-0", base)
	exec(`INSERT INTO read_markers (user_id, network_id, target, cursor_ts, cursor_id) VALUES ($1,$2,'#go-nuts',$3,5)`, u.ID, n.ID, base.Add(10*time.Minute))
	// two messages waiting to be sent and one that already went out (not kept)
	exec(`INSERT INTO scheduled_messages (user_id, network_id, target, text, due_at, tz) VALUES ($1,$2,'#go-nuts','see you at nine',$3,'America/Chicago')`, u.ID, n.ID, base.Add(48*time.Hour))
	exec(`INSERT INTO scheduled_messages (user_id, network_id, target, text, action, due_at, when_back, latest_at, on_latest) VALUES ($1,$2,'bob','waves',true,$3,true,$4,'drop')`, u.ID, n.ID, base.Add(49*time.Hour), base.Add(53*time.Hour))
	exec(`INSERT INTO scheduled_messages (user_id, network_id, target, text, due_at, status, finished_at) VALUES ($1,$2,'#go-nuts','already sent',$3,'sent',$3)`, u.ID, n.ID, base)
	return person{u: u, net: n.ID}
}

func count(t *testing.T, db *store.DB, table, userID string) int {
	t.Helper()
	var n int
	if err := db.RawDB().QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE user_id=$1`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func snapshot(t *testing.T, db *store.DB) string {
	t.Helper()
	var parts []string
	for _, tb := range []string{"users", "networks", "message_logs", "saved_items", "input_history", "reactions", "read_markers", "log_settings", "app_settings"} {
		var n int
		if err := db.RawDB().QueryRow(`SELECT COUNT(*) FROM ` + tb).Scan(&n); err != nil {
			t.Fatal(err)
		}
		parts = append(parts, fmt.Sprintf("%s=%d", tb, n))
	}
	return strings.Join(parts, " ")
}

func exportUser(t *testing.T, db *store.DB, id string, o backup.ExportOptions) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := backup.ExportUser(ctx, db.RawDB(), id, &buf, o); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func gunzip(t *testing.T, b []byte) string {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func gz(t *testing.T, lines ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	w.Write([]byte(strings.Join(lines, "\n") + "\n"))
	w.Close()
	return buf.Bytes()
}

func restoreUser(db *store.DB, file []byte, id string, o backup.RestoreOptions) (*backup.Report, error) {
	o.Scope, o.UserID = backup.ScopeUser, id
	return backup.Restore(ctx, db.RawDB(), bytes.NewReader(file), o)
}

func TestUserBackupRoundTripsIntoAnotherAccount(t *testing.T) {
	db := testdb.New(t)
	alice := seed(t, db, "alice", users.RoleUser, 5)
	bob := seed(t, db, "bob", users.RoleUser, 2)
	file := exportUser(t, db, alice.u.ID, backup.ExportOptions{History: true, Passphrase: "correct horse battery"})

	// Restore into a person with nothing.
	zed, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})
	bobBefore := snapshotOf(t, db, bob.u.ID)
	rep, err := restoreUser(db, file, zed.ID, backup.RestoreOptions{Passphrase: "correct horse battery", History: true, ApplySettings: true})
	if err != nil {
		t.Fatal(err)
	}
	if rep.NetworksCreated != 1 || rep.MessagesAdded != 5 || rep.SavedAdded != 1 || rep.ScheduledAdded != 2 || rep.InputAdded != 1 || rep.ReactionsAdded != 1 || rep.MarkersSet != 1 || !rep.SettingsApplied {
		t.Errorf("report: %+v", rep)
	}
	if len(rep.NewNetwork) != 1 || rep.NewNetwork[0].UserID != zed.ID {
		t.Errorf("new networks: %+v", rep.NewNetwork)
	}

	nets, _ := db.ListNetworks(zed.ID)
	if len(nets) != 1 || nets[0].Name != "Libera" || nets[0].ID == alice.net || nets[0].UserID != zed.ID {
		t.Fatalf("networks: %+v", nets)
	}
	got, _ := db.GetNetwork(zed.ID, nets[0].ID)
	if got.Password != "server-pass-alice" || got.SASLPassword != "sasl-pass-alice" || got.SASLUsername != "alice" || len(got.AutoJoin) != 2 || !got.TLS {
		t.Errorf("network restored as %+v", got)
	}
	if count(t, db, "message_logs", zed.ID) != 5 || count(t, db, "saved_items", zed.ID) != 1 || count(t, db, "reactions", zed.ID) != 1 {
		t.Error("data was not restored")
	}
	// waiting messages come back as waiting, pointing at the new network; the one already sent does not
	if count(t, db, "scheduled_messages", zed.ID) != 2 {
		t.Errorf("%d waiting messages restored, want 2", count(t, db, "scheduled_messages", zed.ID))
	}
	var held bool
	var onLatest, status, netID string
	if err := db.RawDB().QueryRow(`SELECT when_back, on_latest, status, network_id FROM scheduled_messages WHERE user_id=$1 AND target='bob'`, zed.ID).Scan(&held, &onLatest, &status, &netID); err != nil ||
		!held || onLatest != "drop" || status != "waiting" || netID != nets[0].ID {
		t.Errorf("held message restored as held=%v on_latest=%s status=%s net=%s (%v)", held, onLatest, status, netID, err)
	}
	// Preferences follow the new network id.
	var theme, starred, order, defaults string
	db.RawDB().QueryRow(`SELECT theme, sidebar_starred, sidebar_network_order, default_channels FROM users WHERE id=$1`, zed.ID).Scan(&theme, &starred, &order, &defaults)
	if theme != "sepia" || !strings.Contains(starred, nets[0].ID) || strings.Contains(starred, alice.net) ||
		!strings.Contains(order, nets[0].ID) || !strings.Contains(defaults, nets[0].ID) {
		t.Errorf("prefs: theme=%s starred=%s order=%s defaults=%s", theme, starred, order, defaults)
	}
	// Nothing else moved: alice and bob are exactly as they were.
	if snapshotOf(t, db, bob.u.ID) != bobBefore || count(t, db, "message_logs", alice.u.ID) != 5 {
		t.Error("someone else's data changed")
	}
	if n, _ := db.ListNetworks(alice.u.ID); len(n) != 1 || n[0].ID != alice.net {
		t.Error("the source account's network changed")
	}

	// Restoring again adds nothing.
	rep2, err := restoreUser(db, file, zed.ID, backup.RestoreOptions{Passphrase: "correct horse battery", History: true, ApplySettings: true})
	if err != nil {
		t.Fatal(err)
	}
	if rep2.NetworksCreated != 0 || rep2.NetworksMatched != 1 || rep2.MessagesAdded != 0 || rep2.MessagesExisting != 5 || rep2.SavedAdded != 0 || rep2.ScheduledAdded != 0 || rep2.InputAdded != 0 || rep2.ReactionsAdded != 0 {
		t.Errorf("second restore added things: %+v", rep2)
	}
	if n, _ := db.ListNetworks(zed.ID); len(n) != 1 {
		t.Errorf("a second restore made %d networks", len(n))
	}
}

func snapshotOf(t *testing.T, db *store.DB, userID string) string {
	t.Helper()
	var parts []string
	for _, tb := range []string{"networks", "message_logs", "saved_items", "input_history", "reactions", "read_markers", "log_settings", "scheduled_messages"} {
		parts = append(parts, fmt.Sprintf("%s=%d", tb, count(t, db, tb, userID)))
	}
	var theme, starred string
	db.RawDB().QueryRow(`SELECT theme, sidebar_starred FROM users WHERE id=$1`, userID).Scan(&theme, &starred)
	return strings.Join(parts, " ") + " " + theme + starred
}

func TestPreviewIsExactAndChangesNothing(t *testing.T) {
	db := testdb.New(t)
	alice := seed(t, db, "alice", users.RoleUser, 7)
	file := exportUser(t, db, alice.u.ID, backup.ExportOptions{History: true, Passphrase: "a passphrase"})
	zed, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})

	before := snapshot(t, db)
	o := backup.RestoreOptions{Passphrase: "a passphrase", History: true, ApplySettings: true, DryRun: true}
	preview, err := restoreUser(db, file, zed.ID, o)
	if err != nil {
		t.Fatal(err)
	}
	if after := snapshot(t, db); after != before {
		t.Fatalf("the preview changed the database:\n before %s\n after  %s", before, after)
	}
	o.DryRun = false
	real, err := restoreUser(db, file, zed.ID, o)
	if err != nil {
		t.Fatal(err)
	}
	preview.DryRun, real.DryRun = false, false
	pj, _ := json.Marshal(preview)
	rj, _ := json.Marshal(real)
	if string(pj) != string(rj) {
		t.Errorf("the preview was not what happened:\n preview %s\n real    %s", pj, rj)
	}
}

func TestHistoryAndSecretsAreOptional(t *testing.T) {
	db := testdb.New(t)
	alice := seed(t, db, "alice", users.RoleUser, 4)

	// No history asked for: none in the file.
	plain := exportUser(t, db, alice.u.ID, backup.ExportOptions{})
	text := gunzip(t, plain)
	if strings.Contains(text, `"t":"message"`) {
		t.Error("history is in a backup that did not ask for it")
	}
	// No passphrase: no secrets, in any form.
	for _, secret := range []string{"server-pass-alice", "sasl-pass-alice", "password-of-alice", "$2a$"} {
		if strings.Contains(text, secret) {
			t.Errorf("the backup contains %q without a passphrase", secret)
		}
	}
	zed, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})
	rep, err := restoreUser(db, plain, zed.ID, backup.RestoreOptions{History: true, ApplySettings: true})
	if err != nil {
		t.Fatal(err)
	}
	if rep.MessagesAdded != 0 || rep.Sealed {
		t.Errorf("report: %+v", rep)
	}
	nets, _ := db.ListNetworks(zed.ID)
	got, _ := db.GetNetwork(zed.ID, nets[0].ID)
	if got.Password != "" || got.SASLPassword != "" || got.SASLUsername != "alice" {
		t.Errorf("secrets should be left out and the rest kept: %+v", got)
	}

	// With a passphrase the secrets are in the file, but sealed.
	sealed := exportUser(t, db, alice.u.ID, backup.ExportOptions{Passphrase: "pass phrase"})
	st := gunzip(t, sealed)
	for _, secret := range []string{"server-pass-alice", "sasl-pass-alice"} {
		if strings.Contains(st, secret) {
			t.Errorf("the sealed backup contains %q in the clear", secret)
		}
	}
	// History in a file restored with History off stays out.
	withHist := exportUser(t, db, alice.u.ID, backup.ExportOptions{History: true})
	other, _ := db.CreateUser(&users.User{Username: "other", PasswordHash: "x"})
	if rep, _ := restoreUser(db, withHist, other.ID, backup.RestoreOptions{History: false}); rep.MessagesAdded != 0 || count(t, db, "message_logs", other.ID) != 0 {
		t.Error("history was restored although it was not asked for")
	}
}

func TestPassphraseIsChecked(t *testing.T) {
	db := testdb.New(t)
	alice := seed(t, db, "alice", users.RoleUser, 1)
	file := exportUser(t, db, alice.u.ID, backup.ExportOptions{Passphrase: "right one"})
	zed, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})
	for _, pass := range []string{"", "wrong", "right one "} {
		before := snapshot(t, db)
		if _, err := restoreUser(db, file, zed.ID, backup.RestoreOptions{Passphrase: pass}); !errors.Is(err, backup.ErrPassphrase) {
			t.Errorf("passphrase %q: err = %v, want ErrPassphrase", pass, err)
		}
		if snapshot(t, db) != before {
			t.Error("a refused restore changed the database")
		}
	}
	if _, err := restoreUser(db, file, zed.ID, backup.RestoreOptions{Passphrase: "right one"}); err != nil {
		t.Errorf("the right passphrase: %v", err)
	}
}

func TestFilesThatAreNotUsableAreRefusedAndChangeNothing(t *testing.T) {
	db := testdb.New(t)
	alice := seed(t, db, "alice", users.RoleUser, 3)
	good := exportUser(t, db, alice.u.ID, backup.ExportOptions{History: true})
	zed, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})
	hdr := func(mut func(h map[string]interface{})) string {
		h := map[string]interface{}{"format": backup.Format, "version": backup.Version, "scope": "user"}
		mut(h)
		b, _ := json.Marshal(h)
		return string(b)
	}
	ok := func(h string) []byte { return gz(t, h) }

	cases := []struct {
		name string
		file []byte
		want error
	}{
		{"not gzip", []byte("hello"), backup.ErrFormat},
		{"empty", gz(t), backup.ErrFormat},
		{"not json", gz(t, "this is not json"), backup.ErrFormat},
		{"another format", ok(hdr(func(h map[string]interface{}) { h["format"] = "something-else" })), backup.ErrFormat},
		{"from the future", ok(hdr(func(h map[string]interface{}) { h["version"] = backup.Version + 1 })), backup.ErrNewer},
		{"version zero", ok(hdr(func(h map[string]interface{}) { h["version"] = 0 })), backup.ErrFormat},
		{"an instance backup given as a user backup", ok(hdr(func(h map[string]interface{}) { h["scope"] = "instance" })), backup.ErrScope},
		{"a damaged line", gz(t, hdr(func(map[string]interface{}) {}), `{"t":"network","d":{`), backup.ErrFormat},
		{"a line far too long", gz(t, hdr(func(map[string]interface{}) {}), `{"t":"input","d":{"text":"`+strings.Repeat("x", 5<<20)+`"}}`), backup.ErrFormat},
	}
	for _, c := range cases {
		before := snapshot(t, db)
		_, err := restoreUser(db, c.file, zed.ID, backup.RestoreOptions{})
		if !errors.Is(err, c.want) {
			t.Errorf("%s: err = %v, want %v", c.name, err, c.want)
		}
		if snapshot(t, db) != before {
			t.Errorf("%s: the database changed", c.name)
		}
	}

	// A file cut off part way fails as a whole: nothing from before the cut stays.
	before := snapshot(t, db)
	if _, err := restoreUser(db, good[:len(good)*2/3], zed.ID, backup.RestoreOptions{History: true}); err == nil {
		t.Error("a truncated file was accepted")
	}
	if snapshot(t, db) != before {
		t.Error("a truncated restore left part of its data behind")
	}
	// Too many records.
	if _, err := restoreUser(db, good, zed.ID, backup.RestoreOptions{History: true, MaxRecords: 3}); !errors.Is(err, backup.ErrTooBig) {
		t.Errorf("record limit: %v", err)
	}
	if snapshot(t, db) != before {
		t.Error("a restore over the limit changed the database")
	}
	// An instance backup is not accepted as a user backup, and the other way.
	var inst bytes.Buffer
	backup.ExportInstance(ctx, db.RawDB(), &inst, backup.ExportOptions{Passphrase: "pp pp pp pp"}, nil)
	if _, err := restoreUser(db, inst.Bytes(), zed.ID, backup.RestoreOptions{Passphrase: "pp pp pp pp"}); !errors.Is(err, backup.ErrScope) {
		t.Errorf("instance file as user backup: %v", err)
	}
	if _, err := backup.Restore(ctx, db.RawDB(), bytes.NewReader(good), backup.RestoreOptions{Scope: backup.ScopeInstance}); !errors.Is(err, backup.ErrScope) {
		t.Errorf("user file as instance backup: %v", err)
	}
}

// A hand made file must not be able to reach anyone but the person restoring.
func TestAHostileUserBackupCannotTouchOtherAccounts(t *testing.T) {
	db := testdb.New(t)
	victim := seed(t, db, "victim", users.RoleUser, 3)
	attacker, _ := db.CreateUser(&users.User{Username: "attacker", PasswordHash: "x"})
	before := snapshotOf(t, db, victim.u.ID)

	line := func(kind, user string, d interface{}) string {
		raw, _ := json.Marshal(d)
		b, _ := json.Marshal(map[string]interface{}{"t": kind, "u": user, "d": json.RawMessage(raw)})
		return string(b)
	}
	now := time.Now().UTC()
	file := gz(t,
		`{"format":"korechat-backup","version":1,"scope":"user","history":true}`,
		// Tries to be the victim, and to become an admin.
		line("user", victim.u.ID, backup.UserData{Username: "victim", Role: "admin", AuthSource: "ldap", PasswordHash: "$2a$10$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", Theme: "dark"}),
		// Writes into the victim's network by naming its id.
		line("message", victim.u.ID, map[string]interface{}{"network_id": victim.net, "type": "PRIVMSG", "text": "planted", "timestamp": now, "channel": "#go-nuts", "nick": "evil"}),
		line("saved", "", map[string]interface{}{"network_id": victim.net, "target": "#go-nuts", "msgid": "planted", "text": "planted"}),
		line("reaction", "", map[string]interface{}{"network_id": victim.net, "target": "#x", "msgid": "m-victim-0", "nick": "evil", "emoji": "💀"}),
		line("setting", "", backup.SettingData{Key: "ldap", Value: `{"url":"ldaps://evil.example.net"}`}),
		line("setting", "", backup.SettingData{Key: "jwt_secret", Value: "x"}),
	)
	rep, err := restoreUser(db, file, attacker.ID, backup.RestoreOptions{History: true, ApplySettings: true})
	if err != nil {
		t.Fatal(err)
	}
	if snapshotOf(t, db, victim.u.ID) != before {
		t.Error("the victim's data changed")
	}
	if count(t, db, "message_logs", attacker.ID) != 0 || count(t, db, "saved_items", attacker.ID) != 0 || rep.MessagesAdded+rep.SavedAdded+rep.ReactionsAdded != 0 {
		t.Errorf("records for a network that is not in the file were accepted: %+v", rep)
	}
	var role, source string
	db.RawDB().QueryRow(`SELECT role, auth_source FROM users WHERE id=$1`, attacker.ID).Scan(&role, &source)
	if role != "user" || source != "local" {
		t.Errorf("the attacker became %s/%s", role, source)
	}
	if v, ok, _ := db.GetSetting("ldap"); ok || v.Value != "" {
		t.Error("a user backup wrote a server setting")
	}
	if rep.DirectoryApplied {
		t.Error("the report says directory settings were applied")
	}
	// Orphans are reported rather than silently dropped.
	if !strings.Contains(strings.Join(rep.Warnings, " "), "network that is not in the file") {
		t.Errorf("warnings: %v", rep.Warnings)
	}
}

func TestOversizedAndOddValuesAreClippedOrSkipped(t *testing.T) {
	db := testdb.New(t)
	zed, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})
	line := func(kind string, d interface{}) string {
		raw, _ := json.Marshal(d)
		b, _ := json.Marshal(map[string]interface{}{"t": kind, "d": json.RawMessage(raw)})
		return string(b)
	}
	file := gz(t,
		`{"format":"korechat-backup","version":1,"scope":"user","history":true}`,
		line("network", backup.NetworkData{ID: "n1", Name: "Net", Host: "irc.example.net", Port: 6697, Nick: "zed"}),
		line("network", backup.NetworkData{ID: "n2", Name: "Bad port", Host: "irc.example.net", Port: 99999, Nick: "zed"}),
		line("network", backup.NetworkData{ID: "n3", Name: "", Host: "x", Port: 1, Nick: "zed"}),
		line("input", map[string]interface{}{"network_id": "n1", "target": "#a", "text": strings.Repeat("é", 40000)}),
		line("input", map[string]interface{}{"network_id": "n1", "target": "#a", "text": ""}),
		line("message", map[string]interface{}{"network_id": "n1", "type": "PRIVMSG", "text": "no time"}),
		line("from-the-future", map[string]interface{}{"x": 1}),
		line("marker", map[string]interface{}{"network_id": "n1", "target": "#a"}),
	)
	rep, err := restoreUser(db, file, zed.ID, backup.RestoreOptions{History: true})
	if err != nil {
		t.Fatal(err)
	}
	if rep.NetworksCreated != 1 || rep.InputAdded != 1 || rep.MessagesAdded != 0 {
		t.Errorf("report: %+v", rep)
	}
	var l int
	var s string
	db.RawDB().QueryRow(`SELECT length(text), text FROM input_history WHERE user_id=$1`, zed.ID).Scan(&l, &s)
	if len(s) > 16<<10 || !strings.HasSuffix(s, "é") {
		t.Errorf("text was not clipped to a whole character: %d bytes", len(s))
	}
	w := strings.Join(rep.Warnings, " | ")
	if !strings.Contains(w, "not valid") || !strings.Contains(w, "kind this version does not know") {
		t.Errorf("warnings: %v", rep.Warnings)
	}
}

func TestInstanceBackupRoundTrip(t *testing.T) {
	src := testdb.New(t)
	root := seed(t, src, "root", users.RoleAdmin, 2)
	alice := seed(t, src, "alice", users.RoleUser, 3)
	carol, _ := src.CreateUser(&users.User{Username: "carol", AuthSource: users.SourceLDAP})
	src.PutSetting("ldap", `{"url":"ldaps://ldap.example.org","user_base":"ou=people"}`, "root")
	src.PutSetting("ldap.bind_password", "sealed-on-the-source", "root")

	var buf bytes.Buffer
	settings := []backup.SettingData{
		{Key: "ldap", Value: `{"url":"ldaps://ldap.example.org","user_base":"ou=people"}`},
		{Key: "ldap.bind_password", Value: "lookup-secret", Secret: true},
		{Key: "jwt_secret", Value: "must never be written"},
	}
	if err := backup.ExportInstance(ctx, src.RawDB(), &buf, backup.ExportOptions{History: true, Passphrase: "instance passphrase"}, settings); err != nil {
		t.Fatal(err)
	}
	text := gunzip(t, buf.Bytes())
	for _, secret := range []string{"lookup-secret", "server-pass-alice", "$2a$", "must never be written"} {
		if strings.Contains(text, secret) {
			t.Errorf("the instance backup contains %q in the clear", secret)
		}
	}

	// Into an empty instance.
	dst := testdb.New(t)
	var resealed string
	opts := backup.RestoreOptions{Scope: backup.ScopeInstance, Passphrase: "instance passphrase", History: true, ApplySettings: true,
		SealSetting: func(p string) (string, error) { resealed = "sealed:" + p; return resealed, nil }}
	rep, err := backup.Restore(ctx, dst.RawDB(), bytes.NewReader(buf.Bytes()), opts)
	if err != nil {
		t.Fatal(err)
	}
	if rep.AccountsCreated != 3 || rep.AdminsCreated != 1 || rep.NetworksCreated != 2 || rep.MessagesAdded != 5 || !rep.DirectoryApplied || rep.NeedPassword != 0 {
		t.Errorf("report: %+v", rep)
	}
	for _, c := range []struct {
		name   string
		role   users.Role
		source string
	}{{"root", users.RoleAdmin, "local"}, {"alice", users.RoleUser, "local"}, {"carol", users.RoleUser, "ldap"}} {
		u, err := dst.GetUserByUsername(c.name)
		if err != nil || u.Role != c.role || u.AuthSource != c.source {
			t.Errorf("%s restored as %+v, %v", c.name, u, err)
			continue
		}
		if c.source == "local" && !u.CheckPassword("password-of-"+c.name) {
			t.Errorf("%s cannot sign in with the old password after the restore", c.name)
		}
		if c.source == "ldap" && u.PasswordHash != "" {
			t.Errorf("a directory account got a password")
		}
	}
	a, _ := dst.GetUserByUsername("alice")
	if n, _ := dst.ListNetworks(a.ID); len(n) != 1 || n[0].ID == alice.net || count(t, dst, "message_logs", a.ID) != 3 {
		t.Errorf("alice's data did not arrive intact")
	}
	if v, ok, _ := dst.GetSetting("ldap"); !ok || !strings.Contains(v.Value, "ldaps://ldap.example.org") {
		t.Error("the directory settings were not restored")
	}
	if v, ok, _ := dst.GetSetting("ldap.bind_password"); !ok || v.Value != "sealed:lookup-secret" {
		t.Errorf("the lookup password was stored as %q", v.Value)
	}
	if _, ok, _ := dst.GetSetting("jwt_secret"); ok {
		t.Error("a setting outside the allowed list was written")
	}
	_ = root
	_ = carol

	// Restoring into an instance that has the accounts: skipped by default, merged on request.
	again, err := backup.Restore(ctx, dst.RawDB(), bytes.NewReader(buf.Bytes()), backup.RestoreOptions{Scope: backup.ScopeInstance, Passphrase: "instance passphrase", History: true})
	if err != nil {
		t.Fatal(err)
	}
	if again.AccountsSkipped != 3 || again.AccountsCreated != 0 || again.NetworksCreated != 0 || again.MessagesAdded != 0 {
		t.Errorf("a second restore (skip): %+v", again)
	}
	merged, err := backup.Restore(ctx, dst.RawDB(), bytes.NewReader(buf.Bytes()), backup.RestoreOptions{Scope: backup.ScopeInstance, Passphrase: "instance passphrase", History: true, ExistingUsers: "merge"})
	if err != nil {
		t.Fatal(err)
	}
	if merged.AccountsMerged != 3 || merged.AccountsCreated != 0 || merged.NetworksCreated != 0 || merged.NetworksMatched != 2 || merged.MessagesAdded != 0 || merged.MessagesExisting != 5 {
		t.Errorf("a second restore (merge): %+v", merged)
	}
	if n, _ := dst.ListNetworks(a.ID); len(n) != 1 {
		t.Error("merging made a duplicate network")
	}
}

func TestInstanceBackupDetails(t *testing.T) {
	src := testdb.New(t)
	seed(t, src, "alice", users.RoleUser, 1)

	var buf bytes.Buffer
	if err := backup.ExportInstance(ctx, src.RawDB(), &buf, backup.ExportOptions{}, nil); !errors.Is(err, backup.ErrPassphrase) {
		t.Errorf("an instance backup without a passphrase: %v", err)
	}
	buf.Reset()
	backup.ExportInstance(ctx, src.RawDB(), &buf, backup.ExportOptions{Passphrase: "p4ssphrase!"}, []backup.SettingData{{Key: "ldap.bind_password", Value: "pw", Secret: true}})

	// Without a key on the new server the directory password is reported, not lost silently.
	dst := testdb.New(t)
	rep, err := backup.Restore(ctx, dst.RawDB(), bytes.NewReader(buf.Bytes()), backup.RestoreOptions{Scope: backup.ScopeInstance, Passphrase: "p4ssphrase!", ApplySettings: true})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(rep.Warnings, " "), "SETTINGS_KEY") {
		t.Errorf("warnings: %v", rep.Warnings)
	}
	if _, ok, _ := dst.GetSetting("ldap.bind_password"); ok {
		t.Error("the password was stored with no key to protect it")
	}

	// Without ApplySettings the settings in the file are left alone.
	dst2 := testdb.New(t)
	rep2, _ := backup.Restore(ctx, dst2.RawDB(), bytes.NewReader(buf.Bytes()), backup.RestoreOptions{Scope: backup.ScopeInstance, Passphrase: "p4ssphrase!"})
	if rep2.DirectoryApplied {
		t.Error("settings were applied although not asked for")
	}
	// A role or source in a hand made file cannot do more than the allowed values.
	line := func(user string, d backup.UserData) string {
		raw, _ := json.Marshal(d)
		b, _ := json.Marshal(map[string]interface{}{"t": "user", "u": user, "d": json.RawMessage(raw)})
		return string(b)
	}
	file := gz(t, `{"format":"korechat-backup","version":1,"scope":"instance"}`,
		line("a", backup.UserData{Username: "god", Role: "superuser", AuthSource: "other", PasswordHash: "not-a-hash"}),
		line("b", backup.UserData{Username: "has space"}),
		line("c", backup.UserData{Username: ""}))
	dst3 := testdb.New(t)
	rep3, err := backup.Restore(ctx, dst3.RawDB(), bytes.NewReader(file), backup.RestoreOptions{Scope: backup.ScopeInstance})
	if err != nil {
		t.Fatal(err)
	}
	g, err := dst3.GetUserByUsername("god")
	if err != nil || g.Role != users.RoleUser || g.AuthSource != users.SourceLocal || g.PasswordHash != "" || rep3.NeedPassword != 1 || rep3.AccountsCreated != 1 {
		t.Errorf("god: %+v %v report %+v", g, err, rep3)
	}
}

var _ = sql.ErrNoRows
