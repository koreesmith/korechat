package config

import (
	"strings"
	"testing"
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
