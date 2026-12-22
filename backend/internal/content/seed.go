package content

import (
	"context"
	"embed"

	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/seed"
)

// The playlists and videos as they are in the live database, as JSON lines,
// soft-deleted ones included (still deleted). Exported on 2026-12-22, with
// deleted_by cleared: it points at an admin row a new database doesn't have.
//
//go:embed seed/*.jsonl
var seedFiles embed.FS

// SeedLibrary inserts the playlists and videos only when the playlists table
// has no rows at all (deleted ones count), so an admin's changes are never
// undone. Rows that already exist are skipped. Reports whether it seeded.
func (s *Service) SeedLibrary(ctx context.Context) (bool, error) {
	seeded := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		empty, err := seed.Empty(ctx, tx, "playlists")
		if err != nil || !empty {
			return err
		}
		for _, table := range []string{"playlists", "videos"} {
			data, err := seedFiles.ReadFile("seed/" + table + ".jsonl")
			if err != nil {
				return err
			}
			if _, err := seed.Rows(ctx, tx, table, data); err != nil {
				return err
			}
		}
		seeded = true
		return nil
	})
	return seeded, err
}
