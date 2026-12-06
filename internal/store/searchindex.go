package store

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"time"
)

// SearchIndexName is the trigram index that makes searching message text fast.
const SearchIndexName = "message_logs_text_trgm"

// EnsureSearchIndex makes sure message text can be searched quickly.
//
// Search is a substring match (text ILIKE '%word%'), which an ordinary index
// cannot help with, so every search read every message the person has ever
// logged. A trigram index (pg_trgm) answers the same question, with the same
// results, without reading them all.
//
// Building it on a large table takes a while, so this is not part of start
// up: the server starts at once and calls this in the background. It builds
// the index CONCURRENTLY, which does not block logging or searching while it
// runs, and searches use it as soon as it is ready. If anything stops it (no
// permission to add the extension, the server stopping) searches simply stay
// as slow as before, and the next start tries again.
func (s *DB) EnsureSearchIndex(ctx context.Context) error {
	// A dedicated connection: building an index is not something to share a
	// pooled connection's session settings with.
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, `CREATE EXTENSION IF NOT EXISTS pg_trgm`); err != nil {
		return fmt.Errorf("search index: the pg_trgm extension is not available (%w); searches work but are slow on large histories", err)
	}

	var valid sql.NullBool
	err = conn.QueryRowContext(ctx, `SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
		WHERE c.relname = $1 AND i.indrelid = 'message_logs'::regclass`, SearchIndexName).Scan(&valid)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if valid.Valid && valid.Bool {
		return nil // already there
	}
	if valid.Valid {
		// A build that was cut off leaves an unusable index behind.
		log.Printf("search index: removing an unfinished build")
		if _, err := conn.ExecContext(ctx, `DROP INDEX CONCURRENTLY IF EXISTS `+SearchIndexName); err != nil {
			return err
		}
	}

	log.Printf("search index: building in the background; searching and logging keep working meanwhile")
	start := time.Now()
	// No limit on this session, and room to sort in memory.
	if _, err := conn.ExecContext(ctx, `SET statement_timeout = 0`); err != nil {
		return err
	}
	_, _ = conn.ExecContext(ctx, `SET maintenance_work_mem = '256MB'`)
	defer func() {
		_, _ = conn.ExecContext(context.Background(), `RESET statement_timeout`)
		_, _ = conn.ExecContext(context.Background(), `RESET maintenance_work_mem`)
	}()
	if _, err := conn.ExecContext(ctx, `CREATE INDEX CONCURRENTLY IF NOT EXISTS `+SearchIndexName+
		` ON message_logs USING gin (text gin_trgm_ops)`); err != nil {
		return fmt.Errorf("search index: build failed: %w", err)
	}
	log.Printf("search index: ready after %s", time.Since(start).Round(time.Second))
	return nil
}

// HasSearchIndex reports whether the trigram index exists and is usable.
func (s *DB) HasSearchIndex() bool {
	var ok bool
	err := s.db.QueryRow(`SELECT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
		WHERE c.relname = $1 AND i.indisvalid)`, SearchIndexName).Scan(&ok)
	return err == nil && ok
}
