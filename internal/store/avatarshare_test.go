package store_test

import (
	"testing"

	"github.com/koree/korechat/internal/testdb"
)

func TestAvatarSharingIsOnUntilSwitchedOff(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	if on, err := db.AvatarShared(u.ID); err != nil || !on {
		t.Fatalf("new person: on=%v err=%v, want on", on, err)
	}
	if err := db.SetAvatarShared(u.ID, false); err != nil {
		t.Fatal(err)
	}
	if on, _ := db.AvatarShared(u.ID); on {
		t.Error("still on after switching off")
	}
	if err := db.SetAvatarShared(u.ID, true); err != nil {
		t.Fatal(err)
	}
	if on, _ := db.AvatarShared(u.ID); !on {
		t.Error("not on after switching back on")
	}
	if on, err := db.AvatarShared("no-such-user"); err != nil || on {
		t.Errorf("unknown person: on=%v err=%v, want off and no error", on, err)
	}
}
