package config

import (
	"fmt"
	"log"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/joho/godotenv"

	"github.com/koree/korechat/internal/certs"
)

type Config struct {
	// Server
	ServerName string
	HTTPAddr   string
	WSPath     string
	ServerVer  string
	MOTD       string

	// Auth
	JWTSecret string

	// SettingsKey seals secrets kept in the database (the directory lookup
	// password saved from the admin panel). 32 random bytes as hex or base64.
	SettingsKey string
	// CookieSecure controls the Secure flag on the session cookie: "auto"
	// (default) sets it when the request arrived over TLS or through a proxy
	// that reported https, "true" always sets it, "false" never does.
	CookieSecure string
	// AllowedOrigins lists extra origins (full origin or bare host) that may
	// open a websocket besides the host the request was addressed to.
	AllowedOrigins []string

	// LDAP sign-in; off unless LDAP_URL is set.
	LDAP LDAP

	// PublicURL is the address people reach KoreChat at (https://chat.example.org).
	// Avatars are published to IRC networks as links under it, and passkeys
	// are tied to its host name, so it must be https (http://localhost is
	// accepted for development, where avatars are not published); without it
	// nothing is published and passkeys are off.
	PublicURL string

	// Browser push notifications (on by default; works only over https).
	PushEnabled bool
	PushDir     string // where the server's push keys are kept
	PushContact string // mailto: or https: contact the push services may use

	// Postgres
	DatabaseURL string

	// Developer
	IRCDebug bool // log raw IRC lines sent/received
}

// LDAP holds the settings for signing in with a directory account. They come
// from the environment so the lookup password never sits in the database or
// passes through the API.
type LDAP struct {
	URL            string // ldaps://host:636 or ldap://host:389
	BindDN         string // account used to search; empty searches anonymously
	BindPassword   string
	UserBase       string          // where people are searched for
	UserFilter     string          // must contain {username}
	UsernameAttr   string          // becomes the KoreChat username
	DisplayAttr    string          // becomes the display name
	AllowFilter    string          // optional: only people matching this may sign in
	AdminFilter    string          // optional: people matching this are admins
	GroupBase      string          // where AllowFilter and AdminFilter search; default UserBase
	StartTLS       bool            // upgrade ldap:// connections to TLS
	AllowPlaintext bool            // permit ldap:// without TLS (testing only)
	Locked         map[string]bool // settings fixed by the environment (see ldapEnv)
	RecheckEvery   time.Duration   // how often directory accounts are confirmed; 0 turns it off
	CAFile         string          // extra trusted certificate authority (PEM)
	CACertPEM      string          // extra trusted certificates pasted in the admin panel (public certificates only)
}

// ldapEnv maps each setting an administrator can edit to the environment
// variable that sets it. A variable that is set locks the setting: the
// environment wins over anything saved from the admin panel.
var ldapEnv = map[string]string{
	"url": "LDAP_URL", "bind_dn": "LDAP_BIND_DN", "bind_password": "LDAP_BIND_PASSWORD",
	"user_base": "LDAP_USER_BASE", "user_filter": "LDAP_USER_FILTER", "username_attr": "LDAP_USERNAME_ATTR",
	"display_attr": "LDAP_DISPLAY_NAME_ATTR", "allow_filter": "LDAP_ALLOW_FILTER", "admin_filter": "LDAP_ADMIN_FILTER",
	"group_base": "LDAP_GROUP_BASE", "starttls": "LDAP_STARTTLS", "recheck_seconds": "LDAP_RECHECK_INTERVAL",
}

func lockedLDAPFields() map[string]bool {
	out := map[string]bool{}
	for field, env := range ldapEnv {
		if strings.TrimSpace(os.Getenv(env)) != "" {
			out[field] = true
		}
	}
	return out
}

// Enabled reports whether directory sign-in is configured.
func (l LDAP) Enabled() bool { return strings.TrimSpace(l.URL) != "" }

