package config

import (
	"strings"
	"testing"
	"time"
)

func TestValidate(t *testing.T) {
	good := strings.Repeat("a", 64)
	cases := []struct {
		name    string
		cfg     Config
		wantErr string
	}{
		{"valid", Config{JWTSecret: good, CookieSecure: "auto"}, ""},
		{"empty secret", Config{JWTSecret: "", CookieSecure: "auto"}, "not set"},
		{"blank secret", Config{JWTSecret: "   ", CookieSecure: "auto"}, "not set"},
		{"old built-in default", Config{JWTSecret: "changeme-please-use-a-long-random-string", CookieSecure: "auto"}, "placeholder"},
		{"example file value", Config{JWTSecret: "changeme-use-a-long-random-string-in-production", CookieSecure: "auto"}, "placeholder"},
		{"placeholder any case", Config{JWTSecret: "ChangeMe" + good, CookieSecure: "auto"}, "placeholder"},
		{"too short", Config{JWTSecret: "short", CookieSecure: "auto"}, "too short"},
		{"bad cookie mode", Config{JWTSecret: good, CookieSecure: "sometimes"}, "COOKIE_SECURE"},
		{"cookie true", Config{JWTSecret: good, CookieSecure: "true"}, ""},
		{"cookie false", Config{JWTSecret: good, CookieSecure: "false"}, ""},
	}
	for _, tc := range cases {
		err := tc.cfg.Validate()
		switch {
		case tc.wantErr == "" && err != nil:
			t.Errorf("%s: unexpected error %v", tc.name, err)
		case tc.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tc.wantErr)):
			t.Errorf("%s: error %v, want containing %q", tc.name, err, tc.wantErr)
		}
	}
}

func TestLoadParsesCookieAndOrigins(t *testing.T) {
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	t.Setenv("COOKIE_SECURE", "TRUE")
	t.Setenv("ALLOWED_ORIGINS", " https://a.example.com , b.example.com,, ")
	c := Load()
	if c.CookieSecure != "true" {
		t.Errorf("CookieSecure = %q", c.CookieSecure)
	}
	if len(c.AllowedOrigins) != 2 || c.AllowedOrigins[0] != "https://a.example.com" || c.AllowedOrigins[1] != "b.example.com" {
		t.Errorf("AllowedOrigins = %v", c.AllowedOrigins)
	}
	if err := c.Validate(); err != nil {
		t.Errorf("Validate: %v", err)
	}
}

func TestLoadDefaultsToNoSecret(t *testing.T) {
	t.Setenv("JWT_SECRET", "")
	if err := Load().Validate(); err == nil {
		t.Error("a missing JWT_SECRET must not validate")
	}
}

func TestLDAPSettingsComeFromTheEnvironmentAndAreChecked(t *testing.T) {
	for _, k := range []string{"LDAP_URL", "LDAP_USER_BASE", "LDAP_BIND_DN", "LDAP_BIND_PASSWORD", "LDAP_ADMIN_FILTER"} {
		t.Setenv(k, "")
	}
	c := Load()
	if c.LDAP.Enabled() {
		t.Error("LDAP is on without LDAP_URL")
	}
	if c.LDAP.UserFilter != "(uid={username})" || c.LDAP.UsernameAttr != "uid" || !c.LDAP.StartTLS || c.LDAP.AllowPlaintext {
		t.Errorf("defaults: %+v", c.LDAP)
	}
	good := strings.Repeat("a", 64)
	c.JWTSecret, c.CookieSecure = good, "auto"
	if err := c.Validate(); err != nil {
		t.Errorf("with LDAP off: %v", err)
	}

	t.Setenv("LDAP_URL", "ldaps://ldap.example.org")
	t.Setenv("LDAP_USER_BASE", "ou=people,dc=example,dc=org")
	t.Setenv("LDAP_BIND_DN", "cn=reader,dc=example,dc=org")
	t.Setenv("LDAP_BIND_PASSWORD", "pw")
	t.Setenv("LDAP_ADMIN_FILTER", "(memberOf=cn=admins,dc=example,dc=org)")
	c = Load()
	c.JWTSecret, c.CookieSecure = good, "auto"
	if !c.LDAP.Enabled() || c.LDAP.BindDN != "cn=reader,dc=example,dc=org" || c.LDAP.BindPassword != "pw" || c.LDAP.AdminFilter == "" {
		t.Errorf("not read: %+v", c.LDAP)
	}
	if err := c.Validate(); err != nil {
		t.Errorf("good LDAP settings refused: %v", err)
	}
	c.LDAP.UserBase = ""
	if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "LDAP_USER_BASE") {
		t.Errorf("a missing base was not reported: %v", err)
	}
}

func TestLDAPRecheckIntervalIsReadAndChecked(t *testing.T) {
	t.Setenv("LDAP_URL", "ldaps://ldap.example.org")
	t.Setenv("LDAP_USER_BASE", "ou=people,dc=example,dc=org")
	cases := []struct {
		set     string
		want    time.Duration
		invalid bool
	}{
		{"", time.Hour, false}, // default
		{"30m", 30 * time.Minute, false},
		{"2h", 2 * time.Hour, false},
		{"0", 0, false},
		{"off", 0, false},
		{"never", 0, false},
		{"30s", 30 * time.Second, true}, // too often for a directory
		{"soon", -1, true},
		{"-5m", -1, true},
	}
	for _, c := range cases {
		t.Setenv("LDAP_RECHECK_INTERVAL", c.set)
		l := Load().LDAP
		if l.RecheckEvery != c.want {
			t.Errorf("%q read as %v, want %v", c.set, l.RecheckEvery, c.want)
		}
		if err := l.Validate(); (err != nil) != c.invalid {
			t.Errorf("%q: Validate() = %v, invalid should be %v", c.set, err, c.invalid)
		}
	}
}
