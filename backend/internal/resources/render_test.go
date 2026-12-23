package resources

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

const (
	testKey     = "rnd_TOPSECRETKEY"
	testService = "srv-test1"
)

var testNow = time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)

// fakeRender answers with canned bodies by path ("/services/srv-test1",
// "/metrics/cpu", ...). A body "!503" is that status with a secret-looking text.
type fakeRender struct {
	*httptest.Server
	mu      sync.Mutex
	answers map[string]string
	hits    map[string]int
	queries map[string]string
	bad     []string
}

func seriesJSON(unit string, series ...[]float64) string {
	type value struct {
		Timestamp time.Time `json:"timestamp"`
		Value     float64   `json:"value"`
	}
	type one struct {
		Labels []any   `json:"labels"`
		Unit   string  `json:"unit"`
		Values []value `json:"values"`
	}
	out := []one{}
	for i, s := range series {
		o := one{Unit: unit, Labels: []any{}}
		for j, v := range s { // ten minutes apart, each series a few seconds off
			o.Values = append(o.Values, value{testNow.Add(time.Duration(j-len(s))*10*time.Minute + time.Duration(i)*time.Second), v})
		}
		out = append(out, o)
	}
	b, _ := json.Marshal(out)
	return string(b)
}

func newFakeRender(t *testing.T) *fakeRender {
	t.Helper()
	f := &fakeRender{hits: map[string]int{}, queries: map[string]string{}, answers: map[string]string{
		"/services/" + testService: `{"id":"srv-test1","name":"simart-test","ownerId":"tea-hidden","suspended":"not_suspended",
			"dashboardUrl":"https://dashboard.render.com/web/srv-test1","serviceDetails":{"plan":"starter","region":"frankfurt","url":"https://x"}}`,
		"/services/" + testService + "/deploys": `[
			{"cursor":"a","deploy":{"id":"dep-1","status":"live","trigger":"new_commit","createdAt":"2026-12-23T10:00:00.123456Z","finishedAt":"2026-12-23T10:03:00Z",
			 "commit":{"id":"0123456789abcdef","message":"First line\n\nBody with details"}}},
			{"cursor":"b","deploy":{"id":"dep-2","status":"build_in_progress","createdAt":"2026-12-23T09:00:00Z"}}]`,
		"/metrics/memory":        seriesJSON("bytes", []float64{100, 200}, []float64{150, 50}),
		"/metrics/memory-limit":  seriesJSON("MB", []float64{256, 512}),
		"/metrics/cpu":           seriesJSON("cpu", []float64{0.1, 0.2}, []float64{0.05, 0.3}),
		"/metrics/cpu-limit":     seriesJSON("cpu", []float64{0.5}),
		"/metrics/bandwidth":     seriesJSON("GB", []float64{0.5, 0.25}),
		"/metrics/http-requests": seriesJSON("requests", []float64{10, 20}, []float64{1, 2}, []float64{0, 3}),
	}}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.hits[r.URL.Path]++
		f.queries[r.URL.Path] = r.URL.RawQuery
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+testKey {
			f.bad = append(f.bad, r.Method+" "+r.URL.Path)
		}
		body, ok := f.answers[r.URL.Path]
		if !ok {
			body = "!404"
		}
		var code int
		if n, _ := fmt.Sscanf(body, "!%d", &code); n == 1 {
			w.WriteHeader(code)
			fmt.Fprintf(w, `{"message":"upstream says %s"}`, testKey)
			return
		}
		fmt.Fprint(w, body)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeRender) set(path, body string) {
	f.mu.Lock()
	f.answers[path] = body
	f.mu.Unlock()
}

func (f *fakeRender) total() (n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, h := range f.hits {
		n += h
	}
	return n
}

