package store_test

import (
	"database/sql"
	"net/url"
	"os"
	"testing"

	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/store"
)

// TestRehearseUpgrade upgrades a copy of a real database with the current
// code and checks that it still reads back. It only runs when REHEARSE_DSN is
// set (scripts/rehearse-upgrade.sh does that, against a throwaway Postgres
// holding a copy of your dump). It refuses anything that is not on this
// machine, so it can never run against a live database by mistake.
func TestRehearseUpgrade(t *testing.T) {
	dsn := os.Getenv("REHEARSE_DSN")
	if dsn == "" {
		t.Skip("REHEARSE_DSN not set; run scripts/rehearse-upgrade.sh")
	}
	u, err := url.Parse(dsn)
	if err != nil || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1") {
		t.Fatalf("refusing to rehearse on %q: only a database on this machine is allowed", u.Hostname())
	}

	raw, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	count := func(table string) int {
		var n int
		if err := raw.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
			return -1 // the table does not exist yet
		}
		return n
	}
	tables := []string{"users", "networks", "message_logs", "user_uploads", "log_settings"}
	before := map[string]int{}
	for _, tb := range tables {
		before[tb] = count(tb)
	}

	db, err := store.Open(dsn)
	if err != nil {
		t.Fatalf("UPGRADE FAILED: %v", err)
	}
	defer db.Close()

	for _, tb := range tables {
		after := count(tb)
		t.Logf("%-14s before %6d   after %6d", tb, before[tb], after)
		if before[tb] >= 0 && after != before[tb] {
			t.Errorf("%s changed size during the upgrade: %d -> %d", tb, before[tb], after)
		}
	}

	all, err := db.ListUsers()
	if err != nil {
		t.Fatalf("listing users: %v", err)
	}
	lg := logging.New(db.RawDB())
	for _, us := range all {
		nets, err := db.ListNetworks(us.ID)
		if err != nil {
			t.Errorf("%s: networks: %v", us.Username, err)
			continue
		}
		if g, err := db.GetUserByUsername(us.Username); err != nil || g.ID != us.ID {
			t.Errorf("%s: lookup by name: %v", us.Username, err)
		}
		for _, n := range nets {
			if _, err := lg.History(us.ID, logging.HistoryParams{NetworkID: n.ID, ServerOnly: true}); err != nil {
				t.Errorf("%s/%s: history: %v", us.Username, n.Name, err)
			}
		}
		t.Logf("user %-20s role %-6s source %-5s networks %d", us.Username, us.Role, us.AuthSource, len(nets))
	}

	// A second start must change nothing.
	db.Close()
	db2, err := store.Open(dsn)
	if err != nil {
		t.Fatalf("second start: %v", err)
	}
	db2.Close()
}
