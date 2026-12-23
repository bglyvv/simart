package resources

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"simart/internal/platform/httpx"
)

const (
	renderAPI      = "https://api.render.com/v1"
	renderTimeout  = 10 * time.Second // for all of one range's requests together
	renderCacheFor = time.Minute
	// Failures are kept only briefly, so that the refresh button can recover.
	renderCacheFailureFor = 10 * time.Second
	renderMaxBody         = 8 << 20
)

// Statuses of Render's part of the page.
const (
	statusOK            = "ok"
	statusNotConfigured = "not_configured"
	statusUnauthorized  = "unauthorized"
	statusUnavailable   = "unavailable"
)

// renderRange is a time range and the width of one point on its charts (at
// most about 200 points; Render's smallest resolution is 30 seconds).
type renderRange struct {
	span, step time.Duration
}

const defaultRange = "24h"

var renderRanges = map[string]renderRange{
	"1h":  {time.Hour, 30 * time.Second},
	"24h": {24 * time.Hour, 10 * time.Minute},
	"7d":  {7 * 24 * time.Hour, time.Hour},
}

type renderServiceDTO struct {
	Name         string `json:"name"`
	Plan         string `json:"plan"`
	Region       string `json:"region"`
	Suspended    bool   `json:"suspended"`
	DashboardURL string `json:"dashboardUrl"`
}

type deployDTO struct {
	Status     string     `json:"status"`
	Trigger    *string    `json:"trigger"`
	Commit     *string    `json:"commit"`
	Message    *string    `json:"message"`
	CreatedAt  time.Time  `json:"createdAt"`
	FinishedAt *time.Time `json:"finishedAt"`
}

type pointDTO struct {
	T time.Time `json:"t"`
	V float64   `json:"v"`
}

// gaugeDTO is a level with a limit (memory, CPU); totalDTO is an amount that
// adds up (bandwidth, requests).
type gaugeDTO struct {
	Unit   string     `json:"unit"`
	Limit  *float64   `json:"limit"`
	Points []pointDTO `json:"points"`
}

type totalDTO struct {
	Unit   string     `json:"unit"`
	Total  float64    `json:"total"`
	Points []pointDTO `json:"points"`
}

type renderMetricsDTO struct {
	Memory    *gaugeDTO `json:"memory"`
	CPU       *gaugeDTO `json:"cpu"`
	Bandwidth *totalDTO `json:"bandwidth"`
	Requests  *totalDTO `json:"requests"`
}

type renderDTO struct {
	Status  string            `json:"status"`
	TakenAt time.Time         `json:"takenAt"`
	Range   string            `json:"range"`
	Service *renderServiceDTO `json:"service"`
	Deploys []deployDTO       `json:"deploys"` // nil = null
	Metrics renderMetricsDTO  `json:"metrics"`
}

// renderNumbers reports what Render says about this service.
func (s *Service) renderNumbers(w http.ResponseWriter, r *http.Request) {
	name := defaultRange
	if v, ok := r.URL.Query()["range"]; ok {
		name = v[0]
	}
	if _, ok := renderRanges[name]; !ok {
		fail(w, http.StatusBadRequest, "bad_range", "Yanlış zaman aralığı.")
		return
	}
	out := s.render.get(r.Context(), name)
	if out == nil {
		return // the client went away
	}
	httpx.JSON(w, http.StatusOK, out)
}

// renderClient reads one service from Render's API and keeps each range's
// answer for a minute (a failure for 10 seconds), with one fetch at a time per range.
type renderClient struct {
	base, key, serviceID string
	http                 *http.Client
	now                  func() time.Time
	timeout              time.Duration

	mu      sync.Mutex
	fetches map[string]*renderFetch // the latest one of each range
}

// renderFetch is a running or finished fetch; out and at are set before done
// is closed.
type renderFetch struct {
	done chan struct{}
	out  *renderDTO
	at   time.Time
}

func newRenderClient(base, key, serviceID string) *renderClient {
	if base == "" {
		base = renderAPI
	}
	return &renderClient{
		base: base, key: key, serviceID: serviceID, now: time.Now, timeout: renderTimeout,
		// Never follow a redirect: the API has none, and the key must not
		// reach another host.
		http: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
		fetches: map[string]*renderFetch{},
	}
}

// get returns a range's numbers, or nil when ctx ends first.
func (c *renderClient) get(ctx context.Context, name string) *renderDTO {
	if c.key == "" || c.serviceID == "" {
		return &renderDTO{Status: statusNotConfigured, TakenAt: stamp(c.now()), Range: name}
	}
	f := c.current(name)
	select {
	case <-f.done:
		return f.out
	case <-ctx.Done():
		return nil
	}
}

