// Package store provides Postgres-backed persistence for KoreChat.
//
// Tables managed here:
//   - users       (application accounts)
//   - networks    (per-user IRC network configurations)
//
// The store runs migrations on startup; no external migration tool needed.
package store

import (
	"database/sql"
	"errors"
	"fmt"
	"log"
	"time"

	_ "github.com/lib/pq" // Postgres driver

	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/users"
)

// DB wraps a *sql.DB and exposes all persistence operations.
type DB struct {
	db *sql.DB
}

// Open connects to Postgres and runs migrations.
func Open(dsn string) (*DB, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open: %w", err)
	}

	db.SetMaxOpenConns(25)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(5 * time.Minute)

	// Retry connection — Postgres may not be ready on first startup
	for i := 0; i < 10; i++ {
		if err = db.Ping(); err == nil {
			break
		}
		log.Printf("store: waiting for postgres (%d/10): %v", i+1, err)
		time.Sleep(2 * time.Second)
	}
	if err != nil {
		return nil, fmt.Errorf("store: postgres not reachable: %w", err)
	}

	s := &DB{db: db}
	if err := s.migrate(); err != nil {
		return nil, fmt.Errorf("store: migration failed: %w", err)
	}
	return s, nil
}

// Close shuts down the connection pool.
func (s *DB) Close() error { return s.db.Close() }

// RawDB returns the underlying *sql.DB for packages that need direct access (e.g. logging).
func (s *DB) RawDB() *sql.DB { return s.db }

// ─── Migrations ───────────────────────────────────────────────────────────────