func (f *fakeRender) client() *renderClient {
	c := newRenderClient(f.URL, testKey, testService)
	c.now = func() time.Time { return testNow }
	return c
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

func TestRenderAllParts(t *testing.T) {
	f := newFakeRender(t)
	out := f.client().get(context.Background(), "24h")
	if out.Status != statusOK || out.Range != "24h" || !out.TakenAt.Equal(testNow) {
		t.Fatalf("%+v", out)
	}
	if *out.Service != (renderServiceDTO{"simart-test", "starter", "frankfurt", false, "https://dashboard.render.com/web/srv-test1"}) {
		t.Errorf("service %+v", out.Service)
	}
	if len(out.Deploys) != 2 {
		t.Fatalf("deploys %+v", out.Deploys)
	}
	d := out.Deploys[0]
	if d.Status != "live" || deref(d.Trigger) != "new_commit" || deref(d.Commit) != "0123456" || deref(d.Message) != "First line" || d.FinishedAt == nil {
		t.Errorf("deploy %+v", d)
	}
	if d := out.Deploys[1]; d.Trigger != nil || d.Commit != nil || d.Message != nil || d.FinishedAt != nil {
		t.Errorf("a deploy without details: %+v", d)
	}
	m := out.Metrics
	if m.Memory.Unit != "bytes" || len(m.Memory.Points) != 2 || m.Memory.Points[0].V != 150 || m.Memory.Points[1].V != 200 || *m.Memory.Limit != 512e6 {
		t.Errorf("memory (max of instances, latest limit) %+v", m.Memory)
	}
	if m.CPU.Unit != "cores" || !near(m.CPU.Points[0].V, 0.1) || !near(m.CPU.Points[1].V, 0.3) || *m.CPU.Limit != 0.5 {
		t.Errorf("cpu %+v", m.CPU)
	}
	if m.Bandwidth.Unit != "bytes" || !near(m.Bandwidth.Total, 0.75e9) {
		t.Errorf("bandwidth %+v", m.Bandwidth)
	}
	if m.Requests.Unit != "count" || m.Requests.Total != 36 || m.Requests.Points[0].V != 11 || m.Requests.Points[1].V != 25 {
		t.Errorf("requests (sum of status codes) %+v", m.Requests)
	}
	if !m.Requests.Points[0].T.Equal(testNow.Add(-20 * time.Minute)) {
		t.Errorf("first point at %v", m.Requests.Points[0].T)
	}
	if len(f.bad) > 0 {
		t.Errorf("bad requests: %v", f.bad)
	}
	if q := f.queries["/metrics/cpu"]; q != "endTime=2026-12-23T12%3A00%3A00Z&resolutionSeconds=600&resource=srv-test1&startTime=2026-12-22T12%3A00%3A00Z" {
		t.Errorf("cpu query %s", q)
	}
	if q := f.queries["/services/"+testService+"/deploys"]; q != "limit=5" {
		t.Errorf("deploys query %s", q)
	}
	b, _ := json.Marshal(out)
	if strings.Contains(string(b), "tea-hidden") || strings.Contains(string(b), "Body with") {
		t.Errorf("too much passed on: %s", b)
	}
}

func TestRenderStatusesAndSecrets(t *testing.T) {
	logs := captureLogs(t)
	for answer, want := range map[string]string{
		"!401": statusUnauthorized, "!403": statusUnauthorized,
		"!404": statusUnavailable, "!429": statusUnavailable, "!500": statusUnavailable, "!503": statusUnavailable,
		"not json": statusUnavailable, "{}": statusUnavailable,
	} {
		f := newFakeRender(t)
		f.set("/services/"+testService, answer)
		out := f.client().get(context.Background(), "1h")
		if out.Status != want || out.Service != nil {
			t.Errorf("%s: status %s, service %v", answer, out.Status, out.Service)
		}
		if out.Deploys == nil || out.Metrics.Memory == nil {
			t.Errorf("%s: the other parts should still load", answer)
		}
		if b, _ := json.Marshal(out); strings.Contains(string(b), testKey) {
			t.Errorf("%s: key in the response", answer)
		}
	}
	// Nobody there at all.
	c := newRenderClient("http://127.0.0.1:1", testKey, testService)
	if out := c.get(context.Background(), "1h"); out.Status != statusUnavailable || out.Deploys != nil || out.Metrics != (renderMetricsDTO{}) {
		t.Errorf("no server: %+v", out)
	}
	if l := logs.String(); strings.Contains(l, testKey) || strings.Contains(l, "upstream says") || strings.Contains(l, "127.0.0.1") {
		t.Errorf("the log has the key, upstream text or a URL: %s", l)
	} else if !strings.Contains(l, "status 503") || !strings.Contains(l, "network") {
		t.Errorf("failures weren't logged: %s", l)
	}
}

func TestRenderPartialFailures(t *testing.T) {
	logs := captureLogs(t)
	f := newFakeRender(t)
	f.set("/services/"+testService+"/deploys", "!500")
	f.set("/metrics/memory-limit", "!404")
	f.set("/metrics/cpu", seriesJSON("bananas", []float64{1}))
	f.set("/metrics/bandwidth", "[]")
	f.set("/metrics/http-requests", "!400")
	out := f.client().get(context.Background(), "24h")
	m := out.Metrics
	if out.Status != statusOK || out.Deploys != nil || m.CPU != nil || m.Bandwidth != nil || m.Requests != nil {
		t.Errorf("%+v", out)
	}
	if m.Memory == nil || m.Memory.Limit != nil {
		t.Errorf("memory without its limit: %+v", m.Memory)
	}
	if !strings.Contains(logs.String(), "bananas") {
		t.Error("the unknown unit wasn't logged")
	}
	b, _ := json.Marshal(out)
	for _, want := range []string{`"deploys":null`, `"cpu":null`, `"bandwidth":null`, `"requests":null`, `"limit":null`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("no %s in %s", want, b)
		}
	}
	f.set("/services/"+testService+"/deploys", "[]") // none yet is a list, not null
	if out := f.client().get(context.Background(), "24h"); out.Deploys == nil {
		t.Error("an empty deploy list became null")
	}
}

