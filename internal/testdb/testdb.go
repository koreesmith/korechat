// Package testdb gives tests a fresh, fully migrated Postgres database.
//
// Tests that use it are skipped unless TEST_DATABASE_URL points at a Postgres
// server whose user may create databases, for example
//
//	TEST_DATABASE_URL=postgres://korechat:test@127.0.0.1:54329/postgres?sslmode=disable
//
// `make test-db` starts one in Docker and sets it for you. Each call creates
// its own database and drops it when the test ends, so tests are independent
// and can run in parallel.
package testdb

import (
	"database/sql"
	"fmt"
	"math/rand"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/users"
)

// Env is the environment variable that enables database tests.
const Env = "TEST_DATABASE_URL"

// Admin returns a connection to the server's maintenance database, or skips
// the test when no server is configured.
func admin(t testing.TB) (*sql.DB, *url.URL) {
	t.Helper()
	dsn := os.Getenv(Env)
	if dsn == "" {
		t.Skipf("%s not set; skipping database test", Env)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatalf("bad %s: %v", Env, err)
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Ping(); err != nil {
		db.Close()
		t.Fatalf("cannot reach %s: %v", Env, err)
	}
	return db, u
}

// NewDSN creates an empty database and returns its connection string. Nothing
// is migrated, so tests can build an older schema first.
func NewDSN(t testing.TB) string {
	t.Helper()
	adm, base := admin(t)
	name := fmt.Sprintf("kc_test_%d_%d", time.Now().UnixNano(), rand.Intn(1_000_000))
	if _, err := adm.Exec("CREATE DATABASE " + name); err != nil {
		adm.Close()
		t.Fatalf("create database: %v", err)
	}
	u := *base
	u.Path = "/" + name
	t.Cleanup(func() {
		defer adm.Close()
		// Terminate stragglers so the drop cannot block.
		adm.Exec(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, name)
		if _, err := adm.Exec("DROP DATABASE IF EXISTS " + name); err != nil {
			t.Logf("drop database %s: %v", name, err)
		}
	})
	return u.String()
}

// New returns a migrated store on a fresh database.
func New(t testing.TB) *store.DB {
	t.Helper()
	db, err := store.Open(NewDSN(t))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

// User creates a user in db and returns it.
func User(t testing.TB, db *store.DB, name string) *users.User {
	t.Helper()
	u := &users.User{Username: strings.ToLower(name), PasswordHash: "x", SidebarCollapsed: "{}", SidebarNetworkOrder: "[]", SidebarStarred: "{}", SidebarMuted: "{}"}
	created, err := db.CreateUser(u)
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	return created
}
