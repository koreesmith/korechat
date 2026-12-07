package ldapauth

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/go-ldap/ldap/v3"
)

// Group is one group found in the directory, for an administrator to pick.
type Group struct {
	DN      string `json:"dn"`
	Name    string `json:"name"`
	Members int    `json:"members"`
}

// Browse is what an administrator may choose from when setting the directory
// up: the groups, and the field names a person's entry carries.
type Browse struct {
	Groups     []Group  `json:"groups"`
	Fields     []string `json:"fields"`
	Truncated  bool     `json:"truncated,omitempty"` // there were more groups than are listed
	SampleSize int      `json:"sample_size"`         // how many people the field names were read from
}

const (
	maxGroups  = 200
	sampleSize = 25
)

// groupClasses are the kinds of group the common directories use.
const groupFilter = "(|(objectClass=groupOfNames)(objectClass=groupOfUniqueNames)(objectClass=posixGroup)(objectClass=group))"

// groupOf reads a group entry. It needs a name, which is what a filter matches on.
func groupOf(e *ldap.Entry) (Group, bool) {
	name := strings.TrimSpace(e.GetAttributeValue("cn"))
	if name == "" {
		return Group{}, false
	}
	n := len(e.GetAttributeValues("member")) + len(e.GetAttributeValues("uniqueMember")) + len(e.GetAttributeValues("memberUid"))
	return Group{DN: e.DN, Name: name, Members: n}, true
}

// fieldNames is every attribute name seen on the sample, sorted, without the
// ones that are never a name to sign in with or show (passwords, and the
// directory's own bookkeeping).
func fieldNames(entries []*ldap.Entry) []string {
	seen := map[string]bool{}
	for _, e := range entries {
		for _, a := range e.Attributes {
			n := a.Name
			l := strings.ToLower(n)
			if strings.Contains(l, "password") || strings.Contains(l, "secret") || l == "objectclass" || l == "memberof" || len(a.Values) == 0 {
				continue
			}
			seen[n] = true
		}
	}
	out := make([]string, 0, len(seen))
	for n := range seen {
		out = append(out, n)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i]) < strings.ToLower(out[j]) })
	return out
}

// sampleFilter is the search filter with the typed name replaced by "any".
func sampleFilter(template string) string {
	return strings.NewReplacer("{username}", "*", "{dn}", "*").Replace(template)
}

// Browse lists the groups and the field names so the settings can be picked
// from lists instead of typed. It only reads.
func (c *Client) Browse(ctx context.Context) (*Browse, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, fmt.Errorf("could not connect: %s", explainTLS(err))
	}
	defer conn.Close()
	if err := c.serviceBind(conn); err != nil {
		return nil, fmt.Errorf("the lookup account could not sign in: %v", err)
	}
	out := &Browse{Groups: []Group{}, Fields: []string{}}

	res, err := conn.Search(ldap.NewSearchRequest(c.groupBase(), ldap.ScopeWholeSubtree, ldap.NeverDerefAliases,
		maxGroups, 10, false, groupFilter, []string{"cn", "member", "uniqueMember", "memberUid"}, nil))
	if err != nil {
		var le *ldap.Error
		if !errors.As(err, &le) || le.ResultCode != ldap.LDAPResultSizeLimitExceeded {
			return nil, fmt.Errorf("could not list the groups under %s: %v", c.groupBase(), err)
		}
		out.Truncated = true
	}
	if res != nil {
		for _, e := range res.Entries {
			if g, ok := groupOf(e); ok {
				out.Groups = append(out.Groups, g)
			}
		}
	}
	sort.Slice(out.Groups, func(i, j int) bool { return strings.ToLower(out.Groups[i].Name) < strings.ToLower(out.Groups[j].Name) })

	people, err := conn.Search(ldap.NewSearchRequest(c.cfg.UserBase, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases,
		sampleSize, 10, false, sampleFilter(c.cfg.UserFilter), []string{"*"}, nil))
	if err != nil {
		var le *ldap.Error
		if !errors.As(err, &le) || le.ResultCode != ldap.LDAPResultSizeLimitExceeded {
			return nil, fmt.Errorf("could not read people under %s: %v", c.cfg.UserBase, err)
		}
	}
	if people != nil {
		out.Fields = fieldNames(people.Entries)
		out.SampleSize = len(people.Entries)
	}
	return out, nil
}