func TestRenderUnits(t *testing.T) {
	for unit, want := range map[string]float64{"bytes": 2, "KB": 2e3, "MB": 2e6, "GB": 2e9, "kb": 2e3, "mb": 2e6, "gb": 2e9, "tb": 2e12, "KiB": 2048, "MiB": 2 << 20, "GiB": 2 << 30} {
		f := newFakeRender(t)
		f.set("/metrics/memory", seriesJSON(unit, []float64{2}))
		if m := f.client().get(context.Background(), "24h").Metrics.Memory; m == nil || m.Points[0].V != want {
			t.Errorf("%s: %+v", unit, m)
		}
	}
	f := newFakeRender(t)
	f.set("/metrics/memory", seriesJSON("Mb", []float64{2})) // megabits
	f.set("/metrics/cpu", seriesJSON("millicores", []float64{250}))
	m := f.client().get(context.Background(), "24h").Metrics
	if m.Memory != nil || !near(m.CPU.Points[0].V, 0.25) {
		t.Errorf("%+v %+v", m.Memory, m.CPU)
	}
}

// The units Render's live API answers with (seen on 2026-12-23).
func TestRenderLiveUnits(t *testing.T) {
	logs := captureLogs(t)
	f := newFakeRender(t)
	f.set("/metrics/bandwidth", seriesJSON("mb", []float64{1.5, 0.25}))
	f.set("/metrics/http-requests", seriesJSON("unitless", []float64{10, 20}, []float64{1, 2}, []float64{0, 3}))
	m := f.client().get(context.Background(), "24h").Metrics
	if m.Bandwidth == nil || m.Bandwidth.Unit != "bytes" || !near(m.Bandwidth.Total, 1.75e6) {
		t.Errorf("bandwidth %+v", m.Bandwidth)
	}
	if m.Requests == nil || m.Requests.Unit != "count" || m.Requests.Total != 36 || m.Requests.Points[0].V != 11 || m.Requests.Points[1].V != 25 {
		t.Errorf("requests (sum of status codes) %+v", m.Requests)
	}
	if l := logs.String(); l != "" {
		t.Errorf("logged: %s", l)
	}
	f = newFakeRender(t) // "unitless" says nothing about bytes or cores
	f.set("/metrics/memory", seriesJSON("unitless", []float64{1}))
	f.set("/metrics/cpu", seriesJSON("unitless", []float64{1}))
	if m := f.client().get(context.Background(), "24h").Metrics; m.Memory != nil || m.CPU != nil {
		t.Errorf("unitless memory %+v, cpu %+v", m.Memory, m.CPU)
	}
}

// However many points Render sends, a chart gets at most about 200, and no
// request is lost from the total.
func TestRenderPointCount(t *testing.T) {
	for name, rg := range renderRanges {
		var values []string
		n := int(rg.span / (10 * time.Second))
		for i := range n {
			values = append(values, fmt.Sprintf(`{"timestamp":%q,"value":1}`, testNow.Add(-time.Duration(i+1)*10*time.Second).Format(time.RFC3339)))
		}
		f := newFakeRender(t)
		f.set("/metrics/http-requests", `[{"labels":[],"unit":"count","values":[`+strings.Join(values, ",")+`]}]`)
		r := f.client().get(context.Background(), name).Metrics.Requests
		if r == nil || len(r.Points) > 200 || len(r.Points) < 100 || r.Total != float64(n) {
			t.Errorf("%s: %d points", name, len(r.Points))
		}
	}
}

