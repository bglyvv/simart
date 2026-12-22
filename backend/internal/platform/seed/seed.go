// Package seed inserts a service's static rows (catalogs) on a new database.
//
// Rows are stored as JSON lines, one object per row with every column by
// name (exported from the live database with row_to_json), and inserted with
// jsonb_populate_record, so ids, timestamps and numerics come back exactly.
// A key that's missing from a line becomes NULL, not the column's default:
// when a migration adds a NOT NULL column without a default to a seeded
// table, add the column to the seed files too.
package seed

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// Lines splits JSON-lines data into its non-empty lines, checking each is a
// JSON object.
func Lines(data []byte) ([]json.RawMessage, error) {
	var rows []json.RawMessage
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 0, 64*1024), 16*1024*1024)
	for n := 1; sc.Scan(); n++ {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(line, &obj); err != nil {
			return nil, fmt.Errorf("line %d: %w", n, err)
		}
		rows = append(rows, json.RawMessage(append([]byte(nil), line...)))
	}
	return rows, sc.Err()
}

// Rows inserts every JSON-lines row into table. A row that conflicts with an
// existing one (same id or other unique key) is skipped. Returns how many
// rows were inserted.
func Rows(ctx context.Context, tx pgx.Tx, table string, data []byte) (int64, error) {
	rows, err := Lines(data)
	if err != nil {
		return 0, fmt.Errorf("seed %s: %w", table, err)
	}
	if len(rows) == 0 {
		return 0, nil
	}
	arr, err := json.Marshal(rows)
	if err != nil {
		return 0, err
	}
	t := pgx.Identifier{table}.Sanitize()
	tag, err := tx.Exec(ctx,
		`INSERT INTO `+t+` SELECT r.* FROM jsonb_array_elements($1::jsonb) AS e,
			LATERAL jsonb_populate_record(NULL::`+t+`, e) AS r
		 ON CONFLICT DO NOTHING`, string(arr))
	if err != nil {
		return 0, fmt.Errorf("seed %s: %w", table, err)
	}
	return tag.RowsAffected(), nil
}

// Empty reports whether table has no rows at all (soft-deleted ones count,
// so a catalog an admin emptied is never refilled).
func Empty(ctx context.Context, tx pgx.Tx, table string) (bool, error) {
	var any bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM `+pgx.Identifier{table}.Sanitize()+`)`).Scan(&any)
	return !any, err
}
