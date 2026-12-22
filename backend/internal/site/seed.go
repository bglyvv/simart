package site

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/seed"
)

// The landing page's books as they are in the live database: the rows of
// books, book_authors and book_images (without the bytes) as JSON lines, and
// each image's bytes in seed/images/<id>.<ext>. Exported on 2026-12-22.
//
//go:embed seed/*.jsonl seed/images/*
var seedFiles embed.FS

// SeedBooks inserts the books, their authors and images only when the books
// table has no rows at all — deleted ones count, so soft-deleting every book
// never brings them back. Rows that already exist are skipped. Reports
// whether it seeded.
func (s *Service) SeedBooks(ctx context.Context) (bool, error) {
	seeded := false
	err := db.InTx(ctx, s.store.pool, func(tx pgx.Tx) error {
		empty, err := seed.Empty(ctx, tx, "books")
		if err != nil || !empty {
			return err
		}
		if err := seedImages(ctx, tx); err != nil {
			return err
		}
		for _, table := range []string{"books", "book_authors"} {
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

// seedImages inserts book_images rows with their bytes from seed/images.
func seedImages(ctx context.Context, tx pgx.Tx) error {
	data, err := seedFiles.ReadFile("seed/book_images.jsonl")
	if err != nil {
		return err
	}
	rows, err := seed.Lines(data)
	if err != nil {
		return err
	}
	exts := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
	for _, raw := range rows {
		var img struct {
			ID          string `json:"id"`
			ContentType string `json:"content_type"`
			CreatedAt   string `json:"created_at"`
		}
		if err := json.Unmarshal(raw, &img); err != nil {
			return err
		}
		ext, ok := exts[strings.ToLower(img.ContentType)]
		if !ok {
			return fmt.Errorf("seed image %s: unknown content type %q", img.ID, img.ContentType)
		}
		bytes, err := seedFiles.ReadFile("seed/images/" + img.ID + "." + ext)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO book_images (id, content_type, data, created_at) VALUES ($1::uuid, $2, $3, $4::timestamptz)
			 ON CONFLICT (id) DO NOTHING`,
			img.ID, img.ContentType, bytes, img.CreatedAt); err != nil {
			return fmt.Errorf("seed image %s: %w", img.ID, err)
		}
	}
	return nil
}