func (c *renderClient) current(name string) *renderFetch {
	c.mu.Lock()
	defer c.mu.Unlock()
	if f := c.fetches[name]; f != nil {
		select {
		case <-f.done:
			keep := renderCacheFor
			if f.out.Status != statusOK {
				keep = renderCacheFailureFor
			}
			if c.now().Sub(f.at) < keep {
				return f
			}
		default:
			return f // still running: share it
		}
	}
	f := &renderFetch{done: make(chan struct{})}
	c.fetches[name] = f
	go func() {
		defer close(f.done)
		// Not the caller's context: others may be waiting for the same fetch.
		ctx, cancel := context.WithTimeout(context.Background(), c.timeout)
		defer cancel()
		f.out = c.fetch(ctx, name)
		f.at = c.now()
	}()
	return f
}

// fetch asks for every part at once; a part that fails stays null.
func (c *renderClient) fetch(ctx context.Context, name string) *renderDTO {
	rg := renderRanges[name]
	end := stamp(c.now())
	out := &renderDTO{TakenAt: end, Range: name}
	service := "/services/" + url.PathEscape(c.serviceID)
	window := url.Values{
		"resource":  {c.serviceID},
		"startTime": {end.Add(-rg.span).Format(time.RFC3339)},
		"endTime":   {end.Format(time.RFC3339)},
	}
	// Bandwidth is always hourly; that endpoint has no resolution parameter.
	stepped := url.Values{"resolutionSeconds": {strconv.Itoa(int(rg.step.Seconds()))}}
	for k, v := range window {
		stepped[k] = v
	}

	var (
		wg                    sync.WaitGroup
		serviceErr            error
		memory, cpu           []pointDTO
		memoryLimit, cpuLimit []pointDTO
		bandwidth, requests   []pointDTO
	)
	wg.Go(func() { out.Service, serviceErr = c.service(ctx, service) })
	wg.Go(func() { out.Deploys = c.deploys(ctx, service+"/deploys") })
	series := func(dst *[]pointDTO, metric string, q url.Values, units map[string]float64, merge func(a, b float64) float64) {
		wg.Go(func() { *dst = c.metric(ctx, metric, q, units, rg.step, merge) })
	}
	series(&memory, "memory", stepped, byteUnits, larger)
	series(&memoryLimit, "memory-limit", stepped, byteUnits, larger)
	series(&cpu, "cpu", stepped, coreUnits, larger)
	series(&cpuLimit, "cpu-limit", stepped, coreUnits, larger)
	series(&bandwidth, "bandwidth", window, byteUnits, sum)
	series(&requests, "http-requests", stepped, countUnits, sum)
	wg.Wait()

	out.Status = renderStatus(serviceErr)
	out.Metrics = renderMetricsDTO{
		Memory:    gauge("bytes", memory, memoryLimit),
		CPU:       gauge("cores", cpu, cpuLimit),
		Bandwidth: total("bytes", bandwidth),
		Requests:  total("count", requests),
	}
	return out
}

func gauge(unit string, points, limit []pointDTO) *gaugeDTO {
	if len(points) == 0 {
		return nil
	}
	g := &gaugeDTO{Unit: unit, Points: points}
	if len(limit) > 0 {
		g.Limit = &limit[len(limit)-1].V // the one in force now
	}
	return g
}

func total(unit string, points []pointDTO) *totalDTO {
	if len(points) == 0 {
		return nil
	}
	t := &totalDTO{Unit: unit, Points: points}
	for _, p := range points {
		t.Total += p.V
	}
	return t
}

func (c *renderClient) service(ctx context.Context, path string) (*renderServiceDTO, error) {
	var in struct {
		Name           string `json:"name"`
		Suspended      string `json:"suspended"`
		DashboardURL   string `json:"dashboardUrl"`
		ServiceDetails struct {
			Plan   string `json:"plan"`
			Region string `json:"region"`
		} `json:"serviceDetails"`
	}
	err := c.getJSON(ctx, path, nil, &in)
	if err == nil && in.Name == "" {
		err = errBadAnswer
	}
	if err != nil {
		logRender("service", err)
		return nil, err
	}
	// The page makes a link of it.
	if u, err := url.Parse(in.DashboardURL); err != nil || u.Scheme != "https" {
		in.DashboardURL = ""
	}
	return &renderServiceDTO{Name: in.Name, Plan: in.ServiceDetails.Plan, Region: in.ServiceDetails.Region,
		Suspended: in.Suspended == "suspended", DashboardURL: in.DashboardURL}, nil
}

