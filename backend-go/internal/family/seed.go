package family

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
)

// SeedCatalogs fills the reward, game and donation-campaign catalogs on a
// fresh database — each only when its table is empty, the same rows the .NET
// backend seeds. Linking rewards/campaigns to partner accounts stays with the
// .NET seed until the partners service exists (it needs the partners table).
func (s *Service) SeedCatalogs(ctx context.Context) (seeded []string, err error) {
	type catalog struct {
		table string
		fill  func(pgx.Tx) error
	}
	catalogs := []catalog{
		{"rewards", func(tx pgx.Tx) error {
			for _, r := range []struct {
				title, desc, icon string
				cost              int
			}{
				{"Libra Kitab Mağazası", "10 AZN-lik kitab endirimi", "books", 400},
				{"Bambini Dondurma", "1 pulsuz uşaq dondurması", "ice-cream", 250},
				{"Genclik Parkı", "2 nəfərlik giriş bileti", "ticket", 900},
				{"ToyWorld Mağazası", "15 AZN-lik hədiyyə kartı", "gift", 600},
			} {
				if _, err := tx.Exec(ctx,
					`INSERT INTO rewards (id, title, description, cost_xp, icon, is_deleted) VALUES ($1,$2,$3,$4,$5,false)`,
					uuid.New(), r.title, r.desc, r.cost, r.icon); err != nil {
					return err
				}
			}
			return nil
		}},
		{"games", func(tx pgx.Tx) error {
			for _, g := range [][4]string{
				{"memory", "Memory Match", "cards", "memory"},
				{"tangram", "Tangram", "triangle", "creativity"},
				{"sudoku", "Sudoku for Kids", "grid", "logic"},
				{"sequence", "Puzzle Logic", "link", "logic"},
				{"colors", "Rənglərin Sehri", "palette", "attention"},
				{"words", "Söz Tapmacası", "text", "reaction"},
			} {
				if _, err := tx.Exec(ctx,
					`INSERT INTO games (id, slug, title, icon, axis, is_deleted) VALUES ($1,$2,$3,$4,$5,false)`,
					uuid.New(), g[0], g[1], g[2], g[3]); err != nil {
					return err
				}
			}
			return nil
		}},
		{"donation_campaigns", func(tx pgx.Tx) error {
			for _, c := range []struct {
				title, sponsor, icon, azn string
				xp                        int
			}{
				{"Kimsəsiz Heyvanlara Sığınacaq Dəstəyi", "Rəsmi Sponsor: PASHA Bank", "paw", "5", 500},
				{"Meşə Salma Kampaniyası", "Rəsmi Sponsor: Kapital Bank", "tree", "3", 300},
			} {
				if _, err := tx.Exec(ctx,
					`INSERT INTO donation_campaigns (id, title, sponsor, xp_cost, azn_amount, icon, is_deleted)
					 VALUES ($1,$2,$3,$4,$5::numeric,$6,false)`,
					uuid.New(), c.title, c.sponsor, c.xp, c.azn, c.icon); err != nil {
					return err
				}
			}
			return nil
		}},
	}
	for _, c := range catalogs {
		var any bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+c.table+`)`).Scan(&any); err != nil {
			return seeded, err
		}
		if any {
			continue
		}
		if err := db.InTx(ctx, s.pool, c.fill); err != nil {
			return seeded, err
		}
		seeded = append(seeded, c.table)
	}
	return seeded, nil
}
