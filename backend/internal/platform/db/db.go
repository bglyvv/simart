// Package db opens the shared Postgres (Neon) connection pool.
//
// During the migration the schema is still owned by the .NET backend's EF
// Core migrations (backend/src/SimartBackend.Infrastructure/Persistence/
// Migrations); the Go services read and write the same tables and never
// change the schema themselves.
package db

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Open connects and pings. maxConns stays small: several services share one
// Neon database and its connection limit.
func Open(ctx context.Context, url string, maxConns int32) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	cfg.MaxConns = maxConns
	cfg.MaxConnIdleTime = 5 * time.Minute
	// One round trip per statement, like Npgsql. pgx's default prepares each
	// new statement on each connection first (an extra round trip), and with
	// low traffic connections idle out before that cache pays off.
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
	// Scan timestamptz as UTC (pgx defaults to the machine's local zone), so
	// JSON times look the same whichever host a service runs on.
	cfg.AfterConnect = func(_ context.Context, conn *pgx.Conn) error {
		tm := conn.TypeMap()
		tm.RegisterType(&pgtype.Type{
			Name: "timestamptz", OID: pgtype.TimestamptzOID,
			Codec: &pgtype.TimestamptzCodec{ScanLocation: time.UTC},
		})
		// Exec mode doesn't ask the server for parameter types, so name them
		// for Go types pgx can't infer on its own (uuid lists in "= ANY($1)").
		tm.RegisterDefaultPgType(uuid.UUID{}, "uuid")
		tm.RegisterDefaultPgType([]uuid.UUID{}, "_uuid")
		return nil
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	pingCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return pool, nil
}

// InTx runs fn in a transaction, committing on success.
func InTx(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op after commit
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