func TestRenderCacheAndSingleFlight(t *testing.T) {
	f := newFakeRender(t)
	c := f.client()
	var offset atomic.Int64
	c.now = func() time.Time { return testNow.Add(time.Duration(offset.Load())) }
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() { c.get(context.Background(), "24h") })
	}
	wg.Wait()
	const perFetch = 8
	if n := f.total(); n != perFetch {
		t.Fatalf("20 parallel calls made %d requests, want %d", n, perFetch)
	}
	offset.Store(int64(59 * time.Second))
	c.get(context.Background(), "24h")
	if n := f.total(); n != perFetch {
		t.Errorf("not cached: %d requests", n)
	}
	c.get(context.Background(), "7d")
	if n := f.total(); n != 2*perFetch {
		t.Errorf("another range: %d requests", n)
	}
	offset.Store(int64(61 * time.Second))
	c.get(context.Background(), "24h")
	if n := f.total(); n != 3*perFetch {
		t.Errorf("after a minute: %d requests", n)
	}
}

func TestRenderFailuresAreCachedBriefly(t *testing.T) {
	for _, answer := range []string{"!401", "!503"} {
		f := newFakeRender(t)
		path := "/services/" + testService
		good := f.answers[path]
		f.set(path, answer)
		c := f.client()
		var offset time.Duration
		c.now = func() time.Time { return testNow.Add(offset) }
		ask := func(after time.Duration, status string, fetches int) {
			t.Helper()
			offset = after
			if got := c.get(context.Background(), "24h").Status; got != status {
				t.Errorf("%s after %v: status %s, want %s", answer, after, got, status)
			}
			if n := f.total(); n != fetches*8 {
				t.Errorf("%s after %v: %d requests, want %d", answer, after, n, fetches*8)
			}
		}
		failed := c.get(context.Background(), "24h").Status
		f.set(path, good)
		ask(9*time.Second, failed, 1)
		ask(11*time.Second, statusOK, 2)
		ask(70*time.Second, statusOK, 2) // a good answer is kept for a minute
		ask(72*time.Second, statusOK, 3)
	}
}

func TestRenderTimeout(t *testing.T) {
	block := make(chan struct{})
	f := newFakeRender(t)
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/metrics/") {
			select {
			case <-block:
			case <-r.Context().Done():
			}
			return
		}
		f.Config.Handler.ServeHTTP(w, r)
	}))
	defer slow.Close()
	defer close(block)
	c := newRenderClient(slow.URL, testKey, testService)
	c.timeout = 300 * time.Millisecond

	// A caller who leaves doesn't end the fetch for the others.
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if out := c.get(gone, "1h"); out != nil {
		t.Errorf("a caller who left got %+v", out)
	}
	start := time.Now()
	out := c.get(context.Background(), "1h")
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("took %v", d)
	}
	if out.Status != statusOK || out.Service == nil || out.Deploys == nil || out.Metrics != (renderMetricsDTO{}) {
		t.Errorf("%+v", out)
	}
}

func TestRenderNeverFollowsRedirects(t *testing.T) {
	var reached atomic.Bool
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached.Store(true) }))
	defer other.Close()
	first := httptest.NewServer(http.RedirectHandler(other.URL, http.StatusFound))
	defer first.Close()
	out := newRenderClient(first.URL, testKey, testService).get(context.Background(), "1h")
	if out.Status != statusUnavailable || reached.Load() {
		t.Errorf("status %s, redirect followed: %v", out.Status, reached.Load())
	}
}

func TestRenderEndpoint(t *testing.T) {
	f := newFakeRender(t)
	tk := testTokens(t)
	tok, _ := tk.IssueAdmin(uuid.New(), "a@example.com")
	call := func(key, id, query string) (int, map[string]any) {
		h := New(Config{Tokens: tk, RenderAPIKey: key, RenderServiceID: id, RenderBaseURL: f.URL}).Routes()
		rec := get(h, "/api/admin/resources/render"+query, tok)
		var body map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body
	}
	for _, q := range []string{"?range=2h", "?range=", "?range=24H"} {
		if code, body := call(testKey, testService, q); code != http.StatusBadRequest || body["code"] != "bad_range" || body["error"] == "" {
			t.Errorf("%s: %d %v", q, code, body)
		}
	}
	for _, cfg := range [][2]string{{"", testService}, {testKey, ""}, {"", ""}} {
		code, body := call(cfg[0], cfg[1], "")
		m, _ := body["metrics"].(map[string]any)
		if code != 200 || body["status"] != statusNotConfigured || body["range"] != "24h" || body["service"] != nil || body["deploys"] != nil || len(m) != 4 {
			t.Errorf("%v: %d %v", cfg, code, body)
		}
	}
	if f.total() != 0 {
		t.Errorf("%d requests to Render without a full configuration or a valid range", f.total())
	}
	if code, body := call(testKey, testService, "?range=7d"); code != 200 || body["status"] != statusOK || body["range"] != "7d" {
		t.Errorf("7d: %d %v", code, body)
	}
}
