package resources

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/httpx"
)

const (
	databaseTimeout = 10 * time.Second
	// A listed table smaller than this without an estimate is counted.
	countBelow = 20 << 20
	// countTimeout bounds one such count, on the server, so that running into
	// it doesn't cost the connection.
	countTimeout = time.Second
)

type tableDTO struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	Rows      *int64 `json:"rows"`
	ident     string // quoted, schema included: safe to put in a query
}

type databaseDTO struct {
	TakenAt        time.Time  `json:"takenAt"`
	SizeBytes      int64      `json:"sizeBytes"`
	LimitBytes     *int64     `json:"limitBytes"`
	Connections    int64      `json:"connections"`
	MaxConnections int64      `json:"maxConnections"`
	TableCount     int64      `json:"tableCount"`
	Tables         []tableDTO `json:"tables"`
}

// pg_stat_database counts every role's connections, which pg_stat_activity
// doesn't fully show to an ordinary role.
const databaseSQL = `
SELECT pg_database_size(current_database()),
       (SELECT coalesce(sum(numbackends), 0)::bigint FROM pg_stat_database),
       current_setting('max_connections')::bigint,
       (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'r' AND ` + ownSchemas + `)`

const ownSchemas = `n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'`

// reltuples is -1 until the table is analysed for the first time. The size is
// null for a table dropped while the query runs.
const tablesSQL = `
SELECT name, size, CASE WHEN reltuples >= 0 THEN reltuples::bigint END, ident
FROM (SELECT format('%I.%I', n.nspname, c.relname) AS ident,
             CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name,
             pg_total_relation_size(c.oid) AS size, c.reltuples
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'r' AND ` + ownSchemas + `) t
WHERE size IS NOT NULL
ORDER BY size DESC, name
LIMIT 10`

// database reports on the database. It wakes a sleeping one, so the page calls
// it only when opened and on the refresh button.
func (s *Service) database(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), databaseTimeout)
	defer cancel()
	out, err := s.readDatabase(ctx)
	if err != nil {
		if r.Context().Err() == nil {
			slog.ErrorContext(r.Context(), "resources: database unavailable", "reason", dbReason(err))
		}
		fail(w, http.StatusServiceUnavailable, "database_unavailable",
			"Verilənlər bazası hazırda cavab vermir. Bir az sonra yenidən cəhd edin.")
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) readDatabase(ctx context.Context) (*databaseDTO, error) {
	if s.cfg.Pool == nil {
		return nil, errors.New("no pool")
	}
	conn, err := s.cfg.Pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()

	out := &databaseDTO{TakenAt: stamp(time.Now())}
	if err := conn.QueryRow(ctx, databaseSQL).
		Scan(&out.SizeBytes, &out.Connections, &out.MaxConnections, &out.TableCount); err != nil {
		return nil, err
	}
	rows, err := conn.Query(ctx, tablesSQL)
	if err != nil {
		return nil, err
	}
	out.Tables, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (tableDTO, error) {
		var t tableDTO
		return t, row.Scan(&t.Name, &t.SizeBytes, &t.Rows, &t.ident)
	})
	if err != nil {
		return nil, err
	}
	// Neon's own limit. On its own, because a server may refuse to show it.
	var limit *string
	err = conn.QueryRow(ctx, `SELECT current_setting('neon.max_cluster_size', true)`).Scan(&limit)
	var refused *pgconn.PgError
	if err != nil && !errors.As(err, &refused) {
		return nil, err
	}
	if limit != nil {
		out.LimitBytes = parseClusterSize(*limit)
	}
	// Last, and never an error: everything else is already there.
	for i := range out.Tables {
		if t := &out.Tables[i]; t.Rows == nil && t.SizeBytes < countBelow {
			t.Rows = countRows(ctx, conn, t.ident, countTimeout)
		}
	}
	return out, nil
}

// countRows counts a table's rows, or returns nil when that is refused, fails
// or takes too long. ident must be quoted already.
func countRows(ctx context.Context, conn *pgxpool.Conn, ident string, timeout time.Duration) *int64 {
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil
	}
	defer tx.Rollback(ctx) //nolint:errcheck // only reads
	if _, err := tx.Exec(ctx, `SET LOCAL statement_timeout = `+strconv.FormatInt(timeout.Milliseconds(), 10)); err != nil {
		return nil
	}
	var n int64
	if tx.QueryRow(ctx, `SELECT count(*) FROM ONLY `+ident).Scan(&n) != nil {
		return nil
	}
	return &n
}

// parseClusterSize reads neon.max_cluster_size: megabytes, which Postgres shows
// with a unit ("512MB", "10GB"). Zero and below mean no limit.
func parseClusterSize(s string) *int64 {
	s = strings.TrimSpace(s)
	i := strings.IndexFunc(s, func(r rune) bool { return (r < '0' || r > '9') && r != '-' })
	unit := "MB"
	if i >= 0 {
		s, unit = s[:i], strings.TrimSpace(s[i:])
	}
	factor := map[string]int64{"kB": 1 << 10, "MB": 1 << 20, "GB": 1 << 30, "TB": 1 << 40}[unit]
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n <= 0 || factor == 0 || n > (1<<62)/factor {
		return nil
	}
	n *= factor
	return &n
}

// dbReason is what may be logged about a database error: connection errors
// carry the host, user and database name in their text.
func dbReason(err error) string {
	var pg *pgconn.PgError
	switch {
	case errors.As(err, &pg):
		return "sqlstate " + pg.Code
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	}
	return "connection"
}