func Load() *Config {
	_ = godotenv.Load()

	return &Config{
		ServerName:     getEnv("SERVER_NAME", "korechat.net"),
		HTTPAddr:       getEnv("HTTP_ADDR", ":8080"),
		WSPath:         getEnv("WS_PATH", "/ws"),
		ServerVer:      getEnv("SERVER_VERSION", "KoreChat/1.0"),
		MOTD:           getEnv("MOTD", "Welcome to KoreChat · IRCv3 · Built for teams"),
		JWTSecret:      getEnv("JWT_SECRET", ""),
		CookieSecure:   strings.ToLower(getEnv("COOKIE_SECURE", "auto")),
		AllowedOrigins: splitList(getEnv("ALLOWED_ORIGINS", "")),
		DatabaseURL:    getEnv("DATABASE_URL", "postgres://korechat:korechat@postgres:5432/korechat?sslmode=disable"),
		IRCDebug:       getEnvBool("IRC_DEBUG", false),
		LDAP: LDAP{
			URL:            strings.TrimSpace(getEnv("LDAP_URL", "")),
			BindDN:         getEnv("LDAP_BIND_DN", ""),
			BindPassword:   getEnv("LDAP_BIND_PASSWORD", ""),
			UserBase:       getEnv("LDAP_USER_BASE", ""),
			UserFilter:     getEnv("LDAP_USER_FILTER", "(uid={username})"),
			UsernameAttr:   getEnv("LDAP_USERNAME_ATTR", "uid"),
			DisplayAttr:    getEnv("LDAP_DISPLAY_NAME_ATTR", "cn"),
			AllowFilter:    getEnv("LDAP_ALLOW_FILTER", ""),
			AdminFilter:    getEnv("LDAP_ADMIN_FILTER", ""),
			GroupBase:      getEnv("LDAP_GROUP_BASE", ""),
			StartTLS:       getEnvBool("LDAP_STARTTLS", true),
			AllowPlaintext: getEnvBool("LDAP_ALLOW_PLAINTEXT", false),
			RecheckEvery:   getEnvDuration("LDAP_RECHECK_INTERVAL", time.Hour),
			CAFile:         getEnv("LDAP_CA_FILE", ""),
			Locked:         lockedLDAPFields(),
		},
		SettingsKey: getEnv("SETTINGS_KEY", ""),
		PublicURL:   strings.TrimRight(strings.TrimSpace(getEnv("PUBLIC_URL", "")), "/"),
		PushEnabled: getEnvBool("PUSH_ENABLED", true),
		PushDir:     getEnv("PUSH_KEY_DIR", "/data/keys"),
		PushContact: getEnv("PUSH_CONTACT", ""),
	}
}

// MinSecretLen is the shortest JWT secret accepted. `openssl rand -hex 32`
// gives 64 characters.
const MinSecretLen = 32

// Validate rejects configurations that are unsafe to run with. The server
// refuses to start on an error rather than signing sessions with a secret
// that is public in the repository.
func (c *Config) Validate() error {
	s := strings.TrimSpace(c.JWTSecret)
	switch {
	case s == "":
		return fmt.Errorf("JWT_SECRET is not set; generate one with: openssl rand -hex 32")
	case strings.HasPrefix(strings.ToLower(s), "changeme"):
		return fmt.Errorf("JWT_SECRET is still the placeholder value from the example file; generate one with: openssl rand -hex 32")
	case len(s) < MinSecretLen:
		return fmt.Errorf("JWT_SECRET is too short (%d characters, need at least %d); generate one with: openssl rand -hex 32", len(s), MinSecretLen)
	}
	switch c.CookieSecure {
	case "auto", "true", "false":
	default:
		return fmt.Errorf("COOKIE_SECURE must be auto, true or false, got %q", c.CookieSecure)
	}
	if c.LDAP.Enabled() {
		if err := c.LDAP.Validate(); err != nil {
			return err
		}
	}
	if c.PublicURL != "" {
		u, err := url.Parse(c.PublicURL)
		// http is accepted for localhost only, so passkeys can be tried on a
		// development machine. Avatars are published only over https.
		localhost := err == nil && u.Scheme == "http" && u.Hostname() == "localhost"
		if err != nil || (u.Scheme != "https" && !localhost) || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
			return fmt.Errorf("PUBLIC_URL must be an https address with no path, like https://chat.example.org, got %q", c.PublicURL)
		}
	}
	if c.PushContact != "" && !strings.HasPrefix(c.PushContact, "mailto:") && !strings.HasPrefix(c.PushContact, "https://") {
		return fmt.Errorf("PUSH_CONTACT must start with mailto: or https://, got %q", c.PushContact)
	}
	return nil
}