func (s *DB) migrate() error {
	// Tracks one-shot migrations that are too expensive (e.g. a full
	// message_logs table scan) to safely re-run on every startup.
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version    INTEGER PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)
	`); err != nil {
		return fmt.Errorf("migrate: schema_migrations: %w", err)
	}

	// v1: base tables
	if _, err := s.db.Exec(`
	CREATE TABLE IF NOT EXISTS users (
		id            TEXT PRIMARY KEY,
		username      TEXT NOT NULL UNIQUE,
		password_hash TEXT NOT NULL,
		display_name  TEXT NOT NULL DEFAULT '',
		role          TEXT NOT NULL DEFAULT 'user',
		created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
	);
	CREATE TABLE IF NOT EXISTS networks (
		id         TEXT PRIMARY KEY,
		user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		name       TEXT NOT NULL,
		host       TEXT NOT NULL,
		port       INTEGER NOT NULL DEFAULT 6667,
		tls        BOOLEAN NOT NULL DEFAULT FALSE,
		password   TEXT NOT NULL DEFAULT '',
		nick       TEXT NOT NULL,
		alt_nick   TEXT NOT NULL DEFAULT '',
		username   TEXT NOT NULL DEFAULT '',
		realname   TEXT NOT NULL DEFAULT '',
		auto_join  TEXT[] NOT NULL DEFAULT '{}',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	);
	CREATE INDEX IF NOT EXISTS networks_user_id ON networks(user_id);
	`); err != nil {
		return fmt.Errorf("migrate v1: %w", err)
	}

	// v2: SASL columns (idempotent)
	saslCols := []struct{ col, def string }{
		{"sasl_mechanism", "TEXT NOT NULL DEFAULT ''"},
		{"sasl_username",  "TEXT NOT NULL DEFAULT ''"},
		{"sasl_password",  "TEXT NOT NULL DEFAULT ''"},
	}
	for _, c := range saslCols {
		if _, err := s.db.Exec(fmt.Sprintf(
			`ALTER TABLE networks ADD COLUMN IF NOT EXISTS %s %s`, c.col, c.def,
		)); err != nil {
			return fmt.Errorf("migrate v2 (%s): %w", c.col, err)
		}
	}

	// v3: on_connect perform commands (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE networks ADD COLUMN IF NOT EXISTS on_connect TEXT[] NOT NULL DEFAULT '{}'`,
	); err != nil {
		return fmt.Errorf("migrate v3 (on_connect): %w", err)
	}

	// v4: user avatars (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT ''`,
	); err != nil {
		return fmt.Errorf("migrate v4 (avatar_url): %w", err)
	}

	// v6: user theme preference (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'dark'`,
	); err != nil {
		return fmt.Errorf("migrate v6 (theme): %w", err)
	}

	// v7: BNC-tracked joined channels (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE networks ADD COLUMN IF NOT EXISTS joined_chans TEXT[] NOT NULL DEFAULT '{}'`,
	); err != nil {
		return fmt.Errorf("migrate v7 (joined_chans): %w", err)
	}

	// v5: message logging (idempotent)
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS log_settings (
			user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			enabled        BOOLEAN NOT NULL DEFAULT TRUE,
			retention_days INTEGER NOT NULL DEFAULT 90,
			updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE TABLE IF NOT EXISTS message_logs (
			id           BIGSERIAL PRIMARY KEY,
			user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			network_id   TEXT NOT NULL,
			network_name TEXT NOT NULL DEFAULT '',
			channel      TEXT NOT NULL DEFAULT '',
			nick         TEXT NOT NULL DEFAULT '',
			type         TEXT NOT NULL,
			text         TEXT NOT NULL DEFAULT '',
			timestamp    TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE INDEX IF NOT EXISTS message_logs_user_ts   ON message_logs(user_id, timestamp DESC);
		CREATE INDEX IF NOT EXISTS message_logs_user_net  ON message_logs(user_id, network_id);
		CREATE INDEX IF NOT EXISTS message_logs_user_chan ON message_logs(user_id, channel);
		CREATE INDEX IF NOT EXISTS message_logs_chan_ts   ON message_logs(user_id, network_id, lower(channel), timestamp DESC);
	`); err != nil {
		return fmt.Errorf("migrate v5 (logging): %w", err)
	}

	// v8: user upload tracking (idempotent)
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS user_uploads (
			id          BIGSERIAL PRIMARY KEY,
			user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			filename    TEXT NOT NULL,
			upload_type TEXT NOT NULL,
			uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE INDEX IF NOT EXISTS user_uploads_user_id ON user_uploads(user_id);
	`); err != nil {
		return fmt.Errorf("migrate v8 (user_uploads): %w", err)
	}

	// v9: sidebar collapse state (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS sidebar_collapsed TEXT NOT NULL DEFAULT '{}'`,
	); err != nil {
		return fmt.Errorf("migrate v9 (sidebar_collapsed): %w", err)
	}

	// v10: sidebar network order (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS sidebar_network_order TEXT NOT NULL DEFAULT '[]'`,
	); err != nil {
		return fmt.Errorf("migrate v10 (sidebar_network_order): %w", err)
	}

	// v11: starred and muted channels (idempotent)
	for _, col := range []string{"sidebar_starred", "sidebar_muted"} {
		if _, err := s.db.Exec(fmt.Sprintf(
			`ALTER TABLE users ADD COLUMN IF NOT EXISTS %s TEXT NOT NULL DEFAULT '{}'`, col,
		)); err != nil {
			return fmt.Errorf("migrate v11 (%s): %w", col, err)
		}
	}

	// v12: default channel per network (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS default_channels TEXT NOT NULL DEFAULT '{}'`,
	); err != nil {
		return fmt.Errorf("migrate v12 (default_channels): %w", err)
	}

	// v13: dedup index for message_logs so chathistory re-inserts are safe.
	// First remove any duplicate rows that accumulated before this migration
	// (keep the row with the lowest id), then create the unique index.
	// Guarded by schema_migrations — the DELETE does a full-table GROUP BY
	// scan that gets too slow to repeat on every startup once message_logs
	// has real production volume, and re-running it added no value since
	// v14 immediately re-dedups under a wider key anyway.
	if applied, err := s.migrationApplied(13); err != nil {
		return err
	} else if !applied {
		if _, err := s.db.Exec(`
			DELETE FROM message_logs
			WHERE id NOT IN (
				SELECT MIN(id)
				FROM message_logs
				GROUP BY user_id, network_id, lower(channel), nick, timestamp
			);
			CREATE UNIQUE INDEX IF NOT EXISTS message_logs_dedup
			  ON message_logs(user_id, network_id, lower(channel), nick, timestamp)
		`); err != nil {
			return fmt.Errorf("migrate v13 (message_logs_dedup): %w", err)
		}
		if err := s.markMigrationApplied(13); err != nil {
			return fmt.Errorf("migrate v13: mark applied: %w", err)
		}
	}

	// v14: widen dedup index to include type + left(text,200) so that
	// multiple distinct messages from the same nick in the same second are
	// not incorrectly collapsed.  The v13 index only keyed on timestamp,
	// which caused three PRIVMSG lines sent within the same second to be
	// deduped to one row.  Drop the old index, dedup existing rows under the
	// new wider key, then recreate.  Same one-shot guard as v13 — this is
	// also a full-table scan.
	if applied, err := s.migrationApplied(14); err != nil {
		return err
	} else if !applied {
		if _, err := s.db.Exec(`
			DELETE FROM message_logs
			WHERE id NOT IN (
				SELECT MIN(id)
				FROM message_logs
				GROUP BY user_id, network_id, lower(channel), nick, timestamp, type, left(text, 200)
			);
			DROP INDEX IF EXISTS message_logs_dedup;
			CREATE UNIQUE INDEX IF NOT EXISTS message_logs_dedup
			  ON message_logs(user_id, network_id, lower(channel), nick, timestamp, type, left(text, 200))
		`); err != nil {
			return fmt.Errorf("migrate v14 (message_logs_dedup_v2): %w", err)
		}
		if err := s.markMigrationApplied(14); err != nil {
			return fmt.Errorf("migrate v14: mark applied: %w", err)
		}
	}

	// v15: per-user ignored nicks list (idempotent)
	if _, err := s.db.Exec(
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS sidebar_ignored TEXT NOT NULL DEFAULT '[]'`,
	); err != nil {
		return fmt.Errorf("migrate v15 (sidebar_ignored): %w", err)
	}

	// v16: store the server-assigned msgid so every history source can dedup
	// on a real identifier. The partial unique index leaves rows without a
	// msgid under the v14 content key. Idempotent and cheap: the column add
	// is metadata only and the partial index starts empty.
	if _, err := s.db.Exec(`
		ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS msgid TEXT NOT NULL DEFAULT '';
		CREATE UNIQUE INDEX IF NOT EXISTS message_logs_msgid
		  ON message_logs(user_id, network_id, msgid) WHERE msgid <> ''
	`); err != nil {
		return fmt.Errorf("migrate v16 (message_logs_msgid): %w", err)
	}

	// v17: conversation partner for direct messages, so DM history can be
	// queried by exact conversation. Best-effort one-shot backfill: user
	// traffic with no channel is attributed to the sender's nick (all that
	// older rows recorded). Server notices carry a dotted server name and are
	// left with an empty target so they stay in the status window.
	if applied, err := s.migrationApplied(17); err != nil {
		return err
	} else if !applied {
		if _, err := s.db.Exec(`
			ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS target TEXT NOT NULL DEFAULT '';
			CREATE INDEX IF NOT EXISTS message_logs_target
			  ON message_logs(user_id, network_id, target, timestamp DESC) WHERE target <> '';
			UPDATE message_logs SET target = lower(nick)
			 WHERE channel = '' AND target = '' AND type IN ('PRIVMSG','NOTICE')
			   AND nick <> '' AND position('.' in nick) = 0
		`); err != nil {
			return fmt.Errorf("migrate v17 (message_logs_target): %w", err)
		}
		if err := s.markMigrationApplied(17); err != nil {
			return fmt.Errorf("migrate v17: mark applied: %w", err)
		}
	}

	// v18: TLS and authentication options (idempotent)
	if _, err := s.db.Exec(`
		ALTER TABLE networks ADD COLUMN IF NOT EXISTS tls_insecure BOOLEAN NOT NULL DEFAULT FALSE;
		ALTER TABLE networks ADD COLUMN IF NOT EXISTS client_cert  TEXT    NOT NULL DEFAULT '';
		ALTER TABLE networks ADD COLUMN IF NOT EXISTS client_key   TEXT    NOT NULL DEFAULT '';
		ALTER TABLE networks ADD COLUMN IF NOT EXISTS require_sasl BOOLEAN NOT NULL DEFAULT FALSE;
	`); err != nil {
		return fmt.Errorf("migrate v18 (network tls/sasl options): %w", err)
	}

	// v19: per-window input history (idempotent)
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS input_history (
			id         BIGSERIAL PRIMARY KEY,
			user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			network_id TEXT NOT NULL,
			target     TEXT NOT NULL,
			text       TEXT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
		CREATE INDEX IF NOT EXISTS input_history_window
		  ON input_history(user_id, network_id, target, id DESC);
	`); err != nil {
		return fmt.Errorf("migrate v19 (input_history): %w", err)
	}

	// v20: read markers, synced across devices. Existing windows start fully
	// read, so turning this on does not flood every channel with old unread.
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS read_markers (
			user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			network_id TEXT NOT NULL,
			target     TEXT NOT NULL,
			cursor_ts  TIMESTAMPTZ NOT NULL,
			cursor_id  BIGINT NOT NULL DEFAULT 0,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, network_id, target)
		);
	`); err != nil {
		return fmt.Errorf("migrate v20 (read_markers): %w", err)
	}
	if done, err := s.migrationApplied(20); err != nil {
		return fmt.Errorf("migrate v20 check: %w", err)
	} else if !done {
		if _, err := s.db.Exec(`
			INSERT INTO read_markers (user_id, network_id, target, cursor_ts, cursor_id)
			SELECT DISTINCT user_id, network_id,
			       lower(CASE WHEN channel <> '' THEN channel ELSE target END), NOW(), ` + maxCursorID + `
			  FROM message_logs
			 WHERE type IN ('PRIVMSG','NOTICE') AND (channel <> '' OR target <> '')
			ON CONFLICT DO NOTHING`); err != nil {
			return fmt.Errorf("migrate v20 (seed read markers): %w", err)
		}
		if err := s.markMigrationApplied(20); err != nil {
			return fmt.Errorf("migrate v20 mark: %w", err)
		}
	}

	// v21: emoji reactions to messages, kept by message id.
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS reactions (
			user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			network_id TEXT NOT NULL,
			target     TEXT NOT NULL,
			msgid      TEXT NOT NULL,
			nick       TEXT NOT NULL,
			emoji      TEXT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, network_id, msgid, nick, emoji)
		);
		CREATE INDEX IF NOT EXISTS reactions_window
		  ON reactions(user_id, network_id, target, created_at DESC);
	`); err != nil {
		return fmt.Errorf("migrate v21 (reactions): %w", err)
	}

	// v22: which message a line replies to (+draft/reply), so replies and
	// threads survive a reload.
	if _, err := s.db.Exec(`
		ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS reply_to TEXT NOT NULL DEFAULT '';
		CREATE INDEX IF NOT EXISTS message_logs_reply
		  ON message_logs(user_id, network_id, reply_to) WHERE reply_to <> '';
	`); err != nil {
		return fmt.Errorf("migrate v22 (reply_to): %w", err)
	}

	// v23: edited and deleted messages (+draft/edit, REDACT). An edit replaces
	// the saved text; a deletion clears it and leaves a marker.
	if _, err := s.db.Exec(`
		ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS edited   BOOLEAN NOT NULL DEFAULT false;
		ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS redacted BOOLEAN NOT NULL DEFAULT false;
	`); err != nil {
		return fmt.Errorf("migrate v23 (edited, redacted): %w", err)
	}

	// v24: messages saved for later, optionally with a reminder.
	if _, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS saved_items (
			id          BIGSERIAL PRIMARY KEY,
			user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			network_id  TEXT NOT NULL,
			target      TEXT NOT NULL,
			msgid       TEXT NOT NULL,
			nick        TEXT NOT NULL DEFAULT '',
			text        TEXT NOT NULL DEFAULT '',
			msg_time    TIMESTAMPTZ,
			remind_at   TIMESTAMPTZ,
			reminded_at TIMESTAMPTZ,
			created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			UNIQUE (user_id, network_id, msgid)
		);
		CREATE INDEX IF NOT EXISTS saved_items_due
		  ON saved_items(remind_at) WHERE remind_at IS NOT NULL AND reminded_at IS NULL;
	`); err != nil {
		return fmt.Errorf("migrate v24 (saved_items): %w", err)
	}

	// v25: where an account signs in: "local" (password here) or "ldap"
	// (password checked by the directory, none stored).
	if _, err := s.db.Exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_source TEXT NOT NULL DEFAULT 'local'`); err != nil {
		return fmt.Errorf("migrate v25 (users.auth_source): %w", err)
	}

	// v26: ending sessions. disabled_at switches an account off (sign-in and
	// every session refused) without deleting it; sessions_valid_from rejects
	// any session issued at or before that moment; directory_checked_at is
	// when the directory last confirmed a directory account.
	for _, q := range []string{
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ`,
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_valid_from TIMESTAMPTZ`,
		`ALTER TABLE users ADD COLUMN IF NOT EXISTS directory_checked_at TIMESTAMPTZ`,
	} {
		if _, err := s.db.Exec(q); err != nil {
			return fmt.Errorf("migrate v26 (session columns): %w", err)
		}
	}

	// v27: settings an administrator changes from the admin panel (the
	// directory settings so far). One row per setting; secrets are sealed
	// before they get here.
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS app_settings (
		key        TEXT PRIMARY KEY,
		value      TEXT NOT NULL,
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_by TEXT NOT NULL DEFAULT ''
	)`); err != nil {
		return fmt.Errorf("migrate v27 (app_settings): %w", err)
	}

	// v28: browser push subscriptions, one per device. The endpoint is the
	// address of the browser's push service for that device and is unique; a
	// device that signs in as someone else takes it over. prefs is the
	// notification settings the device last sent (what to be told about, mute,
	// quiet hours), so the server can decide without the page open.
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
		id           BIGSERIAL PRIMARY KEY,
		user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		endpoint     TEXT NOT NULL UNIQUE,
		p256dh       TEXT NOT NULL,
		auth         TEXT NOT NULL,
		prefs        TEXT NOT NULL DEFAULT '{}',
		include_text BOOLEAN NOT NULL DEFAULT FALSE,
		label        TEXT NOT NULL DEFAULT '',
		failures     INTEGER NOT NULL DEFAULT 0,
		created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		last_sent_at TIMESTAMPTZ
	);
	CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id)`); err != nil {
		return fmt.Errorf("migrate v28 (push_subscriptions): %w", err)
	}

	// v29: whether KoreChat publishes this person's avatar to the IRC networks
	// they use (IRCv3 metadata). On unless they switch it off.
	if _, err := s.db.Exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS share_avatar BOOLEAN NOT NULL DEFAULT TRUE`); err != nil {
		return fmt.Errorf("migrate v29 (share_avatar): %w", err)
	}

	// v30: passkeys (WebAuthn credentials). Only the public half is kept. The
	// credential id is unique across everyone, so one credential can never sign
	// in as two people, and a person's passkeys go with their account.
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS passkeys (
		id              TEXT PRIMARY KEY,
		user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		credential_id   BYTEA NOT NULL UNIQUE,
		public_key      BYTEA NOT NULL,
		sign_count      BIGINT NOT NULL DEFAULT 0,
		aaguid          BYTEA NOT NULL DEFAULT ''::bytea,
		transports      TEXT NOT NULL DEFAULT '',
		backup_eligible BOOLEAN NOT NULL DEFAULT FALSE,
		backup_state    BOOLEAN NOT NULL DEFAULT FALSE,
		name            TEXT NOT NULL DEFAULT '',
		created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		last_used_at    TIMESTAMPTZ
	);
	CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id)`); err != nil {
		return fmt.Errorf("migrate v30 (passkeys): %w", err)
	}

	// v31: a person's notification settings, one record that follows them
	// between devices. prefs is the JSON the page keeps (levels, keywords,
	// quiet hours, ...). A person with no row here keeps using the copy each
	// device sent with its push subscription.
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS user_notify_prefs (
		user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		prefs      TEXT NOT NULL DEFAULT '{}',
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`); err != nil {
		return fmt.Errorf("migrate v31 (user_notify_prefs): %w", err)
	}

	// v32: messages written now to go out later. The bouncer sends them, so
	// they survive a restart and a closed browser. line is stored as the
	// finished text (a /me is kept as action=true), never as a slash command.
	// status: waiting, sending, sent, missed (the server was down at the due
	// time and the person chose to be asked), failed (could not send in time),
	// dropped (held for the other person, who never came back).
	if _, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS scheduled_messages (
		id          BIGSERIAL PRIMARY KEY,
		user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		network_id  TEXT NOT NULL,
		target      TEXT NOT NULL,
		text        TEXT NOT NULL,
		action      BOOLEAN NOT NULL DEFAULT FALSE,
		due_at      TIMESTAMPTZ NOT NULL,
		tz          TEXT NOT NULL DEFAULT '',
		when_back   BOOLEAN NOT NULL DEFAULT FALSE,
		latest_at   TIMESTAMPTZ,
		on_latest   TEXT NOT NULL DEFAULT 'send',
		status      TEXT NOT NULL DEFAULT 'waiting',
		note        TEXT NOT NULL DEFAULT '',
		attempts    INTEGER NOT NULL DEFAULT 0,
		retry_at    TIMESTAMPTZ,
		created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		finished_at TIMESTAMPTZ
	);
	CREATE INDEX IF NOT EXISTS scheduled_messages_user ON scheduled_messages (user_id, status);
	CREATE INDEX IF NOT EXISTS scheduled_messages_due ON scheduled_messages (status, due_at);
	CREATE TABLE IF NOT EXISTS schedule_settings (
		user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		late_policy TEXT NOT NULL DEFAULT 'flag'
	)`); err != nil {
		return fmt.Errorf("migrate v32 (scheduled_messages): %w", err)
	}

	log.Printf("store: migrations OK")
	return nil
}

