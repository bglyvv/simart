package mail

import (
	"context"
	"errors"
	"net"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/mail/devserver"
	"simart/internal/platform/db"
	"simart/internal/platform/migrate"
)

// fakeDB is a database that is down and counts who asks.
type fakeDB struct {
	calls    atomic.Int32
	expected bool
}

var errDown = errors.New("the database is down")

func (f *fakeDB) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	f.calls.Add(1)
	return pgconn.CommandTag{}, errDown
}

func (f *fakeDB) QueryRow(context.Context, string, ...any) pgx.Row {
	f.calls.Add(1)
	return downRow{}
}

type downRow struct{}

func (downRow) Scan(...any) error { return errDown }

var signatureCalls = []struct{ method, path, body string }{
	{"GET", "/api/mail/signatures", ""},
	{"PUT", "/api/mail/signatures/personal", `{"text":"x"}`},
	{"PUT", "/api/mail/signatures/shared", `{"text":"x"}`},
	{"PUT", "/api/mail/signatures/settings", `{"default":"shared","useInReplies":false}`},
}

func TestSignatureAccessAndNoDatabase(t *testing.T) {
	// No mailbox either: the answer must be about the signatures.
	e := newEnv(t, func(_ *devserver.Options, c *Config) { *c = Config{} })
	e.db.expected = true
	family, _ := e.tok.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	teacher, _ := e.tok.IssueTeacher(uuid.New(), "t@example.com")
	do := func(i int, token string) *httptest.ResponseRecorder {
		c := signatureCalls[i]
		return e.request(c.method, c.path, "application/json", token, strings.NewReader(c.body))
	}
	for i, c := range signatureCalls {
		if w := do(i, ""); w.Code != 401 {
			t.Errorf("%s %s without a token: %d", c.method, c.path, w.Code)
		}
		for _, tok := range []string{family, teacher} {
			if w := do(i, tok); w.Code != 403 {
				t.Errorf("%s %s with another account: %d", c.method, c.path, w.Code)
			}
		}
	}
	if e.db.calls.Load() != 0 {
		t.Error("refused calls reached the database")
	}
	for i := range signatureCalls { // the database is down
		var a apiErr
		e.check(do(i, e.admin), 503, &a)
		if a.Code != "signatures_unavailable" || a.Error == "" || strings.Contains(a.Error, "down") {
			t.Errorf("%+v", a)
		}
	}
	e.svc.db = nil // none at all
	for i := range signatureCalls {
		var a apiErr
		e.check(do(i, e.admin), 503, &a)
		if a.Code != "signatures_unavailable" {
			t.Errorf("%+v", a)
		}
	}
}

func TestSignatureValidation(t *testing.T) {
	e := newEnv(t, nil) // newEnv also checks that nothing here reaches the database
	for _, c := range [][2]string{
		{"personal", ``}, {"personal", `{}`}, {"personal", `{"text":null}`}, {"personal", `{"text":5}`}, {"shared", `{}`},
		{"shared", `{"text":"a\u0000b"}`}, {"personal", `{"text":"a\u001bb"}`}, {"personal", `{"text":"` + strings.Repeat("ş", 2001) + `"}`},
		{"personal", `{"text":"` + strings.Repeat(`a\n`, 20) + `b"}`}, {"personal", `{"text":"` + strings.Repeat("a", 70_000) + `"}`},
		{"settings", `{}`}, {"settings", `{"default":"none"}`}, {"settings", `{"useInReplies":true}`}, {"settings", `{"default":"x","useInReplies":true}`},
	} {
		var a apiErr
		e.check(e.request("PUT", "/api/mail/signatures/"+c[0], "application/json", e.admin, strings.NewReader(c[1])), 400, &a)
		if a.Code != "invalid" || a.Error == "" {
			t.Errorf("%.60s: %+v", c, a)
		}
	}
	for in, want := range map[string]string{
		"Hörmətlə,\r\nƏli\rSİMART \n\n \t": "Hörmətlə,\nƏli\nSİMART", " \r\n ": "", "": "", "  içəri": "  içəri", "a\n\nb": "a\n\nb",
		strings.Repeat("ş", 2000) + "\n\n": strings.Repeat("ş", 2000), strings.Repeat("a\n", 20): strings.TrimSpace(strings.Repeat("a\n", 20)),
	} {
		if got, err := cleanSignature(in); err != nil || got != want {
			t.Errorf("%.40q -> %.40q, %v", in, got, err)
		}
	}
}

