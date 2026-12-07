package ldapauth

import (
	"reflect"
	"testing"

	"github.com/go-ldap/ldap/v3"

	"github.com/koree/korechat/internal/config"
)

func TestGroupOfCountsEveryKindOfMember(t *testing.T) {
	g, ok := groupOf(ldap.NewEntry("cn=irc,ou=Group,dc=x", map[string][]string{
		"cn": {"irc"}, "member": {"a", "b"}, "uniqueMember": {"c"}, "memberUid": {"d", "e"},
	}))
	if !ok || g.Name != "irc" || g.Members != 5 || g.DN != "cn=irc,ou=Group,dc=x" {
		t.Fatalf("group: %+v %v", g, ok)
	}
	if _, ok := groupOf(ldap.NewEntry("cn=,dc=x", map[string][]string{"cn": {" "}})); ok {
		t.Error("a group with no name cannot be matched on and should be left out")
	}
	if g, ok := groupOf(ldap.NewEntry("cn=empty,dc=x", map[string][]string{"cn": {"empty"}})); !ok || g.Members != 0 {
		t.Errorf("an empty group is still listed: %+v %v", g, ok)
	}
}

func TestFieldNamesAreSortedAndLeaveOutSecrets(t *testing.T) {
	got := fieldNames([]*ldap.Entry{
		ldap.NewEntry("uid=a,dc=x", map[string][]string{"uid": {"a"}, "cn": {"A"}, "userPassword": {"x"}, "objectClass": {"person"}, "memberOf": {"g"}}),
		ldap.NewEntry("uid=b,dc=x", map[string][]string{"uid": {"b"}, "mail": {"b@x"}, "sambaNTPassword": {"y"}, "displayName": {"B"}}),
	})
	want := []string{"cn", "displayName", "mail", "uid"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("fields %v, want %v", got, want)
	}
	if got := fieldNames(nil); len(got) != 0 {
		t.Errorf("no people, no fields: %v", got)
	}
}

func TestSampleFilterLooksForAnyone(t *testing.T) {
	if got := sampleFilter("(&(objectClass=person)(uid={username}))"); got != "(&(objectClass=person)(uid=*))" {
		t.Errorf("got %s", got)
	}
}

func TestGroupsAreLookedForBesidePeopleWhenNoGroupBaseIsSet(t *testing.T) {
	for base, want := range map[string]string{
		"ou=People,dc=ameth,dc=org":    "dc=ameth,dc=org",
		"ou=people, DC=example,dc=org": "DC=example,dc=org",
		"cn=Users,dc=corp,dc=example":  "dc=corp,dc=example",
		"dc=example,dc=org":            "dc=example,dc=org",
		"o=Acme,c=US":                  "o=Acme,c=US",
	} {
		if got := suffixOf(base); got != want {
			t.Errorf("suffixOf(%q) = %q, want %q", base, got, want)
		}
	}
	c := &Client{cfg: config.LDAP{UserBase: "ou=People,dc=ameth,dc=org"}}
	if got := c.browseBase(); got != "dc=ameth,dc=org" {
		t.Errorf("no group base: %q", got)
	}
	c.cfg.GroupBase = "ou=Group,dc=ameth,dc=org"
	if got := c.browseBase(); got != "ou=Group,dc=ameth,dc=org" {
		t.Errorf("a set group base is used as it is: %q", got)
	}
}
