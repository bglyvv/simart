package identity

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/baseline"
	"simart/internal/platform/db"
	"simart/internal/platform/migrate"
	"simart/internal/platform/password"
)

func call(h http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func errorCode(rec *httptest.ResponseRecorder) string {
	var e struct{ Error, Code string }
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if e.Error == "" {
		return ""
	}
	return e.Code
}

// Answers that come before the database (the store has no pool here).
func TestAdminAccountsWithoutDB(t *testing.T) {
	tokens := testTokens(t)
	s := New(nil, tokens, Config{})
	h := s.Routes()
	self := uuid.New()
	admin, _ := tokens.IssueAdmin(self, "a@example.com")
	id := uuid.NewString()
	routes := [][2]string{
		{"GET", "/api/admin/admins"}, {"POST", "/api/admin/admins"}, {"PATCH", "/api/admin/admins/" + id},
		{"POST", "/api/admin/admins/" + id + "/deactivate"}, {"POST", "/api/admin/admins/" + id + "/reactivate"},
		{"POST", "/api/admin/admins/" + id + "/reset-password"}, {"POST", "/api/admin/me/password"},
	}
	family, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	teacher, _ := tokens.IssueTeacher(uuid.New(), "t@example.com")
	partner, _ := tokens.IssuePartner(uuid.New(), "s@example.com")
	child, _ := tokens.IssueChild(uuid.New(), "c@example.com")
	for _, rt := range routes {
		if rec := call(h, rt[0], rt[1], "", `{}`); rec.Code != 401 {
			t.Errorf("%s %s without a token: %d", rt[0], rt[1], rec.Code)
		}
		for _, tok := range []string{family, teacher, partner, child} {
			if rec := call(h, rt[0], rt[1], tok, `{}`); rec.Code != 403 {
				t.Errorf("%s %s with another account: %d", rt[0], rt[1], rec.Code)
			}
		}
	}

	me := "/api/admin/admins/" + self.String()
	other := "/api/admin/admins/" + id
	for _, tc := range []struct {
		method, path, body string
		status             int
		code               string
	}{
		{"POST", "/api/admin/admins", `{}`, 400, "invalid"},
		{"POST", "/api/admin/admins", `{"fullName":"  ","email":"a@b.az","password":"12345678"}`, 400, "invalid"},
		{"POST", "/api/admin/admins", `{"fullName":"A\u0000","email":"a@b.az","password":"12345678"}`, 400, "invalid"},
		{"POST", "/api/admin/admins", `{"fullName":"` + strings.Repeat("ş", 101) + `","email":"a@b.az","password":"12345678"}`, 400, "invalid"},
		{"POST", "/api/admin/admins", `{"fullName":"A","email":"a@b","password":"12345678"}`, 400, "invalid"},
		{"POST", "/api/admin/admins", `{"fullName":"A","email":"a@b.az","password":"1234567"}`, 400, "invalid"},
		{"POST", "/api/admin/admins", `{"fullName":"A","email":"a@b.az","password":"        "}`, 400, "invalid"},
		{"PATCH", other, `{"fullName":" "}`, 400, "invalid"},
		{"PATCH", "/api/admin/admins/nope", `{"fullName":"A"}`, 404, "not_found"},
		{"POST", me + "/deactivate", ``, 409, "cannot_deactivate_self"},
	} {
		rec := call(h, tc.method, tc.path, admin, tc.body)
		if rec.Code != tc.status || errorCode(rec) != tc.code {
			t.Errorf("%s %s %.60s: %d %s", tc.method, tc.path, tc.body, rec.Code, rec.Body)
		}
	}
}

// testDatabase makes a new database on a throwaway Postgres on this machine,
// with every table the baseline and identity create, and drops it afterwards:
//
//	IDENTITY_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres go test ./internal/identity
//
// It never uses DATABASE_URL and refuses any other host.
func testDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv("IDENTITY_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("IDENTITY_TEST_DATABASE_URL is not set")
	}
	cfg, err := pgx.ParseConfig(raw)
	if err != nil {
		t.Fatal("IDENTITY_TEST_DATABASE_URL is not a database URL")
	}
	if ip := net.ParseIP(cfg.Host); ip == nil || !ip.IsLoopback() {
		t.Fatal("IDENTITY_TEST_DATABASE_URL must be on 127.0.0.1")
	}
	ctx := context.Background()
	server, err := db.Open(ctx, raw, 2)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(server.Close)
	name := "identity_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := server.Exec(ctx, `CREATE DATABASE `+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = server.Exec(ctx, `DROP DATABASE `+name+` WITH (FORCE)`) })
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal("IDENTITY_TEST_DATABASE_URL is not a URL")
	}
	u.Path = "/" + name
	pool, err := db.Open(ctx, u.String(), 10)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := baseline.Apply(ctx, pool); err != nil {
		t.Fatal(err)
	}
	for range 2 { // applying again changes nothing
		if err := migrate.Apply(ctx, pool, "identity", Migrations, "migrations"); err != nil {
			t.Fatal(err)
		}
	}
	return pool
}

