// Package baseline holds the schema the removed .NET backend created (its
// EF Core migrations), so the Go backend can start on an empty database. It
// runs before every service's own migrations; on a database that already has
// these tables it's only recorded as applied. See "Empty database: baseline
// and seed data" in backend/README.md.
package baseline

import (
	"context"
	"embed"

	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/migrate"
)

//go:embed migrations/*.sql
var Migrations embed.FS

// Service is the name the baseline is recorded under in schema_migrations.
const Service = "baseline"

// Sentinel is a .NET-era table: when it exists, the database already has
// the baseline schema.
const Sentinel = "public.families"

// Apply creates the baseline schema on an empty database, or records it as
// applied on one that already has it.
func Apply(ctx context.Context, pool *pgxpool.Pool) error {
	return migrate.ApplyBaseline(ctx, pool, Service, Migrations, "migrations", Sentinel)
}
