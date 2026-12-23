package resources

import (
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/db"
)

func TestParseClusterSize(t *testing.T) {
	for in, want := range map[string]int64{
		"512MB": 512 << 20, "512": 512 << 20, "10GB": 10 << 30, "2TB": 2 << 40, "1024kB": 1 << 20, "8 GB": 8 << 30,
		"0": 0, "-1": 0, "-1MB": 0, "": 0, "MB": 0, "12parsecs": 0, "9999999999999TB": 0,
	} {
		if got := parseClusterSize(in); deref(got) != want || (got == nil) != (want == 0) {
			t.Errorf("%q = %d, want %d", in, deref(got), want)
		}
	}
}

// captureLogs collects the default logger's output during a test.
func captureLogs(t *testing.T) *lockedBuffer {
	t.Helper()
	buf, old := &lockedBuffer{}, slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return buf
}

func TestDatabaseUnavailable(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close() // nothing listens there now
	pool, err := pgxpool.New(context.Background(), "postgres://secretuser:secretpass@"+addr+"/secretdb?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	logs := captureLogs(t)
	tk := testTokens(t)
	tok, _ := tk.IssueAdmin(uuid.New(), "a@example.com")
	rec := get(New(Config{Pool: pool, Tokens: tk}).Routes(), "/api/admin/resources/database", tok)
	var body map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != http.StatusServiceUnavailable || body["code"] != "database_unavailable" || body["error"] == "" {
		t.Errorf("got %d %s", rec.Code, rec.Body)
	}
	if all := rec.Body.String() + logs.String(); strings.Contains(all, "secret") || strings.Contains(all, addr) {
		t.Errorf("leaked connection details: %s", all)
	}
	if !strings.Contains(logs.String(), "database unavailable") {
		t.Error("the failure wasn't logged")
	}
}

// TestDatabaseSQL runs only on a throwaway Postgres on this machine:
//
//	RESOURCES_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres go test ./internal/resources
func TestDatabaseSQL(t *testing.T) {
	raw := os.Getenv("RESOURCES_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("RESOURCES_TEST_DATABASE_URL is not set")
	}
	cfg, err := pgx.ParseConfig(raw)
	if err != nil {
		t.Fatal("RESOURCES_TEST_DATABASE_URL is not a database URL")
	}
	if ip := net.ParseIP(cfg.Host); ip == nil || !ip.IsLoopback() {
		t.Fatal("RESOURCES_TEST_DATABASE_URL must be on 127.0.0.1")
	}
	ctx := context.Background()
	// One connection, so that session settings and the temp table are seen.
	pool, err := db.Open(ctx, raw, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	s := New(Config{Pool: pool, Tokens: testTokens(t)})
	before, err := s.readDatabase(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if before.LimitBytes != nil {
		t.Errorf("limit without the setting: %d", *before.LimitBytes)
	}
	schema := "res_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	const odd = `Odd "name"; DROP TABLE x--`
	exec(`CREATE SCHEMA ` + schema)
	defer exec(`DROP SCHEMA ` + schema + ` CASCADE`)
	exec(`CREATE TABLE ` + schema + `.big AS SELECT g, repeat(md5(g::text), 20) AS pad FROM generate_series(1, 30000) g`)
	exec(`CREATE TABLE ` + schema + `.fresh (id int PRIMARY KEY)`)
	exec(`ALTER TABLE ` + schema + `.fresh SET (autovacuum_enabled = false)`)
	exec(`CREATE TABLE ` + schema + `."` + strings.ReplaceAll(odd, `"`, `""`) + `" WITH (autovacuum_enabled = false) AS SELECT generate_series(1, 3) AS id`)
	exec(`CREATE TABLE ` + schema + `.huge WITH (autovacuum_enabled = false) AS SELECT g, repeat(md5(g::text), 20) AS pad FROM generate_series(1, 40000) g`)
	exec(`CREATE TEMP TABLE hidden (id int)`)
	exec(`ANALYZE ` + schema + `.big`)
	exec(`SET neon.max_cluster_size = '512MB'`)
	got, err := s.readDatabase(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if deref(got.LimitBytes) != 512<<20 {
		t.Errorf("limit = %d", deref(got.LimitBytes))
	}
	if got.SizeBytes <= before.SizeBytes || got.Connections < 1 || got.MaxConnections < got.Connections {
		t.Errorf("size %d -> %d, connections %d of %d", before.SizeBytes, got.SizeBytes, got.Connections, got.MaxConnections)
	}
	if got.TableCount != before.TableCount+4 {
		t.Errorf("tableCount %d -> %d, want +4", before.TableCount, got.TableCount)
	}
	if len(got.Tables) == 0 || len(got.Tables) > 10 || got.Tables[0].Name != schema+".huge" ||
		got.Tables[0].SizeBytes < countBelow || got.Tables[1].Name != schema+".big" || deref(got.Tables[1].Rows) != 30000 {
		t.Errorf("tables = %+v", got.Tables)
	}
	rows := func(d *databaseDTO, table string) *int64 {
		t.Helper()
		for i, tb := range d.Tables {
			if i > 0 && tb.SizeBytes > d.Tables[i-1].SizeBytes {
				t.Error("not sorted by size")
			}
			if tb.Name == schema+"."+table {
				return tb.Rows
			}
		}
		t.Errorf("%s isn't listed", table)
		return nil
	}
	if r := rows(got, "fresh"); r == nil || *r != 0 {
		t.Errorf("an empty, never analysed table: %v rows, want 0", r)
	}
	if r := rows(got, odd); r == nil || *r != 3 {
		t.Errorf("a never analysed table with an odd name: %v rows, want 3", r)
	}
	if r := rows(got, "huge"); r != nil {
		t.Errorf("a big, never analysed table was counted: %d", *r)
	}

	// A count that can't finish (the table is locked) is given up quickly and
	// leaves the connection usable.
	other, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close(ctx)
	if _, err := other.Exec(ctx, `BEGIN; LOCK TABLE `+schema+`.fresh IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if n := countRows(ctx, conn, schema+".fresh", 200*time.Millisecond); n != nil || time.Since(start) > 3*time.Second {
		t.Errorf("a locked table: %v rows after %v", n, time.Since(start))
	}
	if n := countRows(ctx, conn, schema+".big", 5*time.Second); deref(n) != 30000 {
		t.Errorf("the next count: %d", deref(n))
	}
	var timeout string
	if err := conn.QueryRow(ctx, `SHOW statement_timeout`).Scan(&timeout); err != nil || timeout != "0" {
		t.Errorf("statement_timeout left at %q, %v", timeout, err)
	}
	conn.Release()
	if _, err := other.Exec(ctx, `ROLLBACK`); err != nil {
		t.Fatal(err)
	}

	// Everything still works for a role without any privileges.
	role := schema + "_role"
	exec(`CREATE ROLE ` + role)
	defer exec(`DROP ROLE ` + role)
	exec(`SET ROLE ` + role)
	plain, err := s.readDatabase(ctx)
	exec(`RESET ROLE`)
	if err != nil || plain.Connections < 1 || plain.TableCount != got.TableCount {
		t.Fatalf("as an ordinary role: %+v, %v", plain, err)
	}
	if r := rows(plain, "fresh"); r != nil {
		t.Errorf("a refused count gave %d", *r)
	}
	if r := rows(plain, "big"); deref(r) != 30000 {
		t.Errorf("the estimate needs no privilege: %v", r)
	}
}