func TestAdminAccountsSQL(t *testing.T) {
	pool := testDatabase(t)
	ctx := context.Background()
	// Config{} below makes admin@simart.az the protected account, so this
	// seeded one's password can change here (as it could before the rule).
	const seedEmail, pw = "seed@simart.test", "first-pass-1"

	// start is a backend start: a new process has new Tokens (same key).
	start := func() (*Service, http.Handler, *auth.Tokens) {
		t.Helper()
		tokens := testTokens(t)
		s := New(pool, tokens, Config{})
		if _, err := s.SeedAdmin(ctx, "Seed", seedEmail, pw); err != nil {
			t.Fatal(err)
		}
		if err := s.WatchAdminRevocations(ctx); err != nil {
			t.Fatal(err)
		}
		return s, s.Routes(), tokens
	}
	svc, h, tokens := start()
	expect := func(rec *httptest.ResponseRecorder, status int, code string) *httptest.ResponseRecorder {
		t.Helper()
		if rec.Code != status || errorCode(rec) != code {
			t.Errorf("got %d %s, want %d %s", rec.Code, rec.Body, status, code)
		}
		return rec
	}
	login := func(email, password string) (token string, id string) {
		t.Helper()
		rec := call(h, "POST", "/api/admin/login", "", `{"email":"`+email+`","password":"`+password+`"}`)
		var a adminAccountDTO
		_ = json.Unmarshal(rec.Body.Bytes(), &a)
		if rec.Code != 200 {
			return "", ""
		}
		return a.Token, a.AdminID.String()
	}
	list := func(token string) (out []adminDTO) {
		t.Helper()
		var b struct{ Admins []adminDTO }
		if err := json.Unmarshal(expect(call(h, "GET", "/api/admin/admins", token, ""), 200, "").Body.Bytes(), &b); err != nil {
			t.Fatal(err)
		}
		return b.Admins
	}
	works := func(token string, want bool) {
		t.Helper()
		if rec := call(h, "GET", "/api/admin/admins", token, ""); (rec.Code == 200) != want || (!want && rec.Code != 401) {
			t.Errorf("token works = %d, want %v", rec.Code, want)
		}
	}
	create := func(token, name, email string) string {
		t.Helper()
		var a adminDTO
		rec := expect(call(h, "POST", "/api/admin/admins", token, `{"fullName":"`+name+`","email":"`+email+`","password":"`+pw+`"}`), 201, "")
		_ = json.Unmarshal(rec.Body.Bytes(), &a)
		if !a.Active || a.IsSelf || a.CreatedAt.IsZero() || strings.Contains(strings.ToLower(rec.Body.String()), "password") {
			t.Errorf("created: %s", rec.Body)
		}
		return a.ID.String()
	}
	const admins = "/api/admin/admins/"

	seed, seedID := login(seedEmail, pw)
	old, _ := tokens.IssueAdmin(uuid.MustParse(seedID), seedEmail) // issued before this change
	works(old, true)

	// Create, any-case duplicates, rename, order.
	bID := create(seed, " Bəxtiyar ", " B@Simart.test ")
	expect(call(h, "POST", "/api/admin/admins", seed, `{"fullName":"X","email":"b@SIMART.test","password":"12345678"}`), 409, "email_taken")
	b, _ := login("b@simart.test", pw)
	expect(call(h, "PATCH", admins+bID, b, `{"fullName":" Aysel "}`), 200, "")
	expect(call(h, "PATCH", admins+uuid.NewString(), b, `{"fullName":"X"}`), 404, "not_found")
	if l := list(b); len(l) != 2 || l[0].FullName != "Aysel" || !l[0].IsSelf || l[1].IsSelf || l[0].Email != "b@simart.test" {
		t.Errorf("list: %+v", l)
	}

	// Deactivate: the token dies, the login is the plain 401, the email stays taken.
	expect(call(h, "POST", admins+bID+"/deactivate", seed, ""), 204, "")
	works(b, false)
	wrong := call(h, "POST", "/api/admin/login", "", `{"email":"b@simart.test","password":"nope"}`)
	right := call(h, "POST", "/api/admin/login", "", `{"email":"b@simart.test","password":"`+pw+`"}`)
	if wrong.Code != 401 || right.Code != 401 || wrong.Body.String() != right.Body.String() {
		t.Errorf("deactivated login: %d %s / %d %s", wrong.Code, wrong.Body, right.Code, right.Body)
	}
	expect(call(h, "POST", admins+bID+"/deactivate", seed, ""), 404, "not_found")
	expect(call(h, "POST", "/api/admin/admins", seed, `{"fullName":"X","email":"B@simart.test","password":"12345678"}`), 409, "email_taken")
	if l := list(seed); l[0].FullName != "Seed" || l[1].Active {
		t.Errorf("active first: %+v", l)
	}

	// Another process: revoked tokens stay revoked, the unversioned one works.
	svc, h, tokens = start()
	works(b, false)
	works(old, true)

	// Reactivate: old tokens stay dead, a new login works.
	expect(call(h, "POST", admins+bID+"/reactivate", seed, ""), 204, "")
	expect(call(h, "POST", admins+bID+"/reactivate", seed, ""), 404, "not_found")
	works(b, false)
	b, _ = login("b@simart.test", pw)
	works(b, true)

	// Reset by another admin.
	expect(call(h, "POST", admins+uuid.NewString()+"/reset-password", seed, `{"password":"second-pass"}`), 404, "not_found")
	expect(call(h, "POST", admins+bID+"/reset-password", seed, `{"password":"second-pass"}`), 204, "")
	works(b, false)
	if tok, _ := login("b@simart.test", pw); tok != "" {
		t.Error("the old password still works")
	}
	b, _ = login("b@simart.test", "second-pass")
	works(b, true)

	// Own change: wrong password is a 400, the other session dies, the new token works.
	expect(call(h, "POST", "/api/admin/me/password", b, `{"currentPassword":"nope","newPassword":"third-pass"}`), 400, "wrong_password")
	works(b, true)
	var changed struct{ Token string }
	_ = json.Unmarshal(expect(call(h, "POST", "/api/admin/me/password", b, `{"currentPassword":"second-pass","newPassword":"third-pass"}`), 200, "").Body.Bytes(), &changed)
	works(b, false)
	works(changed.Token, true)
	b = changed.Token
	works(seed, true)

	// A login that read the old row just before a reset gets a dead token.
	row, err := svc.store.adminForLogin(ctx, "b@simart.test")
	if err != nil {
		t.Fatal(err)
	}
	expect(call(h, "POST", admins+bID+"/reset-password", seed, `{"password":"fourth-pass"}`), 204, "")
	late, _ := tokens.IssueAdminVersion(row.ID, row.Email, row.TokenVersion)
	works(late, false)

	// A request already past the token check when its admin was deactivated.
	b, _ = login("b@simart.test", "fourth-pass")
	if _, err := pool.Exec(ctx, `UPDATE admins SET is_deleted = true WHERE id = $1`, bID); err != nil {
		t.Fatal(err)
	}
	cID := uuid.NewString()
	if _, err := pool.Exec(ctx, `INSERT INTO admins (id, full_name, email, password_hash, created_at, is_deleted) VALUES ($1::uuid, 'C', 'c@simart.test', 'x', now(), false)`, cID); err != nil {
		t.Fatal(err)
	}
	expect(call(h, "POST", "/api/admin/admins", b, `{"fullName":"X","email":"backdoor@simart.test","password":"12345678"}`), 401, "")
	expect(call(h, "POST", admins+cID+"/deactivate", b, ""), 401, "")
	for _, a := range list(seed) {
		if a.Email == "backdoor@simart.test" || (a.Email == "c@simart.test" && !a.Active) {
			t.Errorf("an ended session changed something: %+v", a)
		}
	}
	// A row deactivated by hand is refused after a restart, and comes back.
	svc, h, _ = start()
	works(b, false)
	expect(call(h, "POST", admins+bID+"/reactivate", seed, ""), 204, "")
	works(b, false)
	b, _ = login("b@simart.test", "fourth-pass")
	works(b, true)
	expect(call(h, "POST", admins+cID+"/deactivate", seed, ""), 204, "")

	// Two admins deactivate each other at once: exactly one stays.
	for range 20 {
		var wg sync.WaitGroup
		res := make([]*httptest.ResponseRecorder, 2)
		wg.Go(func() { res[0] = call(h, "POST", admins+bID+"/deactivate", seed, "") })
		wg.Go(func() { res[1] = call(h, "POST", admins+seedID+"/deactivate", b, "") })
		wg.Wait()
		won := 0
		for _, rec := range res {
			switch {
			case rec.Code == 204:
				won++
			case rec.Code == 409 && errorCode(rec) == "last_admin", rec.Code == 401:
			default:
				t.Errorf("race: %d %s", rec.Code, rec.Body)
			}
		}
		var active int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM admins WHERE NOT is_deleted`).Scan(&active); err != nil || active != 1 || won != 1 {
			t.Fatalf("race: %d active, %d won, %v", active, won, err)
		}
		keeper, lost := seed, bID
		if res[1].Code == 204 {
			keeper, lost = b, seedID
		}
		expect(call(h, "POST", admins+lost+"/reactivate", keeper, ""), 204, "")
		seed, _ = login(seedEmail, pw)
		b, _ = login("b@simart.test", "fourth-pass")
	}
	// The same, past the token check, always ends in last_admin.
	if _, err := pool.Exec(ctx, `UPDATE admins SET is_deleted = true WHERE id = $1`, bID); err != nil {
		t.Fatal(err)
	}
	expect(call(h, "POST", admins+seedID+"/deactivate", b, ""), 409, "last_admin")
	if _, err := pool.Exec(ctx, `UPDATE admins SET is_deleted = false WHERE id = $1`, bID); err != nil {
		t.Fatal(err)
	}

	// Parallel creates with one email.
	var wg sync.WaitGroup
	codes := make([]int, 8)
	for i := range codes {
		wg.Go(func() {
			codes[i] = call(h, "POST", "/api/admin/admins", seed, `{"fullName":"D","email":"d@simart.test","password":"12345678"}`).Code
		})
	}
	wg.Wait()
	made := 0
	for _, c := range codes {
		if c == 201 {
			made++
		} else if c != 409 {
			t.Errorf("parallel create: %d", c)
		}
	}
	if made != 1 {
		t.Errorf("parallel creates made %d admins", made)
	}

	// Parallel password changes with the same current password: one wins.
	results := make([]*httptest.ResponseRecorder, 4)
	for i := range results {
		wg.Go(func() {
			results[i] = call(h, "POST", "/api/admin/me/password", b, `{"currentPassword":"fourth-pass","newPassword":"fifth-pass"}`)
		})
	}
	wg.Wait()
	won := 0
	for _, rec := range results {
		if rec.Code == 200 {
			won++
		} else if rec.Code != 400 && rec.Code != 401 {
			t.Errorf("parallel change: %d %s", rec.Code, rec.Body)
		}
	}
	if won != 1 {
		t.Errorf("%d parallel changes won", won)
	}

	// The seeded admin: a restart never undoes a changed password or a deactivation.
	seed, _ = login(seedEmail, pw)
	expect(call(h, "POST", "/api/admin/me/password", seed, `{"currentPassword":"`+pw+`","newPassword":"changed-pass"}`), 200, "")
	b, _ = login("b@simart.test", "fifth-pass")
	expect(call(h, "POST", admins+seedID+"/deactivate", b, ""), 204, "")
	seedRow := func() (s string) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT string_agg(a::text, '|') FROM admins a WHERE lower(email) = $1`, seedEmail).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	before := seedRow()
	_, h, _ = start()
	if after := seedRow(); after != before {
		t.Error("a restart changed the seeded admin")
	}
	if tok, _ := login(seedEmail, pw); tok != "" {
		t.Error("the seeded admin can log in with the seed password")
	}
	works(seed, false)
	works(b, true)
}

