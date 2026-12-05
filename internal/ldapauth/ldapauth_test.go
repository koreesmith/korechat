package ldapauth

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/go-ldap/ldap/v3"

	"github.com/koree/korechat/internal/config"
)

func TestFillEscapesWhatIsTyped(t *testing.T) {
	cases := []struct{ typed, want string }{
		{"alice", "(uid=alice)"},
		{"*", `(uid=\2a)`},
		{"*)(uid=*", `(uid=\2a\29\28uid=\2a)`},
		{"alice)(|(uid=*", `(uid=alice\29\28|\28uid=\2a)`},
		{`a\b`, `(uid=a\5cb)`},
		{"a\x00b", `(uid=a\00b)`},
		{"é", `(uid=\c3\a9)`},
	}
	for _, c := range cases {
		if got := Fill("(uid={username})", c.typed, ""); got != c.want {
			t.Errorf("Fill(%q) = %s, want %s", c.typed, got, c.want)
		}
	}
	// The typed text must never close a bracket of the template.
	for _, evil := range []string{"x)(objectClass=*", "x*)(|(a=*", "))((", "\\29"} {
		f := Fill("(&(objectClass=person)(uid={username}))", evil, "")
		if open, shut := strings.Count(f, "("), strings.Count(f, ")"); open != 3 || shut != 3 {
			// the escaped brackets appear as \28 and \29, so only the template's own count
			t.Errorf("Fill(%q) changed the filter's shape: %s", evil, f)
		}
		if _, err := ldap.CompileFilter(f); err != nil {
			t.Errorf("Fill(%q) built an invalid filter: %v", evil, err)
		}
	}
	if got := Fill("(&(cn=chat)(member={dn}))", "x", "uid=a,dc=e)(cn=*"); !strings.Contains(got, `uid=a,dc=e\29\28cn=\2a`) {
		t.Errorf("the {dn} value was not escaped: %s", got)
	}
}

func TestUsernamesFromTheDirectoryAreChecked(t *testing.T) {
	for _, ok := range []string{"alice", "Bob.Smith", "a-b_c", "x@y.org", "a1"} {
		if !ValidUsername(ok) {
			t.Errorf("%q should be accepted", ok)
		}
	}
	for _, bad := range []string{"", " ", "al ice", "-alice", ".a", "a/b", "a\\b", "a<script>", "ａlice", strings.Repeat("a", 65), "a\nb", "ali\x00ce"} {
		if ValidUsername(bad) {
			t.Errorf("%q should be refused", bad)
		}
	}
}

func TestLoginInputIsChecked(t *testing.T) {
	if !safeInput("alice", 256) {
		t.Error("a normal name was refused")
	}
	for _, bad := range []string{"", "a\x00b", "a\nb", "a\x7fb", strings.Repeat("x", 257)} {
		if safeInput(bad, 256) {
			t.Errorf("%q should be refused", bad)
		}
	}
}

// An empty password must never reach the directory: many servers accept a
// bind with a name and no password as an anonymous bind.
func TestEmptyAndOddPasswordsNeverReachTheDirectory(t *testing.T) {
	c := &Client{cfg: config.LDAP{URL: "ldap://127.0.0.1:1"}} // nothing listens here
	for _, pw := range []string{"", strings.Repeat("p", 1025), "a\x00b"} {
		_, err := c.Authenticate(context.Background(), "alice", pw)
		if !errors.Is(err, ErrInvalidCredentials) {
			t.Errorf("password %q: err = %v, want ErrInvalidCredentials (and no connection attempt)", pw, err)
		}
	}
	if _, err := c.Authenticate(context.Background(), "", "secret"); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("empty name: %v", err)
	}
}