func (c *renderClient) deploys(ctx context.Context, path string) []deployDTO {
	var in []struct {
		Deploy struct {
			Status  string `json:"status"`
			Trigger string `json:"trigger"`
			Commit  struct {
				ID      string `json:"id"`
				Message string `json:"message"`
			} `json:"commit"`
			CreatedAt  *time.Time `json:"createdAt"`
			FinishedAt *time.Time `json:"finishedAt"`
		} `json:"deploy"`
	}
	if err := c.getJSON(ctx, path, url.Values{"limit": {"5"}}, &in); err != nil {
		logRender("deploys", err)
		return nil
	}
	out := []deployDTO{}
	for _, item := range in {
		d := item.Deploy
		if d.CreatedAt == nil || len(out) == 5 {
			continue
		}
		message, _, _ := strings.Cut(strings.TrimSpace(d.Commit.Message), "\n")
		dto := deployDTO{Status: d.Status, Trigger: orNil(d.Trigger), Commit: shortCommit(d.Commit.ID),
			Message: orNil(strings.TrimSpace(message)), CreatedAt: stamp(*d.CreatedAt)}
		if d.FinishedAt != nil {
			t := stamp(*d.FinishedAt)
			dto.FinishedAt = &t
		}
		out = append(out, dto)
	}
	return out
}

func orNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// Render's documentation gives only "GB" as an example unit; live answers have
// "mb" (bandwidth) and "unitless" (requests). All-lower-case names are bytes too,
// but mixed case still matters: "Mb" would be megabits and stays unknown. KB, MB
// and GB are decimal in either spelling.
var (
	byteUnits = map[string]float64{"bytes": 1, "byte": 1, "B": 1,
		"kb": 1e3, "mb": 1e6, "gb": 1e9, "tb": 1e12,
		"kB": 1e3, "KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12,
		"KiB": 1 << 10, "MiB": 1 << 20, "GiB": 1 << 30, "TiB": 1 << 40}
	coreUnits = map[string]float64{"cores": 1, "core": 1, "cpu": 1, "cpus": 1, "CPU": 1, "CPUs": 1,
		"vCPU": 1, "vCPUs": 1, "millicores": 1e-3, "mCPU": 1e-3, "m": 1e-3}
	countUnits = map[string]float64{"count": 1, "requests": 1, "request": 1, "unitless": 1}
)

func sum(a, b float64) float64    { return a + b }
func larger(a, b float64) float64 { return max(a, b) }

// metric loads one metric and merges its series (one per instance or status
// code) into one, with a point per step. nil: failed, an unknown unit, or
// Render has no data (it doesn't say whether that means "none" or "not in your
// plan").
func (c *renderClient) metric(ctx context.Context, name string, q url.Values, units map[string]float64, step time.Duration, merge func(a, b float64) float64) []pointDTO {
	var in []struct {
		Unit   string `json:"unit"`
		Values []struct {
			Timestamp time.Time `json:"timestamp"`
			Value     *float64  `json:"value"`
		} `json:"values"`
	}
	if err := c.getJSON(ctx, "/metrics/"+name, q, &in); err != nil {
		logRender(name, err)
		return nil
	}
	byTime := map[int64]float64{}
	width := int64(step.Seconds())
	for _, series := range in {
		if len(series.Values) == 0 {
			continue
		}
		factor, ok := units[series.Unit]
		if !ok {
			unit := series.Unit
			if len(unit) > 40 {
				unit = unit[:40]
			}
			slog.Warn("resources: unknown Render unit", "part", name, "unit", unit)
			return nil
		}
		for _, v := range series.Values {
			if v.Value == nil {
				continue
			}
			t := v.Timestamp.Unix()
			t -= t % width
			if old, ok := byTime[t]; ok {
				byTime[t] = merge(old, *v.Value*factor)
			} else {
				byTime[t] = *v.Value * factor
			}
		}
	}
	out := make([]pointDTO, 0, len(byTime))
	for t, v := range byTime {
		out = append(out, pointDTO{T: time.Unix(t, 0).UTC(), V: v})
	}
	slices.SortFunc(out, func(a, b pointDTO) int { return a.T.Compare(b.T) })
	return out
}

// Errors carry no upstream text, so they are safe to log.
var errBadAnswer = errors.New("unexpected answer")

type renderHTTPError int

func (e renderHTTPError) Error() string { return "status " + strconv.Itoa(int(e)) }

func renderStatus(err error) string {
	var code renderHTTPError
	switch {
	case err == nil:
		return statusOK
	case errors.As(err, &code) && (code == http.StatusUnauthorized || code == http.StatusForbidden):
		return statusUnauthorized
	}
	return statusUnavailable
}

func logRender(part string, err error) {
	slog.Warn("resources: Render request failed", "part", part, "reason", err.Error())
}

func (c *renderClient) getJSON(ctx context.Context, path string, q url.Values, dst any) error {
	target := c.base + path
	if len(q) > 0 {
		target += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return errBadAnswer
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return transportError(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return renderHTTPError(resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, renderMaxBody))
	if err != nil {
		return transportError(err)
	}
	if json.Unmarshal(body, dst) != nil {
		return errBadAnswer
	}
	return nil
}

// transportError drops the original text, which names the URL.
func transportError(err error) error {
	var ne net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
		return errors.New("timeout")
	}
	return errors.New("network")
}
