package ldapauth

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/koree/korechat/internal/config"
)

// These tests talk to a real directory. They are skipped unless TEST_LDAP_URL
// is set. Start the throwaway server with testdata/run-ldap.sh (it listens on
// 127.0.0.1 only) and export the lines it prints.

func realDir(t *testing.T, mutate func(*config.LDAP)) *Client {
	t.Helper()
	url := os.Getenv("TEST_LDAP_URL")
	if url == "" {
		t.Skip("TEST_LDAP_URL not set")
	}
	cfg := config.LDAP{
		URL:            url,
		BindDN:         "cn=admin,dc=example,dc=org",
		BindPassword:   "admin-pass",
		UserBase:       "ou=people,dc=example,dc=org",
		UserFilter:     "(uid={username})",
		UsernameAttr:   "uid",
		DisplayAttr:    "cn",
		AllowPlaintext: true, // loopback test server, no TLS on this port
	}
	if mutate != nil {
		mutate(&cfg)
	}
	c, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestRealDirectorySignIn(t *testing.T) {
	c := realDir(t, nil)
	ctx := context.Background()

	id, err := c.Authenticate(ctx, "alice", "alice-pass")
	if err != nil {
		t.Fatalf("alice: %v", err)
	}
	if id.Username != "alice" || id.DisplayName != "Alice Admin" || id.DN != "uid=alice,ou=people,dc=example,dc=org" || id.RoleManaged {
		t.Errorf("identity = %+v", id)
	}
	if id, err := c.Authenticate(ctx, "ALICE", "alice-pass"); err != nil || id.Username != "alice" {
		t.Errorf("name typed in capitals: %+v, %v", id, err)
	}

	refused := map[string][2]string{
		"wrong password":      {"alice", "nope"},
		"empty password":      {"alice", ""},
		"unknown person":      {"nobody", "x"},
		"wildcard name":       {"*", "alice-pass"},
		"filter injection":    {"alice)(uid=*", "alice-pass"},
		"injection with star": {"*)(uid=*", "alice-pass"},
		"or injection":        {"x)(|(uid=*", "alice-pass"},
		"unusable username":   {"bad user", "bad-pass"},
		"password of another": {"alice", "bob-pass"},
	}
	for name, c2 := range refused {
		if _, err := c.Authenticate(ctx, c2[0], c2[1]); !errors.Is(err, ErrInvalidCredentials) {
			t.Errorf("%s: err = %v, want ErrInvalidCredentials", name, err)
		}
	}
}

// With no lookup account the search is anonymous. This test server hides the
// people from anonymous searches, so nobody is found, and that is reported as
// a directory problem (503 to the person, the reason in the log) rather than
// as a wrong password. A name with an empty password is refused either way.
func TestRealDirectoryAnonymousLookup(t *testing.T) {
	c := realDir(t, func(l *config.LDAP) { l.BindDN, l.BindPassword = "", "" })
	if _, err := c.Authenticate(context.Background(), "bob", "bob-pass"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("anonymous lookup on a server that hides people: err = %v, want ErrUnavailable", err)
	}
	if _, err := c.Authenticate(context.Background(), "bob", ""); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("empty password: %v", err)
	}
}

func TestRealDirectoryAmbiguousAndAlternativeNames(t *testing.T) {
	c := realDir(t, func(l *config.LDAP) { l.UserFilter = "(|(uid={username})(mail={username}))" })
	ctx := context.Background()
	if id, err := c.Authenticate(ctx, "bob@example.org", "bob-pass"); err != nil || id.Username != "bob" {
		t.Errorf("sign in by mail: %+v, %v", id, err)
	}
	if _, err := c.Authenticate(ctx, "twin@example.org", "twin-pass"); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("two entries match: err = %v, want a refusal", err)
	}
}

