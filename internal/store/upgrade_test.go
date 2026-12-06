package store_test

import (
	"database/sql"
	_ "embed"
	"testing"

	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

//go:embed testdata/v1.0.0.sql
var v100 string

// A database made by v1.0.0, which had no schema_migrations table at all,
// must upgrade with today's code and keep everything it held.
func TestUpgradeFromV100(t *testing.T) {
	dsn := testdb.NewDSN(t)
	raw, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(v100); err != nil {
		t.Fatalf("loading the v1.0.0 snapshot: %v", err)
	}
	raw.Close()

	db, err := store.Open(dsn)
	if err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	defer db.Close()

	// Every later step left its mark. Most steps are safe-to-repeat DDL with
	// no row in schema_migrations, so look for what they build. When a
	// migration is added, add what it builds here.
	for _, c := range []struct{ table, column string }{
		{"message_logs", "msgid"}, {"message_logs", "target"}, {"message_logs", "reply_to"},
		{"message_logs", "edited"}, {"message_logs", "redacted"},
		{"read_markers", "user_id"}, {"reactions", "msgid"}, {"saved_items", "user_id"},
		{"users", "auth_source"}, {"push_subscriptions", "endpoint"}, {"app_settings", "key"}, {"users", "disabled_at"}, {"users", "sessions_valid_from"}, {"users", "directory_checked_at"}, {"users", "share_avatar"}, {"passkeys", "credential_id"},
	} {
		var n int
		err := db.RawDB().QueryRow(`SELECT COUNT(*) FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`, c.table, c.column).Scan(&n)
		if err != nil || n != 1 {
			t.Errorf("after the upgrade %s.%s is missing (%v)", c.table, c.column, err)
		}
	}

	// People keep their names, roles and the new account fields default sensibly.
	alice, err := db.GetUserByUsername("alice")
	if err != nil || alice.DisplayName != "Alice A" || alice.Role != users.RoleUser {
		t.Fatalf("alice after upgrade: %+v, %v", alice, err)
	}
	if alice.AuthSource != users.SourceLocal || alice.FromDirectory() {
		t.Errorf("an old account must stay a local one, got %q", alice.AuthSource)
	}
	all, err := db.ListUsers()
	if err != nil || len(all) != 2 {
		t.Fatalf("users: %d, %v", len(all), err)
	}

	// Their network, with its settings, still reads back.
	nets, err := db.ListNetworks("u-alice")
	if err != nil || len(nets) != 1 || nets[0].Host != "irc.libera.chat" || !nets[0].TLS {
		t.Fatalf("networks: %+v, %v", nets, err)
	}
	if len(nets[0].AutoJoin) != 2 {
		t.Errorf("auto-join lost: %v", nets[0].AutoJoin)
	}

	// History is intact, and channel, private and join lines are told apart.
	lg := logging.New(db.RawDB())
	page, err := lg.History("u-alice", logging.HistoryParams{NetworkID: "n-libera", Channel: "#go-nuts"})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Entries) != 2 || page.Entries[0].Text != "hello from the old days" {
		t.Errorf("channel history: %d entries %+v", len(page.Entries), page.Entries)
	}
	dm, err := lg.History("u-alice", logging.HistoryParams{NetworkID: "n-libera", Conversation: "bob"})
	if err != nil || len(dm.Entries) != 1 || dm.Entries[0].Text != "a private message" {
		t.Errorf("direct message history: %+v, %v", dm, err)
	}
	var rows int
	db.RawDB().QueryRow(`SELECT COUNT(*) FROM message_logs`).Scan(&rows)
	if rows != 4 {
		t.Errorf("%d log rows after upgrade, want 4", rows)
	}

	// The upgraded database works for new things, and a second start is a no-op.
	if _, err := db.CreateUser(&users.User{Username: "newcomer", PasswordHash: "x"}); err != nil {
		t.Errorf("creating a user after upgrade: %v", err)
	}
	db.Close()
	again, err := store.Open(dsn)
	if err != nil {
		t.Fatalf("second start: %v", err)
	}
	again.Close()
}
