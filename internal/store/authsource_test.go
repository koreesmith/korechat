package store_test

import (
	"testing"

	"github.com/koree/korechat/internal/testdb"
	"github.com/koree/korechat/internal/users"
)

func TestAccountsRememberWhereTheySignIn(t *testing.T) {
	db := testdb.New(t)
	local, err := db.CreateUser(&users.User{Username: "local1", PasswordHash: "x"})
	if err != nil || local.AuthSource != users.SourceLocal {
		t.Fatalf("a new account defaults to local: %+v, %v", local, err)
	}
	dir, err := db.CreateUser(&users.User{Username: "dir1", AuthSource: users.SourceLDAP})
	if err != nil {
		t.Fatal(err)
	}
	for _, get := range []func() (*users.User, error){
		func() (*users.User, error) { return db.GetUserByID(dir.ID) },
		func() (*users.User, error) { return db.GetUserByUsername("DIR1") },
	} {
		got, err := get()
		if err != nil || !got.FromDirectory() || got.PasswordHash != "" {
			t.Errorf("directory account read back as %+v, %v", got, err)
		}
	}
	all, err := db.ListUsers()
	if err != nil {
		t.Fatal(err)
	}
	sources := map[string]string{}
	for _, u := range all {
		sources[u.Username] = u.AuthSource
	}
	if sources["local1"] != "local" || sources["dir1"] != "ldap" {
		t.Errorf("list = %v", sources)
	}
	// An update keeps the source.
	if u, err := db.UpdateUser(dir.ID, &users.User{DisplayName: "Dir One"}); err != nil || !u.FromDirectory() {
		t.Errorf("after update: %+v, %v", u, err)
	}
}

// The lookup by IRC nick feeds avatars. It used to select one column fewer
// than the reader expected, so it failed whenever it found someone.
func TestUserCanBeFoundByTheirIRCNick(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "someone")
	n := newNet("Fake")
	n.Nick = "SomeNick"
	if _, err := db.CreateNetwork(u.ID, n); err != nil {
		t.Fatal(err)
	}
	got, err := db.GetUserByIRCNick("somenick")
	if err != nil || got.ID != u.ID || got.AuthSource != users.SourceLocal {
		t.Errorf("found %+v, %v", got, err)
	}
	if _, err := db.GetUserByIRCNick("nobody"); err == nil {
		t.Error("an unknown nick was found")
	}
}
