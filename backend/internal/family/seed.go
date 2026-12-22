package family

import (
	"context"
	"embed"

	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/seed"
)

// The reward and game catalogs (and the demo donation campaigns) as they are
// in the live database, as JSON lines. Exported on 2026-12-22, with
// partner_id cleared: partner accounts aren't seed data, so a new database
// has none to link to (a reward without a partner simply issues no voucher).
//
//go:embed seed/*.jsonl
var seedFiles embed.FS

// SeedCatalogs fills the reward and game catalogs on a new database, and the
// donation campaigns too when withCampaigns is set (SEED_DEMO_CAMPAIGNS) —
// each only when its table has no rows at all (deleted ones count), so an
// admin's changes are never undone. The habit catalog isn't here: the family
// migrations (0003–0006) build it.
func (s *Service) SeedCatalogs(ctx context.Context, withCampaigns bool) (seeded []string, err error) {
	tables := []string{"rewards", "games"}
	if withCampaigns {
		tables = append(tables, "donation_campaigns")
	}
	for _, table := range tables {
		data, err := seedFiles.ReadFile("seed/" + table + ".jsonl")
		if err != nil {
			return seeded, err
		}
		var n int64
		if err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
			empty, err := seed.Empty(ctx, tx, table)
			if err != nil || !empty {
				return err
			}
			n, err = seed.Rows(ctx, tx, table, data)
			return err
		}); err != nil {
			return seeded, err
		}
		if n > 0 {
			seeded = append(seeded, table)
		}
	}
	return seeded, nil
}
