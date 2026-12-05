package store_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"testing"
	"time"

	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/testdb"
)

func pemPair(t *testing.T) (string, string) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "t"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	kb, _ := x509.MarshalECPrivateKey(key)
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}))
}

func newNet(name string) *networks.Network {
	return &networks.Network{Name: name, Host: "irc.example.net", Port: 6697, TLS: true, Nick: "alice"}
}

func TestMigrationsRunTwice(t *testing.T) {
	dsn := testdb.NewDSN(t)
	db, err := store.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u := testdb.User(t, db, "alice")
	db.Close()

	db2, err := store.Open(dsn) // every migration must be safe to repeat
	if err != nil {
		t.Fatalf("second open: %v", err)
	}
	defer db2.Close()
	if got, err := db2.GetUserByID(u.ID); err != nil || got.Username != "alice" {
		t.Errorf("user lost across re-migration: %v %v", got, err)
	}
}

// Rows written before the msgid and target columns existed must survive the
// upgrade, and direct messages must be attributed to their sender.
func TestUpgradeKeepsExistingLogRows(t *testing.T) {
	dsn := testdb.NewDSN(t)
	db, err := store.Open(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u := testdb.User(t, db, "alice")
	raw := db.RawDB()

	// Put the database back into its pre-upgrade shape.
	for _, q := range []string{
		`DROP INDEX IF EXISTS message_logs_msgid`,
		`DROP INDEX IF EXISTS message_logs_target`,
		`ALTER TABLE message_logs DROP COLUMN msgid`,
		`ALTER TABLE message_logs DROP COLUMN target`,
		`DELETE FROM schema_migrations WHERE version IN (16, 17)`,
	} {
		if _, err := raw.Exec(q); err != nil {
			t.Logf("prep %q: %v", q, err) // schema_migrations may not list 16
		}
	}
	ins := func(channel, nick, typ, text string, ts time.Time) {
		if _, err := raw.Exec(`INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, timestamp)
			VALUES ($1,'net1','Net',$2,$3,$4,$5,$6)`, u.ID, channel, nick, typ, text, ts); err != nil {
			t.Fatal(err)
		}
	}
	base := time.Date(2026, 5, 22, 12, 0, 0, 0, time.UTC)
	ins("#ameth", "baka", "PRIVMSG", "hello channel", base)
	ins("", "bob", "PRIVMSG", "hello dm", base.Add(time.Minute))
	ins("", "irc.example.net", "NOTICE", "server notice", base.Add(2*time.Minute))
	db.Close()

	db2, err := store.Open(dsn)
	if err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	defer db2.Close()

	rows, err := db2.RawDB().Query(`SELECT text, msgid, target FROM message_logs ORDER BY timestamp`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := []struct{ text, target string }{
		{"hello channel", ""},
		{"hello dm", "bob"},
		{"server notice", ""},
	}
	i := 0
	for rows.Next() {
		var text, msgid, target string
		if err := rows.Scan(&text, &msgid, &target); err != nil {
			t.Fatal(err)
		}
		if i >= len(want) || text != want[i].text || target != want[i].target || msgid != "" {
			t.Errorf("row %d = %q msgid=%q target=%q, want %+v", i, text, msgid, target, want[i])
		}
		i++
	}
	if i != len(want) {
		t.Errorf("%d rows after upgrade, want %d: rows were lost", i, len(want))
	}
}

// Every way of reading a network must say who owns it. The bouncer logs and
// replays only for owned networks (KC-90).
func TestNetworksAlwaysCarryTheirOwner(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")

	created, err := db.CreateNetwork(u.ID, newNet("One"))
	if err != nil {
		t.Fatal(err)
	}
	if created.UserID != u.ID {
		t.Errorf("CreateNetwork owner = %q", created.UserID)
	}
	got, err := db.GetNetwork(u.ID, created.ID)
	if err != nil || got.UserID != u.ID {
		t.Errorf("GetNetwork owner = %q, err %v", got.UserID, err)
	}
	list, err := db.ListNetworks(u.ID)
	if err != nil || len(list) != 1 || list[0].UserID != u.ID {
		t.Errorf("ListNetworks = %+v, err %v", list, err)
	}
	all, err := db.ListAllNetworks()
	if err != nil || len(all) != 1 || all[0].UserID != u.ID {
		t.Errorf("ListAllNetworks = %+v, err %v", all, err)
	}
	upd, err := db.UpdateNetwork(u.ID, created.ID, &networks.Network{Nick: "alice2", TLS: true})
	if err != nil || upd.UserID != u.ID {
		t.Errorf("UpdateNetwork owner = %q, err %v", upd.UserID, err)
	}
}

func TestNetworksAreIsolatedByUser(t *testing.T) {
	db := testdb.New(t)
	a, b := testdb.User(t, db, "alice"), testdb.User(t, db, "bob")
	n, _ := db.CreateNetwork(a.ID, newNet("Mine"))
	if _, err := db.GetNetwork(b.ID, n.ID); err == nil {
		t.Error("another user can read the network")
	}
	if _, err := db.UpdateNetwork(b.ID, n.ID, &networks.Network{Nick: "x"}); err == nil {
		t.Error("another user can edit the network")
	}
	if err := db.DeleteNetwork(b.ID, n.ID); err == nil {
		t.Error("another user can delete the network")
	}
}

func TestAuthFieldsRoundTripAndKeySurvivesUpdates(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	cert, key := pemPair(t)

	n := newNet("Secure")
	n.SASLMechanism, n.SASLUsername, n.SASLPassword = "SCRAM-SHA-256", "acct", "pw"
	n.RequireSASL, n.TLSInsecure = true, true
	n.ClientCert, n.ClientKey = cert, key
	created, err := db.CreateNetwork(u.ID, n)
	if err != nil {
		t.Fatal(err)
	}

	got, _ := db.GetNetwork(u.ID, created.ID)
	if got.SASLMechanism != "SCRAM-SHA-256" || got.SASLUsername != "acct" || got.SASLPassword != "pw" ||
		!got.RequireSASL || !got.TLSInsecure || got.ClientCert != cert || got.ClientKey != key || !got.HasClientCert {
		t.Errorf("fields did not round trip: %+v", got)
	}

	// An update from the browser carries no key (it is never sent back).
	upd, err := db.UpdateNetwork(u.ID, created.ID, &networks.Network{
		Nick: "alice", TLS: true, SASLMechanism: "SCRAM-SHA-256", RequireSASL: true, TLSInsecure: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if upd.ClientKey != key || upd.ClientCert != cert || !upd.HasClientCert {
		t.Error("an update without a certificate must keep the stored pair")
	}

	cleared, err := db.UpdateNetwork(u.ID, created.ID, &networks.Network{Nick: "alice", TLS: true, ClearClientCert: true})
	if err != nil {
		t.Fatal(err)
	}
	if cleared.ClientCert != "" || cleared.ClientKey != "" || cleared.HasClientCert {
		t.Error("clear_client_cert did not remove the pair")
	}
	again, _ := db.GetNetwork(u.ID, created.ID)
	if again.ClientKey != "" {
		t.Error("cleared key still stored")
	}
}

func TestUpdateRejectsInvalidAuthSettings(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	created, _ := db.CreateNetwork(u.ID, newNet("X"))

	for name, patch := range map[string]*networks.Network{
		"unknown mechanism": {Nick: "a", TLS: true, SASLMechanism: "GSSAPI"},
		"external no tls":   {Nick: "a", TLS: false, SASLMechanism: "EXTERNAL"},
		"cert without key":  {Nick: "a", TLS: true, ClientCert: "x"},
		"garbage pair":      {Nick: "a", TLS: true, ClientCert: "x", ClientKey: "y"},
	} {
		_, err := db.UpdateNetwork(u.ID, created.ID, patch)
		var invalid *networks.InvalidError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: err = %v, want InvalidError", name, err)
		}
	}
	got, _ := db.GetNetwork(u.ID, created.ID)
	if got.SASLMechanism != "" {
		t.Error("a rejected update was partly applied")
	}
}

func TestJoinedChannelsPersist(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	n, _ := db.CreateNetwork(u.ID, newNet("X"))
	if err := db.SetJoinedChannels(n.ID, []string{"#a", "#b"}); err != nil {
		t.Fatal(err)
	}
	got, _ := db.GetNetwork(u.ID, n.ID)
	if len(got.JoinedChans) != 2 || got.JoinedChans[0] != "#a" {
		t.Errorf("joined channels = %v", got.JoinedChans)
	}
}

func TestDeletingUserRemovesTheirLogs(t *testing.T) {
	db := testdb.New(t)
	u := testdb.User(t, db, "alice")
	if _, err := db.RawDB().Exec(`INSERT INTO message_logs (user_id, network_id, channel, nick, type, text) VALUES ($1,'n','#c','b','PRIVMSG','hi')`, u.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteUser(u.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	db.RawDB().QueryRow(`SELECT count(*) FROM message_logs`).Scan(&n)
	if n != 0 {
		t.Errorf("%d log rows left for a deleted user", n)
	}
}
