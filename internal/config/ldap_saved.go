package config

import (
	"strings"
	"time"

	"github.com/koree/korechat/internal/certs"
)

// LDAPSaved is the part of the directory settings an administrator can change
// from the admin panel and that is kept in the database. The lookup password
// is not here: it is sealed and stored on its own.
//
// An empty text value means "use the default". Settings that carry a safety
// decision stay in the environment only: LDAP_ALLOW_PLAINTEXT and
// LDAP_CA_FILE.
type LDAPSaved struct {
	URL           string `json:"url"`
	BindDN        string `json:"bind_dn"`
	UserBase      string `json:"user_base"`
	UserFilter    string `json:"user_filter"`
	UsernameAttr  string `json:"username_attr"`
	DisplayAttr   string `json:"display_attr"`
	AllowFilter   string `json:"allow_filter"`
	AdminFilter   string `json:"admin_filter"`
	GroupBase     string `json:"group_base"`
	StartTLS      *bool  `json:"starttls,omitempty"`
	RecheckSecond *int   `json:"recheck_seconds,omitempty"` // 0 turns re-checks off
	CACert        string `json:"ca_cert,omitempty"`         // certificates to trust besides the public ones (PEM, public only)
}

// Clean trims the text fields.
func (s LDAPSaved) Clean() LDAPSaved {
	t := strings.TrimSpace
	s.URL, s.BindDN, s.UserBase = t(s.URL), t(s.BindDN), t(s.UserBase)
	s.UserFilter, s.UsernameAttr, s.DisplayAttr = t(s.UserFilter), t(s.UsernameAttr), t(s.DisplayAttr)
	s.AllowFilter, s.AdminFilter, s.GroupBase = t(s.AllowFilter), t(s.AdminFilter), t(s.GroupBase)
	s.CACert = certs.Normalize(s.CACert)
	return s
}

// MergeLDAP gives the settings in force: for each setting the environment
// wins when it is set, then what was saved, then the default the environment
// loader already put in env. password is the saved lookup password, opened.
func MergeLDAP(env LDAP, saved LDAPSaved, password string) LDAP {
	out := env
	saved = saved.Clean()
	pick := func(field string, dst *string, v string) {
		if !env.Locked[field] && v != "" {
			*dst = v
		}
	}
	pick("url", &out.URL, saved.URL)
	pick("bind_dn", &out.BindDN, saved.BindDN)
	pick("user_base", &out.UserBase, saved.UserBase)
	pick("user_filter", &out.UserFilter, saved.UserFilter)
	pick("username_attr", &out.UsernameAttr, saved.UsernameAttr)
	pick("display_attr", &out.DisplayAttr, saved.DisplayAttr)
	pick("group_base", &out.GroupBase, saved.GroupBase)
	// These two are empty by default, so a saved blank must be able to clear
	// nothing but a saved value must apply.
	pick("allow_filter", &out.AllowFilter, saved.AllowFilter)
	pick("admin_filter", &out.AdminFilter, saved.AdminFilter)
	pick("bind_password", &out.BindPassword, password)
	// Not an environment setting: the environment's own file (LDAP_CA_FILE)
	// and what was pasted both apply.
	out.CACertPEM = saved.CACert
	if !env.Locked["starttls"] && saved.StartTLS != nil {
		out.StartTLS = *saved.StartTLS
	}
	if !env.Locked["recheck_seconds"] && saved.RecheckSecond != nil {
		out.RecheckEvery = time.Duration(*saved.RecheckSecond) * time.Second
	}
	return out
}