func TestAdminLoginLimitSQL(t *testing.T) {
	pool := testDatabase(t)
	const email, pw = "a@simart.test", "right-pass-1"
	var h http.Handler
	reset := func() { // new limiters
		t.Helper()
		s := New(pool, testTokens(t), Config{})
		if _, err := s.SeedAdmin(context.Background(), "A", email, pw); err != nil {
			t.Fatal(err)
		}
		h = s.Routes()
	}
	try := func(ip, email, password string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/admin/login", strings.NewReader(`{"email":"`+email+`","password":"`+password+`"}`))
		req.Header.Set("X-Client-IP", ip)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	expect := func(what string, rec *httptest.ResponseRecorder, status int) {
		t.Helper()
		if rec.Code != status || (status == 429 && errorCode(rec) != "rate_limited") {
			t.Errorf("%s: %d %s, want %d", what, rec.Code, rec.Body, status)
		}
	}

	reset()
	for range 40 { // more than either limit
		expect("success", try("ip1", email, pw), 200)
		expect("blank", try("ip1", email, " "), 400)
	}
	for i := range 10 {
		expect("wrong", try("ip1", []string{email, "nobody@simart.test"}[i%2], "nope"), 401)
	}
	known, unknown := try("ip1", email, "nope"), try("ip1", "nobody@simart.test", "nope")
	expect("known over", known, 429)
	expect("unknown over", unknown, 429)
	if known.Body.String() != unknown.Body.String() {
		t.Errorf("429s differ: %s / %s", known.Body, unknown.Body)
	}
	expect("right password over the limit", try("ip1", email, pw), 429)
	expect("another IP", try("ip2", email, pw), 200)

	// Per email, in any case, across IPs; known and unknown alike.
	for _, target := range []string{email, "nobody@simart.test"} {
		reset()
		for i := range 30 {
			expect("spread", try("spread"+string(rune('a'+i)), target, "nope"), 401)
		}
		for range 12 {
			expect("spread over", try("new", strings.ToUpper(target), "nope"), 429)
		}
		expect("an email 429 doesn't count for the IP", try("new", "other@simart.test", "nope"), 401)
	}

	// Parallel guesses.
	reset()
	var wg sync.WaitGroup
	codes := make([]int, 40)
	for i := range codes {
		wg.Go(func() { codes[i] = try("ip1", email, "nope").Code })
	}
	wg.Wait()
	guessed := 0
	for _, c := range codes {
		if c == 401 {
			guessed++
		} else if c != 429 {
			t.Errorf("parallel: %d", c)
		}
	}
	if guessed != 10 {
		t.Errorf("%d parallel guesses got through, want 10", guessed)
	}
}

// A closed tab must not leave a committed deactivation without its revocation.
func TestDeactivateSurvivesDisconnectSQL(t *testing.T) {
	pool := testDatabase(t)
	tokens := testTokens(t)
	s := New(pool, tokens, Config{})
	ctx := context.Background()
	ids := [2]uuid.UUID{uuid.New(), uuid.New()}
	for i, id := range ids {
		if _, err := pool.Exec(ctx, `INSERT INTO admins (id, full_name, email, password_hash, created_at, is_deleted) VALUES ($1, 'A', $2, 'x', $3, false)`,
			id, id.String()+"@simart.test", time.Now().Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	actor, _ := tokens.IssueAdmin(ids[0], "a@simart.test")
	target, _ := tokens.IssueAdmin(ids[1], "b@simart.test")
	gone, cancel := context.WithCancel(ctx)
	cancel()
	req := httptest.NewRequest("POST", "/api/admin/admins/"+ids[1].String()+"/deactivate", nil).WithContext(gone)
	req.Header.Set("Authorization", "Bearer "+actor)
	rec := httptest.NewRecorder()
	s.Routes().ServeHTTP(rec, req)
	if _, err := tokens.Parse(target); rec.Code != 204 || err == nil {
		t.Errorf("%d, target token error %v", rec.Code, err)
	}
}

// Password routes: what they refuse, and the seeded admin, whose password
// nobody can change.
func TestAdminPasswordRefusalsSQL(t *testing.T) {
	pool := testDatabase(t)
	ctx := context.Background()
	for _, tc := range []struct{ name, config, seed string }{
		{"configured", " Seed@Simart.TEST ", "sEED@simart.test"},
		{"unset", "", "Admin@Simart.az"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := pool.Exec(ctx, `DELETE FROM admins`); err != nil {
				t.Fatal(err)
			}
			hash, err := password.Hash("first-pass-1")
			if err != nil {
				t.Fatal(err)
			}
			tokens := testTokens(t)
			s := New(pool, tokens, Config{SeedAdminEmail: tc.config})
			h := s.Routes()
			// The other configuration's seed is an ordinary admin here.
			ordinary := "admin@simart.az"
			if tc.config == "" {
				ordinary = "seed@simart.test"
			}
			seedID, otherID := uuid.New(), uuid.New()
			for id, email := range map[uuid.UUID]string{seedID: tc.seed, otherID: ordinary} {
				if _, err := pool.Exec(ctx, `INSERT INTO admins (id, full_name, email, password_hash, created_at, is_deleted) VALUES ($1, 'A', $2, $3, now(), false)`, id, email, hash); err != nil {
					t.Fatal(err)
				}
			}
			seed, _ := tokens.IssueAdmin(seedID, tc.seed)
			other, _ := tokens.IssueAdmin(otherID, ordinary)
			row := func() (v string) {
				t.Helper()
				if err := pool.QueryRow(ctx, `SELECT a::text FROM admins a WHERE id = $1`, seedID).Scan(&v); err != nil {
					t.Fatal(err)
				}
				return v
			}
			post := func(token, path, body string, status int, code string) *httptest.ResponseRecorder {
				t.Helper()
				rec := call(h, "POST", path, token, body)
				if rec.Code != status || errorCode(rec) != code {
					t.Errorf("%s %s: %d %s, want %d %s", path, body, rec.Code, rec.Body, status, code)
				}
				return rec
			}
			const own, base = "/api/admin/me/password", "/api/admin/admins/"
			reset := func(id uuid.UUID) string { return base + id.String() + "/reset-password" }
			const right = `{"currentPassword":"first-pass-1","newPassword":"second-pass"}`
			const wrong = `{"currentPassword":"nope","newPassword":"second-pass"}`

			before := row()
			for range adminPasswordTries + 2 { // never 429: not counted
				post(seed, own, wrong, 409, "seed_admin_password")
			}
			post(seed, own, right, 409, "seed_admin_password")
			post(seed, own, `{}`, 409, "seed_admin_password")
			post(seed, reset(seedID), `{"password":"second-pass"}`, 409, "seed_admin_password")
			post(other, reset(seedID), `{"password":"second-pass"}`, 409, "seed_admin_password")
			post(other, reset(seedID), `{"password":"x"}`, 409, "seed_admin_password")
			if row() != before {
				t.Error("a refused change wrote to the seeded admin")
			}
			if !s.adminPasswordLimit.Allow(seedID.String()) {
				t.Error("refused changes were counted")
			}

			// isSeed in every answer; rename, deactivate, reactivate still work.
			flag := func(rec *httptest.ResponseRecorder, status int, want bool) {
				t.Helper()
				var a map[string]any
				_ = json.Unmarshal(rec.Body.Bytes(), &a)
				if rec.Code != status || a["isSeed"] != want {
					t.Errorf("%d %s, want %d isSeed %v", rec.Code, rec.Body, status, want)
				}
			}
			flag(call(h, "PATCH", base+seedID.String(), other, `{"fullName":"S"}`), 200, true)
			flag(call(h, "PATCH", base+otherID.String(), other, `{"fullName":"O"}`), 200, false)
			flag(call(h, "POST", "/api/admin/admins", other, `{"fullName":"N","email":"n@simart.test","password":"12345678"}`), 201, false)
			var list struct{ Admins []adminDTO }
			_ = json.Unmarshal(call(h, "GET", "/api/admin/admins", other, "").Body.Bytes(), &list)
			if len(list.Admins) != 3 {
				t.Errorf("list: %+v", list)
			}
			for _, a := range list.Admins {
				if a.IsSeed != (a.ID == seedID) {
					t.Errorf("isSeed: %+v", a)
				}
			}
			post(other, base+seedID.String()+"/deactivate", ``, 204, "")
			post(other, reset(seedID), `{"password":"second-pass"}`, 409, "seed_admin_password")
			post(other, base+seedID.String()+"/reactivate", ``, 204, "")

			// Everyone else: the usual refusals, then a real change.
			post(other, own, `{"newPassword":"12345678"}`, 400, "invalid")
			post(other, own, `{"currentPassword":"x","newPassword":"short"}`, 400, "invalid")
			post(other, reset(otherID), `{"password":"12345678"}`, 409, "use_change_password")
			post(other, reset(uuid.New()), `{"password":"short"}`, 400, "invalid")
			post(other, reset(uuid.New()), `{"password":"12345678"}`, 404, "not_found")
			var changed struct{ Token string }
			_ = json.Unmarshal(post(other, own, right, 200, "").Body.Bytes(), &changed)
			for range adminPasswordTries {
				post(changed.Token, own, wrong, 400, "wrong_password")
			}
			post(changed.Token, own, wrong, 429, "rate_limited")
			for _, a := range list.Admins {
				if a.Email == "n@simart.test" {
					post(changed.Token, reset(a.ID), `{"password":"second-pass"}`, 204, "")
				}
			}
		})
	}
}