// TestSignaturesSQL needs a throwaway Postgres on this machine:
//
//	MAIL_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres go test ./internal/mail
//
// It never uses DATABASE_URL and refuses any other host.
func TestSignaturesSQL(t *testing.T) {
	url := os.Getenv("MAIL_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("MAIL_TEST_DATABASE_URL is not set")
	}
	cfg, err := pgx.ParseConfig(url)
	if err != nil {
		t.Fatal("MAIL_TEST_DATABASE_URL is not a database URL")
	}
	if ip := net.ParseIP(cfg.Host); ip == nil || !ip.IsLoopback() {
		t.Fatal("MAIL_TEST_DATABASE_URL must be on 127.0.0.1")
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, url, 8)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	for range 2 { // applying again changes nothing
		if err := migrate.Apply(ctx, pool, "mail", Migrations, "migrations"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `TRUNCATE mail_admin_signatures, mail_shared_signature`); err != nil {
		t.Fatal(err)
	}

	e := newEnv(t, func(_ *devserver.Options, c *Config) { *c = Config{} }) // works without a mailbox
	e.svc.db = pool
	adminID := uuid.New()
	first, _ := e.tok.IssueAdmin(adminID, "a@simart.test")
	second := e.admin
	call := func(token, method, path, body string) signatures {
		t.Helper()
		var s signatures
		e.check(e.request(method, "/api/mail/signatures"+path, "application/json", token, strings.NewReader(body)), 200, &s)
		return s
	}
	expect := func(got, want signatures) {
		t.Helper()
		if got != want {
			t.Errorf("got %+v, want %+v", got, want)
		}
	}
	w := e.request("GET", "/api/mail/signatures", "", first, nil)
	if got := strings.TrimSpace(w.Body.String()); got != `{"personal":"","shared":"","default":"none","useInReplies":true}` {
		t.Error(got)
	}
	expect(call(first, "PUT", "/settings", `{"default":"personal","useInReplies":false}`), signatures{"", "", "personal", false})
	// An admin id in the request is ignored.
	expect(call(first, "PUT", "/personal", `{"text":"Hörmətlə,\r\nƏli","adminId":"`+uuid.NewString()+`"}`), signatures{"Hörmətlə,\nƏli", "", "personal", false})
	expect(call(first, "PUT", "/shared", `{"text":"SİMART"}`), signatures{"Hörmətlə,\nƏli", "SİMART", "personal", false})
	expect(call(second, "GET", "", ""), signatures{"", "SİMART", "none", true})
	expect(call(second, "PUT", "/shared", `{"text":"SİMART '; DROP TABLE x --"}`), signatures{"", "SİMART '; DROP TABLE x --", "none", true})
	expect(call(second, "PUT", "/personal", `{"text":"İki"}`), signatures{"İki", "SİMART '; DROP TABLE x --", "none", true})
	expect(call(first, "PUT", "/personal", `{"text":" "}`), signatures{"", "SİMART '; DROP TABLE x --", "personal", false})
	call(first, "PUT", "/personal", `{"text":"`+strings.Repeat("😀", 2000)+`"}`) // the schema counts characters too

	// First saves at the same moment.
	if _, err := pool.Exec(ctx, `TRUNCATE mail_admin_signatures, mail_shared_signature`); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range 30 {
		c := signatureCalls[1+i%3]
		wg.Go(func() {
			if w := e.request(c.method, c.path, "application/json", first, strings.NewReader(c.body)); w.Code != 200 {
				t.Errorf("%s: %d %s", c.path, w.Code, w.Body)
			}
		})
	}
	wg.Wait()
	expect(call(first, "GET", "", ""), signatures{"x", "x", "shared", false})
	var by uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT updated_by FROM mail_shared_signature`).Scan(&by); err != nil || by != adminID {
		t.Errorf("updated_by = %v, %v", by, err)
	}
	for _, bad := range []string{
		`INSERT INTO mail_shared_signature (only_row, updated_at, updated_by) VALUES (false, now(), gen_random_uuid())`,
		`INSERT INTO mail_shared_signature (updated_at, updated_by) VALUES (now(), gen_random_uuid())`,
	} {
		if _, err := pool.Exec(ctx, bad); err == nil {
			t.Error("the schema allows a second shared signature")
		}
	}
}