func TestRealDirectoryGroups(t *testing.T) {
	c := realDir(t, func(l *config.LDAP) {
		l.GroupBase = "ou=groups,dc=example,dc=org"
		l.AllowFilter = "(&(cn=chat-users)(member={dn}))"
		l.AdminFilter = "(&(cn=chat-admins)(member={dn}))"
	})
	ctx := context.Background()
	alice, err := c.Authenticate(ctx, "alice", "alice-pass")
	if err != nil || !alice.Admin || !alice.RoleManaged {
		t.Errorf("alice: %+v, %v (want admin)", alice, err)
	}
	bob, err := c.Authenticate(ctx, "bob", "bob-pass")
	if err != nil || bob.Admin || !bob.RoleManaged {
		t.Errorf("bob: %+v, %v (want an ordinary user)", bob, err)
	}
	// Right password, but not in the group that may sign in.
	if _, err := c.Authenticate(ctx, "carol", "carol-pass"); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("carol: err = %v, want a refusal", err)
	}
}

func TestRealDirectoryTestEndpoint(t *testing.T) {
	c := realDir(t, func(l *config.LDAP) {
		l.GroupBase = "ou=groups,dc=example,dc=org"
		l.AllowFilter = "(&(cn=chat-users)(member={dn}))"
		l.AdminFilter = "(&(cn=chat-admins)(member={dn}))"
	})
	ctx := context.Background()
	if r := c.Test(ctx, ""); !r.Connected || !r.Bound || r.Error != "" || r.Found != nil {
		t.Errorf("connection only: %+v", r)
	}
	r := c.Test(ctx, "alice")
	if r.Found == nil || !*r.Found || r.DN == "" || r.Allowed == nil || !*r.Allowed || r.Admin == nil || !*r.Admin {
		t.Errorf("alice: %+v", r)
	}
	r = c.Test(ctx, "carol")
	if r.Found == nil || !*r.Found || r.Allowed == nil || *r.Allowed || *r.Admin {
		t.Errorf("carol (found, not allowed, not admin): %+v", r)
	}
	if r := c.Test(ctx, "nobody"); r.Found == nil || *r.Found {
		t.Errorf("nobody: %+v", r)
	}
	if r := c.Test(ctx, "*)(uid=*"); r.Found == nil || *r.Found {
		t.Errorf("an injection in the test box found someone: %+v", r)
	}
}

func TestRealDirectoryBadLookupAccount(t *testing.T) {
	c := realDir(t, func(l *config.LDAP) { l.BindPassword = "wrong" })
	if _, err := c.Authenticate(context.Background(), "alice", "alice-pass"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("err = %v, want ErrUnavailable (the server is misconfigured, not the person wrong)", err)
	}
	if r := c.Test(context.Background(), ""); !r.Connected || r.Bound || r.Error == "" {
		t.Errorf("Test = %+v, want connected but not bound", r)
	}
}

// Certificates are checked. The test server's certificate is signed by a
// throwaway authority, so it is trusted only when that authority is given.
func TestRealDirectoryTLS(t *testing.T) {
	ca := os.Getenv("TEST_LDAP_CA")
	ldaps := os.Getenv("TEST_LDAPS_URL")
	if ca == "" || ldaps == "" {
		t.Skip("TEST_LDAP_CA / TEST_LDAPS_URL not set")
	}
	ctx := context.Background()
	for name, mutate := range map[string]func(*config.LDAP){
		"ldaps with the authority": func(l *config.LDAP) { l.URL, l.CAFile, l.AllowPlaintext = ldaps, ca, false },
		"starttls with the authority": func(l *config.LDAP) {
			l.URL, l.CAFile, l.StartTLS, l.AllowPlaintext = "ldap://localhost:3389", ca, true, false
		},
	} {
		c := realDir(t, mutate)
		if id, err := c.Authenticate(ctx, "alice", "alice-pass"); err != nil || id.Username != "alice" {
			t.Errorf("%s: %+v, %v", name, id, err)
		}
	}
	for name, mutate := range map[string]func(*config.LDAP){
		"ldaps without the authority": func(l *config.LDAP) { l.URL, l.AllowPlaintext = ldaps, false },
		"starttls without the authority": func(l *config.LDAP) {
			l.URL, l.StartTLS, l.AllowPlaintext = "ldap://localhost:3389", true, false
		},
		"ldaps to a name the certificate does not carry": func(l *config.LDAP) {
			l.URL, l.CAFile, l.AllowPlaintext = "ldaps://127.0.0.2:6636", ca, false
		},
	} {
		c := realDir(t, mutate)
		if _, err := c.Authenticate(ctx, "alice", "alice-pass"); !errors.Is(err, ErrUnavailable) {
			t.Errorf("%s: err = %v, want the connection refused", name, err)
		}
	}
}

