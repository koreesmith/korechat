// Package ldapauth signs people in against an LDAP directory.
//
// A sign-in finds the person with a search, then proves the password by
// binding as the entry that was found. The name typed is only ever placed in
// a search filter after escaping, and an empty password is refused before
// the directory is asked, because many servers treat a bind with no password
// as an anonymous bind that succeeds.
package ldapauth

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/go-ldap/ldap/v3"

	"github.com/koree/korechat/internal/certs"
	"github.com/koree/korechat/internal/config"
)

var (
	// ErrInvalidCredentials means the person is unknown, is not allowed, or
	// gave the wrong password. They are not told which.
	ErrInvalidCredentials = errors.New("invalid credentials")
	// ErrUnavailable means the directory could not be reached or answered
	// badly, so nothing is known about the person.
	ErrUnavailable = errors.New("directory unavailable")
)

// Identity is what the directory says about someone who signed in.
type Identity struct {
	Username    string // the value of the username attribute
	DisplayName string
	DN          string
	Admin       bool // matched the admin filter
	RoleManaged bool // an admin filter is set, so Admin is the directory's verdict
}

// Info is the part of the settings that is safe to show an administrator.
type Info struct {
	Enabled      bool   `json:"enabled"`
	URL          string `json:"url"`
	TLS          string `json:"tls"` // "ldaps", "starttls" or "none"
	BindDN       string `json:"bind_dn"`
	UserBase     string `json:"user_base"`
	UserFilter   string `json:"user_filter"`
	UsernameAttr string `json:"username_attr"`
	AllowFilter  string `json:"allow_filter"`
	AdminFilter  string `json:"admin_filter"`
}

// TestResult is the outcome of an administrator's connection test.
type TestResult struct {
	Connected bool   `json:"connected"`
	Bound     bool   `json:"bound"`
	Found     *bool  `json:"found,omitempty"` // set when a username was looked up
	DN        string `json:"dn,omitempty"`
	Allowed   *bool  `json:"allowed,omitempty"`
	Admin     *bool  `json:"admin,omitempty"`
	Error     string `json:"error,omitempty"`
}

// refused is ErrInvalidCredentials with the reason attached. The person is only
// ever told "invalid username or password"; the reason is for the server log,
// so an administrator can tell a wrong search from a wrong password from a
// missing group. It never holds a password.
func refused(format string, args ...interface{}) error {
	return fmt.Errorf("%w: %s", ErrInvalidCredentials, fmt.Sprintf(format, args...))
}

