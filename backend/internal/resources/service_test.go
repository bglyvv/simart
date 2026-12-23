package resources

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
)

func testTokens(t *testing.T) *auth.Tokens {
	t.Helper()
	tk, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	return tk
}

func get(h http.Handler, path, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestAccess(t *testing.T) {
	tk := testTokens(t)
	h := New(Config{Tokens: tk}).Routes()
	admin := uuid.New()
	adminTok, _ := tk.IssueAdminVersion(admin, "a@example.com", 0)
	family, _ := tk.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	child, _ := tk.IssueChild(uuid.New(), "c@example.com")
	teacher, _ := tk.IssueTeacher(uuid.New(), "t@example.com")
	partner, _ := tk.IssuePartner(uuid.New(), "s@example.com")
	paths := map[string]int{ // what an admin gets here (no pool, no key)
		"/api/admin/resources":          http.StatusOK,
		"/api/admin/resources/database": http.StatusServiceUnavailable,
		"/api/admin/resources/render":   http.StatusOK,
	}
	check := func(path, token string, want int) {
		t.Helper()
		rec := get(h, path, token)
		if rec.Code != want {
			t.Errorf("%s: got %d, want %d", path, rec.Code, want)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
			t.Errorf("%s: Cache-Control %q", path, cc)
		}
	}
	for path, want := range paths {
		check(path, "", http.StatusUnauthorized)
		check(path, "junk", http.StatusUnauthorized)
		for _, tok := range []string{family, child, teacher, partner} {
			check(path, tok, http.StatusForbidden)
		}
		check(path, adminTok, want)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, nil))
		if rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("POST %s: got %d", path, rec.Code)
		}
	}
	tk.RevokeAdminBefore(admin, 1)
	for path := range paths {
		check(path, adminTok, http.StatusUnauthorized)
	}
}

// The first endpoint must not touch the database: a pool pointed at a listener
// sees no connection and no Acquire.
func TestServerMakesNoDatabaseCall(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var dialled atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			dialled.Add(1)
			c.Close()
		}
	}()
	pool, err := pgxpool.New(context.Background(), "postgres://u@"+ln.Addr().String()+"/x?sslmode=disable&pool_max_conns=7")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	tk := testTokens(t)
	s := New(Config{Pool: pool, Tokens: tk, Commit: "0123456789abcdef",
		Live:     &Live{Quizzes: func() (int, int) { return 2, 30 }, Lessons: func() (int, int) { return 1, 9 }},
		Services: []string{"identity", "site", "mail"},
		Healthy: func(ctx context.Context, name string) bool {
			if name == "mail" { // hangs: must be cut off
				<-ctx.Done()
				return false
			}
			return true
		}})
	tok, _ := tk.IssueAdmin(uuid.New(), "a@example.com")
	start := time.Now()
	rec := get(s.Routes(), "/api/admin/resources", tok)
	if d := time.Since(start); d > healthTimeout+2*time.Second {
		t.Errorf("took %v", d)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	var out serverDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Version == nil || *out.Version != "0123456" {
		t.Errorf("version %v", out.Version)
	}
	if want := []serviceDTO{{"identity", true}, {"site", true}, {"mail", false}}; !reflect.DeepEqual(out.Services, want) {
		t.Errorf("services %v", out.Services)
	}
	if out.Live != (liveDTO{2, 30, 1, 9}) {
		t.Errorf("live %+v", out.Live)
	}
	if out.DBPool != (poolDTO{Max: 7}) {
		t.Errorf("pool %+v", out.DBPool)
	}
	if out.Memory.GoHeapBytes == 0 || out.Goroutines == 0 {
		t.Error("no heap or goroutine count")
	}
	if st := pool.Stat(); st.AcquireCount() != 0 || st.EmptyAcquireCount() != 0 || st.NewConnsCount() != 0 || dialled.Load() != 0 {
		t.Errorf("the database was touched: %d acquires, %d connections", st.AcquireCount(), dialled.Load())
	}
}

func files(kv ...string) fstest.MapFS {
	m := fstest.MapFS{}
	for i := 0; i < len(kv); i += 2 {
		m[kv[i]] = &fstest.MapFile{Data: []byte(kv[i+1])}
	}
	return m
}

const procStatus = "Name:\tapp\nVmPeak:\t  900 kB\nVmRSS:\t  2048 kB\n"

