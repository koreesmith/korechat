package store_test

import (
	"errors"
	"testing"

	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

func pk(user string, cred byte) *store.Passkey {
	return &store.Passkey{UserID: user, CredentialID: []byte{cred, 1, 2, 3}, PublicKey: []byte{9, 9, cred}, AAGUID: []byte{0, 1},
		Transports: []string{"internal", "hybrid"}, BackupEligible: true, Name: "Laptop"}
}

func TestPasskeysAreKeptPerPerson(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")

	a1, err := db.AddPasskey(pk(alice.ID, 1))
	if err != nil {
		t.Fatal(err)
	}
	if a1.ID == "" || a1.Name != "Laptop" || !a1.BackupEligible || len(a1.Transports) != 2 || a1.LastUsedAt != nil {
		t.Fatalf("stored passkey: %+v", a1)
	}
	if _, err := db.AddPasskey(pk(bob.ID, 2)); err != nil {
		t.Fatal(err)
	}
	if list, _ := db.UserPasskeys(alice.ID); len(list) != 1 || list[0].ID != a1.ID {
		t.Errorf("alice sees %d passkeys, want just hers", len(list))
	}

	// One credential can never belong to two people, or twice to one.
	if _, err := db.AddPasskey(pk(bob.ID, 1)); !errors.Is(err, store.ErrPasskeyExists) {
		t.Errorf("a credential already registered to alice was accepted for bob: %v", err)
	}
	if _, err := db.AddPasskey(pk(alice.ID, 1)); !errors.Is(err, store.ErrPasskeyExists) {
		t.Errorf("the same credential twice: %v", err)
	}

	got, err := db.PasskeyByCredential([]byte{1, 1, 2, 3})
	if err != nil || got.UserID != alice.ID || string(got.PublicKey) != string([]byte{9, 9, 1}) {
		t.Errorf("lookup by credential: %+v %v", got, err)
	}
	if _, err := db.PasskeyByCredential([]byte("nope")); !errors.Is(err, store.ErrNoPasskey) {
		t.Errorf("unknown credential: %v", err)
	}

	// Using it records the counter, backup state and time.
	if err := db.RecordPasskeyUse(a1.ID, 7, true); err != nil {
		t.Fatal(err)
	}
	got, _ = db.PasskeyByCredential(a1.CredentialID)
	if got.SignCount != 7 || !got.BackupState || got.LastUsedAt == nil {
		t.Errorf("after use: %+v", got)
	}
	// A counter above 2^31 survives the round trip.
	if err := db.RecordPasskeyUse(a1.ID, 4000000000, false); err != nil {
		t.Fatal(err)
	}
	if got, _ = db.PasskeyByCredential(a1.CredentialID); got.SignCount != 4000000000 {
		t.Errorf("large counter came back as %d", got.SignCount)
	}
}

func TestPasskeysCanOnlyBeChangedByTheirOwner(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	bob := testdb.User(t, db, "bob")
	a1, _ := db.AddPasskey(pk(alice.ID, 1))

	if err := db.RenamePasskey(bob.ID, a1.ID, "mine now"); !errors.Is(err, store.ErrNoPasskey) {
		t.Errorf("bob renamed alice's passkey: %v", err)
	}
	if err := db.DeletePasskey(bob.ID, a1.ID); !errors.Is(err, store.ErrNoPasskey) {
		t.Errorf("bob deleted alice's passkey: %v", err)
	}
	if err := db.RenamePasskey(alice.ID, a1.ID, "Phone"); err != nil {
		t.Fatal(err)
	}
	if list, _ := db.UserPasskeys(alice.ID); len(list) != 1 || list[0].Name != "Phone" {
		t.Errorf("after rename: %+v", list)
	}
	if err := db.DeletePasskey(alice.ID, a1.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.DeletePasskey(alice.ID, a1.ID); !errors.Is(err, store.ErrNoPasskey) {
		t.Errorf("deleting twice: %v", err)
	}
}

func TestPasskeyLimitAndAccountDeletion(t *testing.T) {
	db := testdb.New(t)
	alice := testdb.User(t, db, "alice")
	for i := 0; i < store.MaxPasskeysPerUser; i++ {
		if _, err := db.AddPasskey(pk(alice.ID, byte(i))); err != nil {
			t.Fatalf("passkey %d: %v", i, err)
		}
	}
	if _, err := db.AddPasskey(pk(alice.ID, 200)); !errors.Is(err, store.ErrTooManyPasskeys) {
		t.Errorf("over the limit: %v", err)
	}
	if err := db.DeleteUser(alice.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.PasskeyByCredential([]byte{0, 1, 2, 3}); !errors.Is(err, store.ErrNoPasskey) {
		t.Errorf("passkeys outlived the account: %v", err)
	}
}