func splitList(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// getEnvDuration reads a Go duration such as "30m" or "2h". "0" or "off"
// means zero. Something unreadable is reported at start by Validate, so it
// is kept as -1 here rather than quietly replaced by the default.
func getEnvDuration(key string, def time.Duration) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	switch strings.ToLower(v) {
	case "":
		return def
	case "0", "off", "never":
		return 0
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < 0 {
		return -1
	}
	return d
}

func getEnv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func getEnvInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			log.Printf("config: invalid int for %s: %v", key, err)
			return def
		}
		return n
	}
	return def
}

func getEnvBool(key string, def bool) bool {
	if v := os.Getenv(key); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return def
		}
		return b
	}
	return def
}

// Validate rejects LDAP settings that cannot work or would be unsafe, so the
// server says why at start instead of failing every sign-in.
func (l LDAP) Validate() error {
	u, err := url.Parse(l.URL)
	if err != nil || u.Host == "" || (u.Scheme != "ldap" && u.Scheme != "ldaps") {
		return fmt.Errorf("LDAP_URL must look like ldaps://host:636 or ldap://host:389, got %q", l.URL)
	}
	if u.Scheme == "ldap" && !l.StartTLS && !l.AllowPlaintext {
		return fmt.Errorf("LDAP_URL is ldap:// with LDAP_STARTTLS off: passwords would cross the network in the clear; use ldaps://, turn LDAP_STARTTLS on, or set LDAP_ALLOW_PLAINTEXT=true for testing")
	}
	if strings.TrimSpace(l.UserBase) == "" {
		return fmt.Errorf("LDAP_USER_BASE is required (for example ou=people,dc=example,dc=org)")
	}
	if !strings.Contains(l.UserFilter, "{username}") {
		return fmt.Errorf("LDAP_USER_FILTER must contain {username}, got %q", l.UserFilter)
	}
	if strings.TrimSpace(l.UsernameAttr) == "" {
		return fmt.Errorf("LDAP_USERNAME_ATTR must not be empty")
	}
	if l.BindPassword != "" && l.BindDN == "" {
		return fmt.Errorf("LDAP_BIND_PASSWORD is set without LDAP_BIND_DN")
	}
	for name, f := range map[string]string{"LDAP_USER_FILTER": l.UserFilter, "LDAP_ALLOW_FILTER": l.AllowFilter, "LDAP_ADMIN_FILTER": l.AdminFilter} {
		if f != "" && !balancedFilter(f) {
			return fmt.Errorf("%s is not a valid filter (it must be wrapped in parentheses, like (uid={username})): %q", name, f)
		}
	}
	if l.RecheckEvery < 0 {
		return fmt.Errorf("LDAP_RECHECK_INTERVAL must be a duration such as 30m or 2h (or 0 to turn it off)")
	}
	if l.RecheckEvery > 0 && l.RecheckEvery < time.Minute {
		return fmt.Errorf("LDAP_RECHECK_INTERVAL must be at least 1m")
	}
	if l.CAFile != "" {
		if _, err := os.Stat(l.CAFile); err != nil {
			return fmt.Errorf("LDAP_CA_FILE: %v", err)
		}
	}
	if _, err := certs.Parse(l.CACertPEM, time.Now()); err != nil {
		return fmt.Errorf("the directory's certificate: %v", err)
	}
	return nil
}

// balancedFilter checks the outer shape of a filter: it starts with ( , ends
// with ) , and the brackets pair up. The directory checks the rest.
func balancedFilter(f string) bool {
	f = strings.TrimSpace(f)
	if !strings.HasPrefix(f, "(") || !strings.HasSuffix(f, ")") {
		return false
	}
	depth := 0
	for i := 0; i < len(f); i++ {
		switch f[i] {
		case '\\':
			i++ // an escaped character
		case '(':
			depth++
		case ')':
			depth--
			if depth < 0 {
				return false
			}
		}
	}
	return depth == 0
}