func TestMemory(t *testing.T) {
	for name, tc := range map[string]struct {
		fs          fstest.MapFS
		used, limit int64 // 0 = null
	}{
		"v2 with a limit": {files("sys/fs/cgroup/memory.max", "536870912\n", "sys/fs/cgroup/memory.current", "1000\n", "proc/self/status", procStatus), 1000, 536870912},
		"v2 without the file cache": {files("sys/fs/cgroup/memory.max", "4096", "sys/fs/cgroup/memory.current", "1000",
			"sys/fs/cgroup/memory.stat", "anon 500\nfile 450\ninactive_file 300\nactive_file 150\n"), 700, 4096},
		"v2 with an unreadable stat": {files("sys/fs/cgroup/memory.max", "4096", "sys/fs/cgroup/memory.current", "1000",
			"sys/fs/cgroup/memory.stat", "inactive_file lots\n"), 1000, 4096},
		"v1 without the file cache": {files("sys/fs/cgroup/memory/memory.limit_in_bytes", "4096", "sys/fs/cgroup/memory/memory.usage_in_bytes", "1000",
			"sys/fs/cgroup/memory/memory.stat", "inactive_file 1\ntotal_inactive_file 400\n"), 600, 4096},
		"v2 unlimited":    {files("sys/fs/cgroup/memory.max", "max\n", "sys/fs/cgroup/memory.current", "1000\n", "proc/self/status", procStatus), 2048 * 1024, 0},
		"v1 with a limit": {files("sys/fs/cgroup/memory/memory.limit_in_bytes", "1048576\n", "sys/fs/cgroup/memory/memory.usage_in_bytes", "77\n"), 77, 1048576},
		"v1 unlimited":    {files("sys/fs/cgroup/memory/memory.limit_in_bytes", "9223372036854771712\n", "sys/fs/cgroup/memory/memory.usage_in_bytes", "77\n", "proc/self/status", procStatus), 2048 * 1024, 0},
		"no usage file":   {files("sys/fs/cgroup/memory.max", "4096\n", "proc/self/status", procStatus), 2048 * 1024, 4096},
		"nothing (macOS)": {files(), 0, 0},
		"garbage":         {files("sys/fs/cgroup/memory.max", "?", "proc/self/status", "VmRSS: x kB\n"), 0, 0},
	} {
		used, limit := newHost(tc.fs).memory()
		if deref(used) != tc.used || deref(limit) != tc.limit {
			t.Errorf("%s: used %d limit %d", name, deref(used), deref(limit))
		}
	}
}

// More cache than usage (the two files are read a moment apart) is 0, not less.
func TestMemoryNeverNegative(t *testing.T) {
	used, _ := newHost(files("sys/fs/cgroup/memory.max", "4096", "sys/fs/cgroup/memory.current", "100",
		"sys/fs/cgroup/memory.stat", "inactive_file 300\n")).memory()
	if used == nil || *used != 0 {
		t.Errorf("used = %v, want 0", used)
	}
}

func deref[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return v
}

func TestCPU(t *testing.T) {
	stat := func(user, system string) string {
		return "7 (my (odd) app) S 1 7 7 0 -1 4 1 2 3 4 " + user + " " + system + " 0 0 20 0 9 0 1\n"
	}
	const v2, v1 = "sys/fs/cgroup/cpu.stat", "sys/fs/cgroup/cpuacct/cpuacct.usage"
	for name, tc := range map[string]struct {
		before, after fstest.MapFS
		used, limit   float64
		null          bool // used is null
	}{
		"v2": {files("sys/fs/cgroup/cpu.max", "50000 100000", v2, "usage_usec 1000000\nuser_usec 5\n"),
			files(v2, "usage_usec 1100000\n"), 0.4, 0.5, false},
		"v2 without a limit": {files("sys/fs/cgroup/cpu.max", "max 100000", v2, "usage_usec 0\n"),
			files(v2, "usage_usec 250000\n"), 1, 0, false},
		"v1": {files("sys/fs/cgroup/cpu/cpu.cfs_quota_us", "200000", "sys/fs/cgroup/cpu/cpu.cfs_period_us", "100000", v1, "0"),
			files(v1, "125000000"), 0.5, 2, false},
		"the machine's root cgroup is not ours": {files(v2, "usage_usec 0\n", "proc/self/stat", stat("10", "10")),
			files(v2, "usage_usec 9000000\n", "proc/self/stat", stat("20", "15")), 0.6, 0, false},
		"counter went back": {files("sys/fs/cgroup/cpu.max", "max 100000", v2, "usage_usec 9\n"),
			files(v2, "usage_usec 1\n"), 0, 0, true},
		"nothing (macOS)": {files(), files(), 0, 0, true},
	} {
		h := newHost(tc.before)
		now := time.Unix(0, 0)
		h.now = func() time.Time { return now }
		h.wait = func(_ context.Context, d time.Duration) {
			now = now.Add(d)
			for k, v := range tc.after {
				tc.before[k] = v
			}
		}
		used, limit := h.cpu(context.Background())
		if deref(used) != tc.used || (used == nil) != tc.null || deref(limit) != tc.limit || (limit == nil) != (tc.limit == 0) {
			t.Errorf("%s: used %v limit %v", name, deref(used), deref(limit))
		}
	}
}