// A refusal says why, for the server log. The person is told nothing of it.
func TestRealDirectoryRefusalsSayWhy(t *testing.T) {
	c := realDir(t, nil)
	ctx := context.Background()
	for name, tc := range map[string]struct{ user, pass, want string }{
		"unknown":        {"nobody", "x", "no entry matches the search filter (uid=nobody)"},
		"wrong password": {"alice", "nope", "did not accept that password for uid=alice,"},
	} {
		_, err := c.Authenticate(ctx, tc.user, tc.pass)
		if !errors.Is(err, ErrInvalidCredentials) || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want a refusal containing %q", name, err, tc.want)
		}
		if strings.Contains(err.Error(), tc.pass) && tc.pass != "x" {
			t.Errorf("%s: the password is in the message: %v", name, err)
		}
	}
	amb := realDir(t, func(l *config.LDAP) { l.UserFilter = "(|(uid={username})(mail={username}))" })
	if _, err := amb.Authenticate(ctx, "twin@example.org", "twin-pass"); err == nil || !strings.Contains(err.Error(), "more than one entry") {
		t.Errorf("ambiguous: %v", err)
	}
	grp := realDir(t, func(l *config.LDAP) {
		l.GroupBase = "ou=groups,dc=example,dc=org"
		l.AllowFilter = "(&(cn=chat-admins)(member={dn}))"
	})
	// a person who is not in the group
	for _, u := range [][2]string{{"bob", "bob-pass"}, {"carol", "carol-pass"}} {
		if _, err := grp.Authenticate(ctx, u[0], u[1]); err != nil && strings.Contains(err.Error(), "does not match the allow filter") {
			return
		}
	}
	t.Error("no one outside the group got the allow-filter reason")
}

// What the admin panel offers to pick from, read from a real directory, and
// the filter it makes for a picked group working there.
func TestRealDirectoryBrowseAndPickedGroupFilter(t *testing.T) {
	picked := "(&(cn=chat-users)(|(member={dn})(uniqueMember={dn})(memberUid={username})))" // what the panel makes for chat-users
	c := realDir(t, func(l *config.LDAP) {
		l.GroupBase = "ou=groups,dc=example,dc=org"
		l.AllowFilter = picked
	})
	b, err := c.Browse(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]int{}
	for _, g := range b.Groups {
		names[g.Name] = g.Members
	}
	if names["chat-users"] != 2 || names["chat-admins"] != 1 || len(b.Groups) != 2 {
		t.Errorf("groups: %+v", b.Groups)
	}
	has := map[string]bool{}
	for _, f := range b.Fields {
		has[f] = true
	}
	if !has["uid"] || !has["cn"] || !has["mail"] || has["userPassword"] || has["objectClass"] {
		t.Errorf("fields: %v", b.Fields)
	}
	if b.SampleSize == 0 {
		t.Error("no people were sampled")
	}
	for name, want := range map[string]bool{"alice": true, "bob": true, "carol": false} {
		r := c.Test(context.Background(), name)
		if r.Error != "" || r.Allowed == nil || *r.Allowed != want {
			t.Errorf("%s with the picked group filter: %+v", name, r)
		}
	}
}

// With no group base set, groups are found beside the people, not only under them.
func TestRealDirectoryBrowseFindsGroupsOutsideThePeopleBranch(t *testing.T) {
	c := realDir(t, nil) // user base ou=people,dc=example,dc=org; groups are under ou=groups
	b, err := c.Browse(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if b.GroupBase != "dc=example,dc=org" || len(b.Groups) != 2 {
		t.Errorf("group base %q, groups %+v", b.GroupBase, b.Groups)
	}
}
