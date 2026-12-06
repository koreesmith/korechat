package backup_test

import (
	"bytes"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/koree/korechat/internal/backup"
	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

// TestLargeHistory times a backup and restore of a big history. It only runs
// when BACKUP_BIG_ROWS is set, for example BACKUP_BIG_ROWS=200000.
func TestLargeHistory(t *testing.T) {
	n, _ := strconv.Atoi(os.Getenv("BACKUP_BIG_ROWS"))
	if n == 0 {
		t.Skip("set BACKUP_BIG_ROWS to run")
	}
	db := testdb.New(t)
	p := seed(t, db, "big", users.RoleUser, 0)
	if _, err := db.RawDB().Exec(`INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid)
		SELECT $1, $2, 'Libera', '#a', 'nick' || (i % 50), 'PRIVMSG', 'message number ' || i || ' with some words in it to look real', NOW() - (i || ' seconds')::interval, 'id-' || i
		FROM generate_series(1, $3) i`, p.u.ID, p.net, n); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	t0 := time.Now()
	if err := backup.ExportUser(ctx, db.RawDB(), p.u.ID, &buf, backup.ExportOptions{History: true}); err != nil {
		t.Fatal(err)
	}
	t.Logf("export of %d messages: %v, %d KB", n, time.Since(t0).Round(time.Millisecond), buf.Len()/1024)
	z, _ := db.CreateUser(&users.User{Username: "zed", PasswordHash: "x"})
	t0 = time.Now()
	rep, err := restoreUser(db, buf.Bytes(), z.ID, backup.RestoreOptions{History: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("restore: %v, %d added", time.Since(t0).Round(time.Millisecond), rep.MessagesAdded)
}
