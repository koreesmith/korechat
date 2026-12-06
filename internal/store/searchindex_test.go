package store_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

func searchIDs(t *testing.T, db *store.DB, user, pattern string) []int64 {
	t.Helper()
	rows, err := db.RawDB().Query(`SELECT id FROM message_logs WHERE user_id=$1 AND text ILIKE $2 ORDER BY id`, user, pattern)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		rows.Scan(&id)
		ids = append(ids, id)
	}
	return ids
}

// The index must not change what a search finds, only how fast.
func TestSearchIndexDoesNotChangeResults(t *testing.T) {
	db := testdb.New(t)
	texts := []string{
		"Deploying to Production now", "deploy failed", "DEPLOY OK", "no match here", "100% sure", "a_b c", "café au lait", "CAFÉ", "naïve",
		"the quick brown fox", "ab", "x", "Kubernetes rollout", "kubernetes", "emoji 👍 reaction", "tab\there", "", "über", "ÜBER",
	}
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, u := range []string{"u1", "u2"} {
		db.RawDB().Exec(`INSERT INTO users (id, username, password_hash, display_name) VALUES ($1,$1,'x',$1)`, u)
		db.RawDB().Exec(`INSERT INTO networks (id, user_id, name, host, port, nick) VALUES ($1,$2,'N','h',6667,$2)`, "n"+u, u)
		for i, tx := range texts {
			if _, err := db.RawDB().Exec(`INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, timestamp, msgid) VALUES ($1,$2,'N','#c','nick','PRIVMSG',$3,$4,$5)`,
				u, "n"+u, tx, base.Add(time.Duration(i)*time.Minute), fmt.Sprintf("%s-%d", u, i)); err != nil {
				t.Fatal(err)
			}
		}
	}
	patterns := []string{"%deploy%", "%DEPLOY%", "%Deploy%", "%kubernetes%", "%café%", "%CAFÉ%", "%über%", "%100%%", "%a_b%", "%ab%", "%x%", "%%", "%zzz%", "%👍%", "%the quick%", "%production now%", "%\t%"}
	before := map[string][]int64{}
	for _, p := range patterns {
		before[p] = searchIDs(t, db, "u1", p)
	}
	if len(before["%deploy%"]) != 3 {
		t.Fatalf("test data: %v", before["%deploy%"])
	}

	if db.HasSearchIndex() {
		t.Fatal("the index exists before it was built")
	}
	if err := db.EnsureSearchIndex(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !db.HasSearchIndex() {
		t.Fatal("the index is not there after building it")
	}
	// Ask Postgres to prefer the index even on this tiny table. Settings are
	// per connection, so keep the pool to the one connection that has it.
	db.RawDB().SetMaxOpenConns(1)
	if _, err := db.RawDB().Exec(`SET enable_seqscan = off`); err != nil {
		t.Fatal(err)
	}
	var plan string
	rows, err := db.RawDB().Query(`EXPLAIN SELECT id FROM message_logs WHERE text ILIKE '%deploy%'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var l string
		rows.Scan(&l)
		plan += l + "\n"
	}
	rows.Close()
	if !strings.Contains(plan, store.SearchIndexName) {
		t.Fatalf("the query does not use the index:\n%s", plan)
	}
	for _, p := range patterns {
		got := searchIDs(t, db, "u1", p)
		if fmt.Sprint(got) != fmt.Sprint(before[p]) {
			t.Errorf("%q: %v with the index, %v without", p, got, before[p])
		}
	}
	// Another person's rows never leak into the results.
	if other := searchIDs(t, db, "u2", "%deploy%"); len(other) != 3 || other[0] == before["%deploy%"][0] {
		t.Errorf("u2: %v", other)
	}
}

func TestSearchIndexIsBuiltOnceAndRepairsAnUnfinishedBuild(t *testing.T) {
	db := testdb.New(t)
	ctx := context.Background()
	if err := db.EnsureSearchIndex(ctx); err != nil {
		t.Fatal(err)
	}
	var oid1 int64
	db.RawDB().QueryRow(`SELECT oid::bigint FROM pg_class WHERE relname=$1`, store.SearchIndexName).Scan(&oid1)
	if err := db.EnsureSearchIndex(ctx); err != nil {
		t.Fatal(err)
	}
	var oid2 int64
	db.RawDB().QueryRow(`SELECT oid::bigint FROM pg_class WHERE relname=$1`, store.SearchIndexName).Scan(&oid2)
	if oid1 == 0 || oid1 != oid2 {
		t.Errorf("a second call rebuilt the index (%d, %d)", oid1, oid2)
	}

	// A build that was cut off leaves an invalid index: it must be replaced.
	if _, err := db.RawDB().Exec(`UPDATE pg_index SET indisvalid = false WHERE indexrelid = $1::oid`, oid1); err != nil {
		t.Skipf("cannot mark an index invalid here: %v", err)
	}
	if db.HasSearchIndex() {
		t.Fatal("an invalid index counts as usable")
	}
	if err := db.EnsureSearchIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if !db.HasSearchIndex() {
		t.Error("the unfinished index was not repaired")
	}
}

func TestSearchIndexReportsALostConnectionWithoutHanging(t *testing.T) {
	db := testdb.New(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan error, 1)
	go func() { done <- db.EnsureSearchIndex(ctx) }()
	select {
	case err := <-done:
		if err == nil {
			t.Error("a cancelled build reported success")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("a cancelled build did not stop")
	}
}
