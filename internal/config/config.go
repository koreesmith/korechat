package config

import (
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"

	"github.com/joho/godotenv"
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
	// CookieSecure controls the Secure flag on the session cookie: "auto"
	// (default) sets it when the request arrived over TLS or through a proxy
	// that reported https, "true" always sets it, "false" never does.
	CookieSecure string
	// AllowedOrigins lists extra origins (full origin or bare host) that may
	// open a websocket besides the host the request was addressed to.
	AllowedOrigins []string

	// Postgres
	DatabaseURL string

	// Developer
	IRCDebug bool // log raw IRC lines sent/received
}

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