// migrationApplied reports whether a one-shot migration has already run.
func (s *DB) migrationApplied(version int) (bool, error) {
	var exists bool
	err := s.db.QueryRow(
		`SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1)`, version,
	).Scan(&exists)
	return exists, err
}

// markMigrationApplied records that a one-shot migration has completed.
func (s *DB) markMigrationApplied(version int) error {
	_, err := s.db.Exec(
		`INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING`, version,
	)
	return err
}

// ─── Setup check ─────────────────────────────────────────────────────────────

// NeedsSetup returns true if no users exist yet.
func (s *DB) NeedsSetup() (bool, error) {
	var count int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&count)
	if err != nil {
		return false, err
	}
	return count == 0, nil
}

// ─── Users ────────────────────────────────────────────────────────────────────

// CreateUser inserts a new user and returns it with the generated ID.
func (s *DB) CreateUser(u *users.User) (*users.User, error) {
	u.ID = newID("usr")
	now := time.Now()
	u.CreatedAt = now
	u.UpdatedAt = now
	if u.DisplayName == "" {
		u.DisplayName = u.Username
	}
	if u.Role == "" {
		u.Role = users.RoleUser
	}
	if u.AuthSource == "" {
		u.AuthSource = users.SourceLocal
	}

	_, err := s.db.Exec(
		`INSERT INTO users (id, username, password_hash, display_name, theme, sidebar_collapsed, sidebar_network_order, sidebar_starred, sidebar_muted, role, created_at, updated_at, auth_source)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
		u.ID, u.Username, u.PasswordHash, u.DisplayName, u.Theme, u.SidebarCollapsed, u.SidebarNetworkOrder, u.SidebarStarred, u.SidebarMuted, u.Role, u.CreatedAt, u.UpdatedAt, u.AuthSource,
	)
	if err != nil {
		return nil, fmt.Errorf("create user: %w", err)
	}
	return u, nil
}

// GetUserByID fetches a user by primary key.
func (s *DB) GetUserByID(id string) (*users.User, error) {
	return s.scanUser(s.db.QueryRow(
		`SELECT id, username, password_hash, display_name, avatar_url, theme, sidebar_collapsed, sidebar_network_order, sidebar_starred, sidebar_muted, sidebar_ignored, default_channels, role, created_at, updated_at, auth_source
		 FROM users WHERE id = $1`, id,
	))
}

// GetUserByUsername fetches a user by username (case-insensitive).
func (s *DB) GetUserByUsername(username string) (*users.User, error) {
	return s.scanUser(s.db.QueryRow(
		`SELECT id, username, password_hash, display_name, avatar_url, theme, sidebar_collapsed, sidebar_network_order, sidebar_starred, sidebar_muted, sidebar_ignored, default_channels, role, created_at, updated_at, auth_source
		 FROM users WHERE LOWER(username) = LOWER($1)`, username,
	))
}

// GetUserByIRCNick finds a user whose configured IRC nick matches the given nick
// (case-insensitive). This resolves IRC nicks → KoreChat user avatars.
func (s *DB) GetUserByIRCNick(ircNick string) (*users.User, error) {
	return s.scanUser(s.db.QueryRow(
		`SELECT u.id, u.username, u.password_hash, u.display_name, u.avatar_url, u.theme, u.sidebar_collapsed, u.sidebar_network_order, u.sidebar_starred, u.sidebar_muted, u.sidebar_ignored, u.default_channels, u.role, u.created_at, u.updated_at, u.auth_source
		 FROM users u
		 JOIN networks n ON n.user_id = u.id
		 WHERE LOWER(n.nick) = LOWER($1)
		 LIMIT 1`, ircNick,
	))
}

// ListUsers returns all users, ordered by created_at.
func (s *DB) ListUsers() ([]*users.User, error) {
	rows, err := s.db.Query(
		`SELECT id, username, password_hash, display_name, avatar_url, theme, sidebar_collapsed, sidebar_network_order, sidebar_starred, sidebar_muted, sidebar_ignored, default_channels, role, created_at, updated_at, auth_source
		 FROM users ORDER BY created_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []*users.User
	for rows.Next() {
		u, err := s.scanUserRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// UpdateUser updates mutable user fields.
func (s *DB) UpdateUser(id string, patch *users.User) (*users.User, error) {
	u, err := s.GetUserByID(id)
	if err != nil {
		return nil, err
	}
	if patch.DisplayName != "" {
		u.DisplayName = patch.DisplayName
	}
	if patch.Role != "" {
		u.Role = patch.Role
	}
	if patch.PasswordHash != "" {
		u.PasswordHash = patch.PasswordHash
	}
	if patch.Theme != "" {
		u.Theme = patch.Theme
	}
	if patch.SidebarCollapsed != "" {
		u.SidebarCollapsed = patch.SidebarCollapsed
	}
	if patch.SidebarNetworkOrder != "" {
		u.SidebarNetworkOrder = patch.SidebarNetworkOrder
	}
	if patch.SidebarStarred != "" {
		u.SidebarStarred = patch.SidebarStarred
	}
	if patch.SidebarMuted != "" {
		u.SidebarMuted = patch.SidebarMuted
	}
	if patch.SidebarIgnored != "" {
		u.SidebarIgnored = patch.SidebarIgnored
	}
	if patch.DefaultChannels != "" {
		u.DefaultChannels = patch.DefaultChannels
	}
	u.UpdatedAt = time.Now()
	_, err = s.db.Exec(
		`UPDATE users SET display_name=$1, role=$2, password_hash=$3, theme=$4, sidebar_collapsed=$5, sidebar_network_order=$6, sidebar_starred=$7, sidebar_muted=$8, sidebar_ignored=$9, default_channels=$10, updated_at=$11 WHERE id=$12`,
		u.DisplayName, u.Role, u.PasswordHash, u.Theme, u.SidebarCollapsed, u.SidebarNetworkOrder, u.SidebarStarred, u.SidebarMuted, u.SidebarIgnored, u.DefaultChannels, u.UpdatedAt, u.ID,
	)
	if err != nil {
		return nil, err
	}
	return u, nil
}

// SetAvatarURL updates only the avatar_url for a user.
func (s *DB) SetAvatarURL(userID, avatarURL string) (*users.User, error) {
	_, err := s.db.Exec(
		`UPDATE users SET avatar_url=$1, updated_at=NOW() WHERE id=$2`,
		avatarURL, userID,
	)
	if err != nil {
		return nil, err
	}
	return s.GetUserByID(userID)
}

// DeleteUser removes a user and cascades to their networks.
func (s *DB) DeleteUser(id string) error {
	res, err := s.db.Exec(`DELETE FROM users WHERE id = $1`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errors.New("user not found")
	}
	return nil
}

// AdminCount returns the number of admin-role users.
func (s *DB) AdminCount() (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&n)
	return n, err
}

// ─── Networks ─────────────────────────────────────────────────────────────────

// CreateNetwork inserts a new network record for a user.
func (s *DB) CreateNetwork(userID string, n *networks.Network) (*networks.Network, error) {
	n.ID = newID("net")
	n.UserID = userID
	now := time.Now()
	n.CreatedAt = now
	n.UpdatedAt = now
	if n.Port == 0 {
		n.Port = 6667
	}
	if n.Username == "" {
		n.Username = n.Nick
	}
	if n.Realname == "" {
		n.Realname = n.Nick
	}
	if n.AltNick == "" {
		n.AltNick = n.Nick + "_"
	}

	_, err := s.db.Exec(
		`INSERT INTO networks
		 (id, user_id, name, host, port, tls, password, nick, alt_nick, username, realname, auto_join,
		  sasl_mechanism, sasl_username, sasl_password, on_connect, created_at, updated_at,
		  tls_insecure, client_cert, client_key, require_sasl)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
		n.ID, userID, n.Name, n.Host, n.Port, n.TLS, n.Password,
		n.Nick, n.AltNick, n.Username, n.Realname,
		autoJoinToDB(n.AutoJoin),
		n.SASLMechanism, n.SASLUsername, n.SASLPassword,
		autoJoinToDB(n.OnConnect),
		n.CreatedAt, n.UpdatedAt,
		n.TLSInsecure, n.ClientCert, n.ClientKey, n.RequireSASL,
	)
	if err != nil {
		return nil, fmt.Errorf("create network: %w", err)
	}
	return n, nil
}

// GetNetwork fetches a network by ID, verifying it belongs to userID.
func (s *DB) GetNetwork(userID, networkID string) (*networks.Network, error) {
	n, err := s.scanNetwork(s.db.QueryRow(
		`SELECT id, name, host, port, tls, password, nick, alt_nick, username, realname, auto_join, sasl_mechanism, sasl_username, sasl_password, on_connect, joined_chans, created_at, updated_at, tls_insecure, client_cert, client_key, require_sasl
		 FROM networks WHERE id=$1 AND user_id=$2`,
		networkID, userID,
	))
	if err != nil {
		return nil, err
	}
	// The SELECT omits user_id, so set the owner here. The bouncer logs and
	// queries replay history only for networks with an owner, and this record
	// is what the API hands to the manager when a network is edited or
	// reconnected.
	n.UserID = userID
	return n, nil
}

// ListNetworks returns all networks for a user.
func (s *DB) ListNetworks(userID string) ([]*networks.Network, error) {
	rows, err := s.db.Query(
		`SELECT id, name, host, port, tls, password, nick, alt_nick, username, realname, auto_join, sasl_mechanism, sasl_username, sasl_password, on_connect, joined_chans, created_at, updated_at, tls_insecure, client_cert, client_key, require_sasl
		 FROM networks WHERE user_id=$1 ORDER BY created_at ASC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []*networks.Network
	for rows.Next() {
		n, err := s.scanNetworkRow(rows)
		if err != nil {
			return nil, err
		}
		n.UserID = userID
		out = append(out, n)
	}
	return out, rows.Err()
}

// ListAllNetworks returns every network in the DB (for BNC startup).
func (s *DB) ListAllNetworks() ([]*networks.Network, error) {
	rows, err := s.db.Query(
		`SELECT id, user_id, name, host, port, tls, password, nick, alt_nick, username, realname, auto_join, sasl_mechanism, sasl_username, sasl_password, on_connect, joined_chans, created_at, updated_at, tls_insecure, client_cert, client_key, require_sasl
		 FROM networks ORDER BY created_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []*networks.Network
	for rows.Next() {
		n, err := s.scanNetworkRowWithUserID(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// UpdateNetwork updates mutable fields of a network.
func (s *DB) UpdateNetwork(userID, networkID string, patch *networks.Network) (*networks.Network, error) {
	n, err := s.GetNetwork(userID, networkID)
	if err != nil {
		return nil, err
	}
	if patch.Name != "" {
		n.Name = patch.Name
	}
	if patch.Host != "" {
		n.Host = patch.Host
	}
	if patch.Port != 0 {
		n.Port = patch.Port
	}
	if patch.Nick != "" {
		n.Nick = patch.Nick
	}
	if patch.AltNick != "" {
		n.AltNick = patch.AltNick
	}
	if patch.Username != "" {
		n.Username = patch.Username
	}
	if patch.Realname != "" {
		n.Realname = patch.Realname
	}
	if patch.Password != "" {
		n.Password = patch.Password
	}
	if len(patch.AutoJoin) > 0 {
		n.AutoJoin = patch.AutoJoin
	}
	n.TLS = patch.TLS
	n.OnConnect = patch.OnConnect // always overwrite (empty = clear all)
	n.SASLMechanism = patch.SASLMechanism
	if patch.SASLUsername != "" {
		n.SASLUsername = patch.SASLUsername
	}
	if patch.SASLPassword != "" {
		n.SASLPassword = patch.SASLPassword
	}
	n.TLSInsecure = patch.TLSInsecure
	n.RequireSASL = patch.RequireSASL
	// The key is never sent back to the client, so an update that carries no
	// certificate keeps the stored pair; it is replaced only when a new pair
	// arrives and removed only on request.
	if patch.ClearClientCert {
		n.ClientCert, n.ClientKey = "", ""
	} else if patch.ClientCert != "" || patch.ClientKey != "" {
		n.ClientCert, n.ClientKey = patch.ClientCert, patch.ClientKey
	}
	n.HasClientCert = n.ClientCert != "" && n.ClientKey != ""
	if err := n.ValidateAuth(); err != nil {
		return nil, &networks.InvalidError{Msg: err.Error()}
	}
	n.UpdatedAt = time.Now()

	_, err = s.db.Exec(
		`UPDATE networks SET name=$1, host=$2, port=$3, tls=$4, password=$5,
		 nick=$6, alt_nick=$7, username=$8, realname=$9, auto_join=$10,
		 sasl_mechanism=$11, sasl_username=$12, sasl_password=$13, on_connect=$14, updated_at=$15,
		 tls_insecure=$16, client_cert=$17, client_key=$18, require_sasl=$19
		 WHERE id=$20 AND user_id=$21`,
		n.Name, n.Host, n.Port, n.TLS, n.Password,
		n.Nick, n.AltNick, n.Username, n.Realname,
		autoJoinToDB(n.AutoJoin),
		n.SASLMechanism, n.SASLUsername, n.SASLPassword,
		autoJoinToDB(n.OnConnect),
		n.UpdatedAt,
		n.TLSInsecure, n.ClientCert, n.ClientKey, n.RequireSASL,
		n.ID, userID,
	)
	if err != nil {
		return nil, err
	}
	return n, nil
}

// DeleteNetwork removes a network record.
func (s *DB) DeleteNetwork(userID, networkID string) error {
	res, err := s.db.Exec(`DELETE FROM networks WHERE id=$1 AND user_id=$2`, networkID, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errors.New("network not found")
	}
	// The history has no foreign key to networks, so remove it here.
	if _, err := s.db.Exec(`DELETE FROM input_history WHERE user_id=$1 AND network_id=$2`, userID, networkID); err != nil {
		log.Printf("store: delete input history for network %s: %v", networkID, err)
	}
	if _, err := s.db.Exec(`DELETE FROM reactions WHERE user_id=$1 AND network_id=$2`, userID, networkID); err != nil {
		return err
	}
	if _, err := s.db.Exec(`DELETE FROM saved_items WHERE user_id=$1 AND network_id=$2`, userID, networkID); err != nil {
		return err
	}
	if _, err := s.db.Exec(`DELETE FROM read_markers WHERE user_id=$1 AND network_id=$2`, userID, networkID); err != nil {
		log.Printf("store: delete read markers for network %s: %v", networkID, err)
	}
	return nil
}

// ─── Scan helpers ─────────────────────────────────────────────────────────────

type scannable interface {
	Scan(dest ...interface{}) error
}

func (s *DB) scanUser(row scannable) (*users.User, error) {
	u := &users.User{}
	err := row.Scan(&u.ID, &u.Username, &u.PasswordHash, &u.DisplayName, &u.AvatarURL, &u.Theme, &u.SidebarCollapsed, &u.SidebarNetworkOrder, &u.SidebarStarred, &u.SidebarMuted, &u.SidebarIgnored, &u.DefaultChannels, &u.Role, &u.CreatedAt, &u.UpdatedAt, &u.AuthSource)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("user not found")
	}
	return u, err
}

func (s *DB) scanUserRow(rows *sql.Rows) (*users.User, error) {
	u := &users.User{}
	err := rows.Scan(&u.ID, &u.Username, &u.PasswordHash, &u.DisplayName, &u.AvatarURL, &u.Theme, &u.SidebarCollapsed, &u.SidebarNetworkOrder, &u.SidebarStarred, &u.SidebarMuted, &u.SidebarIgnored, &u.DefaultChannels, &u.Role, &u.CreatedAt, &u.UpdatedAt, &u.AuthSource)
	return u, err
}

func (s *DB) scanNetwork(row scannable) (*networks.Network, error) {
	n := &networks.Network{}
	var autoJoin, onConnect, joinedChans []string
	err := row.Scan(
		&n.ID, &n.Name, &n.Host, &n.Port, &n.TLS, &n.Password,
		&n.Nick, &n.AltNick, &n.Username, &n.Realname,
		pqArray(&autoJoin),
		&n.SASLMechanism, &n.SASLUsername, &n.SASLPassword,
		pqArray(&onConnect),
		pqArray(&joinedChans),
		&n.CreatedAt, &n.UpdatedAt,
		&n.TLSInsecure, &n.ClientCert, &n.ClientKey, &n.RequireSASL,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("network not found")
	}
	if err != nil {
		return nil, err
	}
	n.AutoJoin = autoJoin
	n.OnConnect = onConnect
	n.JoinedChans = joinedChans
	n.HasClientCert = n.ClientCert != "" && n.ClientKey != ""
	n.Status = networks.StatusDisconnected
	return n, nil
}

func (s *DB) scanNetworkRow(rows *sql.Rows) (*networks.Network, error) {
	n := &networks.Network{}
	var autoJoin, onConnect, joinedChans []string
	err := rows.Scan(
		&n.ID, &n.Name, &n.Host, &n.Port, &n.TLS, &n.Password,
		&n.Nick, &n.AltNick, &n.Username, &n.Realname,
		pqArray(&autoJoin),
		&n.SASLMechanism, &n.SASLUsername, &n.SASLPassword,
		pqArray(&onConnect),
		pqArray(&joinedChans),
		&n.CreatedAt, &n.UpdatedAt,
		&n.TLSInsecure, &n.ClientCert, &n.ClientKey, &n.RequireSASL,
	)
	if err != nil {
		return nil, err
	}
	n.AutoJoin = autoJoin
	n.OnConnect = onConnect
	n.JoinedChans = joinedChans
	n.HasClientCert = n.ClientCert != "" && n.ClientKey != ""
	n.Status = networks.StatusDisconnected
	return n, nil
}

func (s *DB) scanNetworkRowWithUserID(rows *sql.Rows) (*networks.Network, error) {
	n := &networks.Network{}
	var autoJoin, onConnect, joinedChans []string
	err := rows.Scan(
		&n.ID, &n.UserID, &n.Name, &n.Host, &n.Port, &n.TLS, &n.Password,
		&n.Nick, &n.AltNick, &n.Username, &n.Realname,
		pqArray(&autoJoin),
		&n.SASLMechanism, &n.SASLUsername, &n.SASLPassword,
		pqArray(&onConnect),
		pqArray(&joinedChans),
		&n.CreatedAt, &n.UpdatedAt,
		&n.TLSInsecure, &n.ClientCert, &n.ClientKey, &n.RequireSASL,
	)
	if err != nil {
		return nil, err
	}
	n.AutoJoin = autoJoin
	n.OnConnect = onConnect
	n.JoinedChans = joinedChans
	n.HasClientCert = n.ClientCert != "" && n.ClientKey != ""
	n.Status = networks.StatusDisconnected
	return n, nil
}

// SetJoinedChannels persists the BNC-tracked channel list for a network.
// Called by the BNC after every JOIN or PART/KICK so channels survive restarts.
func (s *DB) SetJoinedChannels(networkID string, chans []string) error {
	_, err := s.db.Exec(
		`UPDATE networks SET joined_chans=$1 WHERE id=$2`,
		autoJoinToDB(chans), networkID,
	)
	return err
}

// ─── Uploads ──────────────────────────────────────────────────────────────────

// Upload represents a user-uploaded file tracked in the database.
type Upload struct {
	Filename   string
	UploadType string // "photo" or "snippet"
	UploadedAt time.Time
}

// InsertUpload records a newly uploaded file for a user.
func (s *DB) InsertUpload(userID, filename, uploadType string) error {
	_, err := s.db.Exec(
		`INSERT INTO user_uploads (user_id, filename, upload_type) VALUES ($1, $2, $3)`,
		userID, filename, uploadType,
	)
	return err
}

// GetUploadsByUser returns all tracked uploads for a user.
func (s *DB) GetUploadsByUser(userID string) ([]Upload, error) {
	rows, err := s.db.Query(
		`SELECT filename, upload_type, uploaded_at FROM user_uploads WHERE user_id=$1 ORDER BY uploaded_at ASC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Upload
	for rows.Next() {
		var u Upload
		if err := rows.Scan(&u.Filename, &u.UploadType, &u.UploadedAt); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// ─── Utilities ────────────────────────────────────────────────────────────────

func newID(prefix string) string {
	return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
}

// autoJoinToDB converts a string slice to a Postgres array literal.
// Returning a plain string avoids driver.Valuer type-conversion issues —
// Postgres casts text → text[] automatically.
func autoJoinToDB(chans []string) string {
	if len(chans) == 0 {
		return "{}"
	}
	out := "{"
	for i, s := range chans {
		if i > 0 {
			out += ","
		}
		out += `"` + escapePostgresString(s) + `"`
	}
	return out + "}"
}

// pqArray returns an sql.Scanner for a Postgres text[] column.
func pqArray(dest *[]string) interface{} {
	return &pgStringArray{dest}
}

// pgStringArray implements sql.Scanner for text[] columns.
type pgStringArray struct{ v *[]string }

func (a *pgStringArray) Scan(src interface{}) error {
	if src == nil {
		*a.v = nil
		return nil
	}
	var s string
	switch v := src.(type) {
	case string:
		s = v
	case []byte:
		s = string(v)
	default:
		return fmt.Errorf("pgStringArray: unexpected type %T", src)
	}
	*a.v = parsePostgresArray(s)
	return nil
}

func escapePostgresString(s string) string {
	result := ""
	for _, c := range s {
		if c == '"' || c == '\\' {
			result += "\\"
		}
		result += string(c)
	}
	return result
}

// parsePostgresArray parses a Postgres array literal like {a,b,c} or {"a","b c"}.
func parsePostgresArray(s string) []string {
	if s == "{}" || s == "" {
		return nil
	}
	s = s[1 : len(s)-1] // strip { }
	var result []string
	var cur string
	inQuote := false
	escaped := false
	for _, c := range s {
		if escaped {
			cur += string(c)
			escaped = false
			continue
		}
		if c == '\\' {
			escaped = true
			continue
		}
		if c == '"' {
			inQuote = !inQuote
			continue
		}
		if c == ',' && !inQuote {
			result = append(result, cur)
			cur = ""
			continue
		}
		cur += string(c)
	}
	if cur != "" || len(result) > 0 {
		result = append(result, cur)
	}
	return result
}
