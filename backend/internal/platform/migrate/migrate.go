// Package migrate applies a service's SQL migrations at startup.
//
// Each service embeds its own files (e.g. //go:embed migrations/*.sql) and
// calls Apply with its name. Files run in name order (0001_x.sql, 0002_y.sql,
// ...), each in one transaction, and are recorded in schema_migrations so they
// run once. A transaction-scoped advisory lock makes concurrent starts safe:
// the second process waits, then sees the file as applied.
//
// The tables that existed before this package (created by the removed .NET
// backend's EF Core migrations) come from the baseline set
// (internal/platform/baseline), applied with ApplyBaseline before any
// service's own migrations. On a database the .NET backend created, the
// baseline is only recorded as applied, never run.
package migrate

import (
	"context"
	"fmt"
	"io/fs"
	"log/slog"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/db"
)

// File is one migration: its version (the file name without .sql) and SQL.
type File struct {
	Version string
	SQL     string
}

// Load reads every *.sql file in dir of fsys, sorted by name.
func Load(fsys fs.FS, dir string) ([]File, error) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, err
	}
	var files []File
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		b, err := fs.ReadFile(fsys, path.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		files = append(files, File{Version: strings.TrimSuffix(e.Name(), ".sql"), SQL: string(b)})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Version < files[j].Version })
	return files, nil
}

// Pending returns the files whose versions are not in applied, in order.
func Pending(files []File, applied map[string]bool) []File {
	var out []File
	for _, f := range files {
		if !applied[f.Version] {
			out = append(out, f)
		}
	}
	return out
}

const createTable = `CREATE TABLE IF NOT EXISTS schema_migrations (
	service    text        NOT NULL,
	version    text        NOT NULL,
	applied_at timestamptz NOT NULL,
	PRIMARY KEY (service, version)
)`

// Apply runs the service's pending migrations from dir in fsys.
func Apply(ctx context.Context, pool *pgxpool.Pool, service string, fsys fs.FS, dir string) error {
	return apply(ctx, pool, service, fsys, dir, "")
}

// ApplyBaseline is Apply for a set that recreates tables which may already
// exist: when none of the set is recorded yet and sentinelTable (e.g.
// "public.families") is already there, every file is recorded as applied
// without running it. On an empty database the files run as usual, and once
// the set is recorded, new files in it run normally.
func ApplyBaseline(ctx context.Context, pool *pgxpool.Pool, service string, fsys fs.FS, dir, sentinelTable string) error {
	return apply(ctx, pool, service, fsys, dir, sentinelTable)
}

func apply(ctx context.Context, pool *pgxpool.Pool, service string, fsys fs.FS, dir, sentinelTable string) error {
	files, err := Load(fsys, dir)
	if err != nil {
		return fmt.Errorf("load %s migrations: %w", service, err)
	}
	if len(files) == 0 {
		return nil
	}
	if _, err := pool.Exec(ctx, createTable); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}
	applied, err := appliedVersions(ctx, pool, service)
	if err != nil {
		return err
	}
	// A baseline set that was never recorded, on a database that already has
	// its tables, is recorded without running (decided once, for every file).
	skip := false
	if sentinelTable != "" && len(applied) == 0 {
		if err := pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, sentinelTable).Scan(&skip); err != nil {
			return fmt.Errorf("check %s: %w", sentinelTable, err)
		}
	}
	// Each pending file is checked again under the lock below, in case another
	// process applied it in the meantime.
	for _, f := range Pending(files, applied) {
		err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
			// One lock for every service's migrations: they're rare and short.
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('schema_migrations', 0))`); err != nil {
				return err
			}
			var done bool
			if err := tx.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE service = $1 AND version = $2)`,
				service, f.Version).Scan(&done); err != nil {
				return err
			}
			if done {
				return nil
			}
			if skip {
				slog.Info("existing database: marking migration applied without running it",
					"service", service, "version", f.Version, "found", sentinelTable)
			} else if _, err := tx.Exec(ctx, f.SQL); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`INSERT INTO schema_migrations (service, version, applied_at) VALUES ($1, $2, $3)`,
				service, f.Version, time.Now().UTC()); err != nil {
				return err
			}
			if !skip {
				slog.Info("applied migration", "service", service, "version", f.Version)
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("migration %s/%s: %w", service, f.Version, err)
		}
	}
	return nil
}

func appliedVersions(ctx context.Context, pool *pgxpool.Pool, service string) (map[string]bool, error) {
	rows, err := pool.Query(ctx, `SELECT version FROM schema_migrations WHERE service = $1`, service)
	if err != nil {
		return nil, err
	}
	versions, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	applied := make(map[string]bool, len(versions))
	for _, v := range versions {
		applied[v] = true
	}
	return applied, nil
}