// validName is what a directory value must look like to become a KoreChat
// username. It keeps odd characters out of URLs, logs and the user list.
var validName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$`)

// ValidUsername reports whether a directory value can be used as a username.
func ValidUsername(s string) bool { return validName.MatchString(s) }

// safeInput rejects values that have no business in a login: empty, huge, or
// holding control characters (a NUL can cut a filter short in some servers).
func safeInput(s string, max int) bool {
	if s == "" || len(s) > max {
		return false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

// Fill puts the person into a filter template. Both values are escaped, so
// a name such as "*)(uid=*" is only ever text.
func Fill(template, username, dn string) string {
	r := strings.NewReplacer("{username}", ldap.EscapeFilter(username), "{dn}", ldap.EscapeFilter(dn))
	return r.Replace(template)
}

// Client talks to one directory.
type Client struct {
	cfg  config.LDAP
	pool *x509.CertPool
}

// New builds a client from validated settings.
func New(cfg config.LDAP) (*Client, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	c := &Client{cfg: cfg}
	if cfg.CAFile != "" || strings.TrimSpace(cfg.CACertPEM) != "" {
		// Trust what the system trusts (a certificate from a public authority
		// such as Let's Encrypt needs nothing) and, in addition, the file and
		// the pasted certificates.
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if cfg.CAFile != "" {
			pem, err := os.ReadFile(cfg.CAFile)
			if err != nil {
				return nil, fmt.Errorf("LDAP_CA_FILE: %w", err)
			}
			if !pool.AppendCertsFromPEM(pem) {
				return nil, fmt.Errorf("LDAP_CA_FILE holds no usable certificate")
			}
		}
		pasted, err := certs.Parse(cfg.CACertPEM, time.Now())
		if err != nil {
			return nil, fmt.Errorf("the directory's certificate: %w", err)
		}
		for _, cert := range pasted {
			pool.AddCert(cert)
		}
		c.pool = pool
	}
	return c, nil
}

// Describe returns the settings an administrator may see (never the password).
func (c *Client) Describe() Info {
	mode := "none"
	if u, err := url.Parse(c.cfg.URL); err == nil {
		switch {
		case u.Scheme == "ldaps":
			mode = "ldaps"
		case c.cfg.StartTLS:
			mode = "starttls"
		}
	}
	return Info{
		Enabled: true, URL: c.cfg.URL, TLS: mode, BindDN: c.cfg.BindDN, UserBase: c.cfg.UserBase,
		UserFilter: c.cfg.UserFilter, UsernameAttr: c.cfg.UsernameAttr,
		AllowFilter: c.cfg.AllowFilter, AdminFilter: c.cfg.AdminFilter,
	}
}

func (c *Client) groupBase() string {
	if c.cfg.GroupBase != "" {
		return c.cfg.GroupBase
	}
	return c.cfg.UserBase
}

// dial opens a connection with the timeouts and TLS the settings ask for.
func (c *Client) dial(ctx context.Context) (*ldap.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	u, err := url.Parse(c.cfg.URL)
	if err != nil {
		return nil, err
	}
	tlsCfg := &tls.Config{ServerName: u.Hostname(), RootCAs: c.pool, MinVersion: tls.VersionTLS12}
	d := &net.Dialer{Timeout: 5 * time.Second}
	var conn *ldap.Conn
	if u.Scheme == "ldaps" {
		conn, err = ldap.DialURL(c.cfg.URL, ldap.DialWithDialer(d), ldap.DialWithTLSConfig(tlsCfg))
	} else {
		conn, err = ldap.DialURL(c.cfg.URL, ldap.DialWithDialer(d))
	}
	if err != nil {
		return nil, err
	}
	conn.SetTimeout(10 * time.Second)
	if u.Scheme == "ldap" && c.cfg.StartTLS {
		if err := conn.StartTLS(tlsCfg); err != nil {
			conn.Close()
			return nil, err
		}
	}
	return conn, nil
}

// serviceBind signs in as the lookup account, or anonymously when none is set.
func (c *Client) serviceBind(conn *ldap.Conn) error {
	if c.cfg.BindDN == "" {
		return conn.UnauthenticatedBind("")
	}
	return conn.Bind(c.cfg.BindDN, c.cfg.BindPassword)
}

// unavailable says whether a failure means the directory could not be used
// (as opposed to it answering "no").
func unavailable(err error) bool {
	var le *ldap.Error
	if errors.As(err, &le) {
		switch le.ResultCode {
		case ldap.ErrorNetwork, ldap.LDAPResultBusy, ldap.LDAPResultUnavailable,
			ldap.LDAPResultServerDown, ldap.LDAPResultTimeLimitExceeded, ldap.LDAPResultOther:
			return true
		}
		return false
	}
	return true
}

type found struct {
	dn       string
	username string
	display  string
}

// lookup finds the single entry for a typed name.
func (c *Client) lookup(conn *ldap.Conn, username string) (*found, error) {
	attrs := []string{"dn", c.cfg.UsernameAttr}
	if c.cfg.DisplayAttr != "" {
		attrs = append(attrs, c.cfg.DisplayAttr)
	}
	res, err := conn.Search(ldap.NewSearchRequest(c.cfg.UserBase, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases,
		2, 10, false, Fill(c.cfg.UserFilter, username, ""), attrs, nil))
	if err != nil {
		var le *ldap.Error
		if errors.As(err, &le) && le.ResultCode == ldap.LDAPResultSizeLimitExceeded {
			return nil, refused("more than one entry matches the search filter under %s, so it is refused", c.cfg.UserBase) // ambiguous
		}
		return nil, fmt.Errorf("%w: search: %v", ErrUnavailable, err)
	}
	switch len(res.Entries) {
	case 1:
	case 0:
		return nil, refused("no entry matches the search filter %s under %s", Fill(c.cfg.UserFilter, username, ""), c.cfg.UserBase)
	default:
		return nil, refused("more than one entry matches the search filter under %s, so it is refused", c.cfg.UserBase)
	}
	e := res.Entries[0]
	name := e.GetAttributeValue(c.cfg.UsernameAttr)
	if !ValidUsername(name) {
		return nil, fmt.Errorf("%w: the %s value %q cannot be used as a username", ErrInvalidCredentials, c.cfg.UsernameAttr, name)
	}
	f := &found{dn: e.DN, username: name}
	if c.cfg.DisplayAttr != "" {
		f.display = strings.TrimSpace(e.GetAttributeValue(c.cfg.DisplayAttr))
	}
	return f, nil
}

// matches runs a filter template for one person and reports whether it found
// anything.
func (c *Client) matches(conn *ldap.Conn, template, username, dn string) (bool, error) {
	res, err := conn.Search(ldap.NewSearchRequest(c.groupBase(), ldap.ScopeWholeSubtree, ldap.NeverDerefAliases,
		1, 10, false, Fill(template, username, dn), []string{"1.1"}, nil))
	if err != nil {
		var le *ldap.Error
		if errors.As(err, &le) && le.ResultCode == ldap.LDAPResultSizeLimitExceeded {
			return true, nil // asked for one entry and there were more
		}
		return false, fmt.Errorf("%w: filter: %v", ErrUnavailable, err)
	}
	return len(res.Entries) > 0, nil
}

// Authenticate checks a name and password against the directory.
func (c *Client) Authenticate(ctx context.Context, username, password string) (*Identity, error) {
	if !safeInput(username, 256) || password == "" || len(password) > 1024 || strings.ContainsRune(password, 0) {
		return nil, ErrInvalidCredentials
	}
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer conn.Close()

	if err := c.serviceBind(conn); err != nil {
		return nil, fmt.Errorf("%w: the lookup account could not sign in: %v", ErrUnavailable, err)
	}
	f, err := c.lookup(conn, username)
	if err != nil {
		return nil, err
	}

	// Prove the password by signing in as the person.
	if err := conn.Bind(f.dn, password); err != nil {
		if unavailable(err) {
			return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		return nil, refused("the directory did not accept that password for %s", f.dn)
	}

	// Group checks use the lookup account, which may be able to read what the
	// person cannot. They run only after the password is proven.
	if err := c.serviceBind(conn); err != nil {
		return nil, fmt.Errorf("%w: the lookup account could not sign in again: %v", ErrUnavailable, err)
	}
	id := &Identity{Username: f.username, DisplayName: f.display, DN: f.dn}
	if c.cfg.AllowFilter != "" {
		ok, err := c.matches(conn, c.cfg.AllowFilter, username, f.dn)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, refused("the password is right, but %s does not match the allow filter %s", f.dn, Fill(c.cfg.AllowFilter, username, f.dn))
		}
	}
	if c.cfg.AdminFilter != "" {
		ok, err := c.matches(conn, c.cfg.AdminFilter, username, f.dn)
		if err != nil {
			return nil, err
		}
		id.Admin = ok
		id.RoleManaged = true
	}
	return id, nil
}

// Test checks the connection and the lookup account, and when a name is given
// shows what a sign-in for that person would find. It never needs a password.
func (c *Client) Test(ctx context.Context, username string) *TestResult {
	r := &TestResult{}
	conn, err := c.dial(ctx)
	if err != nil {
		r.Error = "could not connect: " + explainTLS(err)
		return r
	}
	defer conn.Close()
	r.Connected = true
	if err := c.serviceBind(conn); err != nil {
		r.Error = "the lookup account could not sign in: " + err.Error()
		return r
	}
	r.Bound = true
	if username == "" {
		return r
	}
	if !safeInput(username, 256) {
		r.Error = "that is not a usable name"
		return r
	}
	f, err := c.lookup(conn, username)
	no := false
	if err != nil {
		if errors.Is(err, ErrInvalidCredentials) {
			r.Found = &no
			return r
		}
		r.Error = err.Error()
		return r
	}
	yes := true
	r.Found, r.DN = &yes, f.dn
	if c.cfg.AllowFilter != "" {
		ok, err := c.matches(conn, c.cfg.AllowFilter, username, f.dn)
		if err != nil {
			r.Error = err.Error()
			return r
		}
		r.Allowed = &ok
	}
	if c.cfg.AdminFilter != "" {
		ok, err := c.matches(conn, c.cfg.AdminFilter, username, f.dn)
		if err != nil {
			r.Error = err.Error()
			return r
		}
		r.Admin = &ok
	}
	return r
}