// cpuFixture is a host on a fake clock whose cgroup counter a test sets.
type cpuFixture struct {
	h     *host
	fs    fstest.MapFS
	now   time.Time
	waits int
	busy  float64 // cores in use while waiting
	spent float64 // CPU seconds
}

func newCPUFixture() *cpuFixture {
	f := &cpuFixture{fs: files("sys/fs/cgroup/cpu.max", "50000 100000"), now: time.Unix(1000, 0)}
	f.h = newHost(f.fs)
	f.h.now = func() time.Time { return f.now }
	f.h.wait = func(_ context.Context, d time.Duration) { f.waits++; f.pass(d, f.busy) }
	f.pass(0, 0)
	return f
}

// pass lets time go by with that many cores in use.
func (f *cpuFixture) pass(d time.Duration, cores float64) {
	f.now = f.now.Add(d)
	f.spent += d.Seconds() * cores
	f.fs["sys/fs/cgroup/cpu.stat"] = &fstest.MapFile{Data: fmt.Appendf(nil, "usage_usec %.0f\n", f.spent*1e6)}
}

func TestCPUAveragesBetweenPolls(t *testing.T) {
	f := newCPUFixture()
	check := func(what string, want float64, waits int) {
		t.Helper()
		used, limit := f.h.cpu(context.Background())
		if used == nil || !near(*used, want) || f.waits != waits || deref(limit) != 0.5 {
			t.Errorf("%s: %v cores after %d windows (limit %v), want %v after %d", what, deref(used), f.waits, deref(limit), want, waits)
		}
	}
	f.busy = 0.4
	check("first call", 0.4, 1)
	f.pass(10*time.Second, 0.02)
	check("the next poll", 0.02, 1)
	f.pass(time.Second, 0.5)
	check("another admin a second later", 0.02, 1)
	f.pass(9*time.Second, 0.1)
	check("averages from the older sample", 0.14, 1) // (1*0.5 + 9*0.1) / 10
	f.pass(2*time.Second, 0.3)
	check("exactly two seconds", 0.3, 1)
	f.pass(time.Minute, 0.2)
	check("exactly a minute", 0.2, 1)
	f.busy = 0.1
	f.pass(time.Minute+time.Second, 0.5)
	check("too old", 0.1, 2)
	f.pass(10*time.Second, 0)
	f.spent = 0 // the counter starts again
	f.pass(0, 0)
	check("a counter that went back", 0.1, 3)
}

func TestCPUWindowCutShort(t *testing.T) {
	f := newCPUFixture()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if used, _ := f.h.cpu(ctx); used != nil || f.h.last != nil {
		t.Errorf("a cancelled measurement gave %v", *used)
	}
}

func TestCPUParallelCallsShareOneWindow(t *testing.T) {
	f := newCPUFixture()
	f.busy = 0.25
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			if used, _ := f.h.cpu(context.Background()); used == nil || !near(*used, 0.25) {
				t.Errorf("used %v", deref(used))
			}
		})
	}
	wg.Wait()
	if f.waits != 1 {
		t.Errorf("%d windows, want 1", f.waits)
	}
}

// The health checks are requests to this process, so they must not run during
// the CPU window.
func TestCPUMeasuredBeforeHealthChecks(t *testing.T) {
	f := newCPUFixture()
	f.busy = 0.01
	tk := testTokens(t)
	var windows atomic.Int32
	s := New(Config{Tokens: tk, Services: []string{"identity", "site"}, Healthy: func(context.Context, string) bool {
		windows.Add(int32(f.waits))
		return true
	}})
	s.host = f.h
	tok, _ := tk.IssueAdmin(uuid.New(), "a@example.com")
	var out serverDTO
	if err := json.Unmarshal(get(s.Routes(), "/api/admin/resources", tok).Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if windows.Load() != 2 || len(out.Services) != 2 || !near(deref(out.CPU.UsedCores), 0.01) {
		t.Errorf("checks before the window: %d of 2 saw it done; cpu %v", windows.Load(), deref(out.CPU.UsedCores))
	}
}