func TestAnUnreachableDirectoryIsUnavailableNotRefused(t *testing.T) {
	c, err := New(config.LDAP{URL: "ldap://127.0.0.1:1", AllowPlaintext: true, UserBase: "dc=e", UserFilter: "(uid={username})", UsernameAttr: "uid"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Authenticate(context.Background(), "alice", "secret"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("err = %v, want ErrUnavailable", err)
	}
	if r := c.Test(context.Background(), ""); r.Connected || r.Error == "" {
		t.Errorf("Test = %+v, want a connection error", r)
	}
}

func good() config.LDAP {
	return config.LDAP{URL: "ldaps://ldap.example.org:636", UserBase: "ou=people,dc=example,dc=org",
		UserFilter: "(uid={username})", UsernameAttr: "uid", StartTLS: true}
}

func TestConfigValidation(t *testing.T) {
	if err := good().Validate(); err != nil {
		t.Fatalf("a good config was refused: %v", err)
	}
	cases := map[string]func(*config.LDAP){
		"not a url":                      func(l *config.LDAP) { l.URL = "ldap.example.org" },
		"wrong scheme":                   func(l *config.LDAP) { l.URL = "http://ldap.example.org" },
		"plain ldap without tls":         func(l *config.LDAP) { l.URL = "ldap://ldap.example.org"; l.StartTLS = false },
		"no user base":                   func(l *config.LDAP) { l.UserBase = "" },
		"filter without the placeholder": func(l *config.LDAP) { l.UserFilter = "(uid=alice)" },
		"unbalanced filter":              func(l *config.LDAP) { l.UserFilter = "(uid={username}" },
		"filter without brackets":        func(l *config.LDAP) { l.UserFilter = "uid={username}" },
		"bad admin filter":               func(l *config.LDAP) { l.AdminFilter = "memberOf=cn=a" },
		"password without account":       func(l *config.LDAP) { l.BindPassword = "x" },
		"missing ca file":                func(l *config.LDAP) { l.CAFile = "/nonexistent/ca.pem" },
		"no username attribute":          func(l *config.LDAP) { l.UsernameAttr = "" },
	}
	for name, mutate := range cases {
		l := good()
		mutate(&l)
		if err := l.Validate(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	// Plain LDAP is allowed only when asked for by name, or upgraded to TLS.
	l := good()
	l.URL, l.StartTLS, l.AllowPlaintext = "ldap://ldap.example.org", false, true
	if err := l.Validate(); err != nil {
		t.Errorf("explicit plaintext refused: %v", err)
	}
	l.StartTLS, l.AllowPlaintext = true, false
	if err := l.Validate(); err != nil {
		t.Errorf("starttls refused: %v", err)
	}
}

func TestDescribeNeverShowsThePassword(t *testing.T) {
	cfg := good()
	cfg.BindDN, cfg.BindPassword = "cn=reader,dc=example,dc=org", "s3cret-lookup-pw"
	c, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	info := c.Describe()
	if info.TLS != "ldaps" || info.BindDN != cfg.BindDN {
		t.Errorf("info = %+v", info)
	}
	if strings.Contains(strings.ToLower(info.URL+info.BindDN+info.UserBase+info.UserFilter), "s3cret") {
		t.Error("the lookup password leaked into the description")
	}
	cfg.URL = "ldap://ldap.example.org"
	c, _ = New(cfg)
	if c.Describe().TLS != "starttls" {
		t.Errorf("tls = %q", c.Describe().TLS)
	}
}

func TestResultCodesDecideBetweenNoAndCannotTell(t *testing.T) {
	no := &ldap.Error{ResultCode: ldap.LDAPResultInvalidCredentials}
	if unavailable(no) {
		t.Error("wrong credentials must be a refusal, not an outage")
	}
	for _, code := range []uint16{ldap.ErrorNetwork, ldap.LDAPResultUnavailable, ldap.LDAPResultBusy, ldap.LDAPResultServerDown} {
		if !unavailable(&ldap.Error{ResultCode: code}) {
			t.Errorf("code %d should count as an outage", code)
		}
	}
	if !unavailable(errors.New("connection reset")) {
		t.Error("a plain error should count as an outage")
	}
}
