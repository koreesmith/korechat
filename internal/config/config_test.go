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

func TestSavedSettingsFillInWhatTheEnvironmentLeavesOpenAndNeverOverrideIt(t *testing.T) {
	for _, k := range []string{"LDAP_URL", "LDAP_BIND_DN", "LDAP_BIND_PASSWORD", "LDAP_USER_BASE", "LDAP_USER_FILTER",
		"LDAP_USERNAME_ATTR", "LDAP_DISPLAY_NAME_ATTR", "LDAP_ALLOW_FILTER", "LDAP_ADMIN_FILTER", "LDAP_GROUP_BASE",
		"LDAP_STARTTLS", "LDAP_RECHECK_INTERVAL"} {
		t.Setenv(k, "")
	}
	no, thirty := false, 1800
	saved := LDAPSaved{
		URL: " ldaps://saved.example.org ", BindDN: "cn=saved", UserBase: "ou=saved", UserFilter: "(mail={username})",
		AdminFilter: "(cn=admins)", StartTLS: &no, RecheckSecond: &thirty,
	}

	// Nothing set in the environment: the saved values apply (trimmed), the
	// rest keep the loader's defaults, and the password is the saved one.
	env := Load().LDAP
	if len(env.Locked) != 0 {
		t.Fatalf("locked with an empty environment: %v", env.Locked)
	}
	got := MergeLDAP(env, saved, "saved-pw")
	if got.URL != "ldaps://saved.example.org" || got.BindDN != "cn=saved" || got.UserBase != "ou=saved" ||
		got.UserFilter != "(mail={username})" || got.AdminFilter != "(cn=admins)" || got.BindPassword != "saved-pw" {
		t.Errorf("saved values not applied: %+v", got)
	}
	if got.UsernameAttr != "uid" || got.DisplayAttr != "cn" || got.StartTLS || got.RecheckEvery != 30*time.Minute {
		t.Errorf("defaults or typed values wrong: %+v", got)
	}

	// Anything set in the environment wins and is reported as locked.
	t.Setenv("LDAP_URL", "ldaps://env.example.org")
	t.Setenv("LDAP_BIND_PASSWORD", "env-pw")
	t.Setenv("LDAP_STARTTLS", "true")
	t.Setenv("LDAP_RECHECK_INTERVAL", "2h")
	env = Load().LDAP
	for _, f := range []string{"url", "bind_password", "starttls", "recheck_seconds"} {
		if !env.Locked[f] {
			t.Errorf("%s should be locked", f)
		}
	}
	if env.Locked["bind_dn"] || env.Locked["user_base"] {
		t.Errorf("settings left open were reported as locked: %v", env.Locked)
	}
	got = MergeLDAP(env, saved, "saved-pw")
	if got.URL != "ldaps://env.example.org" || got.BindPassword != "env-pw" || !got.StartTLS || got.RecheckEvery != 2*time.Hour {
		t.Errorf("the environment did not win: %+v", got)
	}
	if got.BindDN != "cn=saved" || got.UserBase != "ou=saved" {
		t.Errorf("open settings did not take the saved value: %+v", got)
	}

	// The two safety settings cannot be saved at all.
	t.Setenv("LDAP_ALLOW_PLAINTEXT", "")
	if MergeLDAP(Load().LDAP, saved, "").AllowPlaintext {
		t.Error("plaintext got switched on without the environment asking for it")
	}
}

func TestPushContactMustBeAMailtoOrHTTPSAddress(t *testing.T) {
	base := Config{JWTSecret: strings.Repeat("a", 40), CookieSecure: "auto"}
	for _, ok := range []string{"", "mailto:admin@example.org", "https://chat.example.org"} {
		c := base
		c.PushContact = ok
		if err := c.Validate(); err != nil {
			t.Errorf("%q refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"admin@example.org", "http://chat.example.org", "javascript:x", "tel:123"} {
		c := base
		c.PushContact = bad
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "PUSH_CONTACT") {
			t.Errorf("%q accepted: %v", bad, err)
		}
	}
}

func TestPublicURLMustBeAnHTTPSSiteAddress(t *testing.T) {
	base := Config{JWTSecret: strings.Repeat("a", 40), CookieSecure: "auto"}
	for _, ok := range []string{"", "https://chat.example.org", "https://chat.example.org:8443", "http://localhost", "http://localhost:8080"} {
		c := base
		c.PublicURL = ok
		if err := c.Validate(); err != nil {
			t.Errorf("%q refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"http://chat.example.org", "http://127.0.0.1:8080", "http://localhost.evil.net", "http://localhost/app", "chat.example.org", "https://", "https://u:p@chat.example.org", "https://chat.example.org/app", "https://chat.example.org?x=1", "ftp://x"} {
		c := base
		c.PublicURL = bad
		if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "PUBLIC_URL") {
			t.Errorf("%q accepted: %v", bad, err)
		}
	}
}
