// Package resources is the backend of the admin page «Resurslar»: what this
// process uses, how big the database is, and Render's own numbers.
//
// Three endpoints, so that watching the server never wakes the database (Neon
// sleeps after 5 minutes without queries): the first one, which the page
// polls, reads memory only.
//
// It is not a service of its own: it describes the process it runs in, so only
// cmd/all has it. It owns no tables and writes nothing.
//
// Nothing here may return or log env values, the Render key, connection
// strings, query text or an upstream's raw error text. A number the platform
// doesn't give is null, never 0 or a guess.
package resources

import (
	"context"
	"net/http"
	"os"
	"runtime"
	"runtime/metrics"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// healthTimeout bounds the check of all services together.
const healthTimeout = 2 * time.Second

// Live is where the services that keep live state in memory leave their
// counters. Set the fields before serving.
type Live struct {
	Quizzes func() (quizzes, players int)
	Lessons func() (lessons, students int)
}

// Config is what the page reports on.
type Config struct {
	Pool   *pgxpool.Pool
	Tokens *auth.Tokens
	Live   *Live
	// Services are the names to report, in order; Healthy checks one.
	Services []string
	Healthy  func(ctx context.Context, name string) bool
	Commit   string // the deployed git commit, "" when unknown
	// RenderAPIKey and RenderServiceID may be empty (not_configured).
	RenderAPIKey    string
	RenderServiceID string
	// RenderBaseURL is for tests; empty means Render's own API.
	RenderBaseURL string
}

// Service holds the dependencies of every handler.
type Service struct {
	cfg       Config
	startedAt time.Time
	host      *host
	render    *renderClient
}

// New builds the service. Its creation time counts as the process's start.
func New(cfg Config) *Service {
	if cfg.Live == nil {
		cfg.Live = &Live{}
	}
	return &Service{
		cfg:       cfg,
		startedAt: time.Now(),
		host:      newHost(os.DirFS("/")),
		render:    newRenderClient(cfg.RenderBaseURL, cfg.RenderAPIKey, cfg.RenderServiceID),
	}
}

// Routes registers the endpoints.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", httpx.Health)
	mux.HandleFunc("GET /api/admin/resources", s.admin(s.server))
	mux.HandleFunc("GET /api/admin/resources/database", s.admin(s.database))
	mux.HandleFunc("GET /api/admin/resources/render", s.admin(s.renderNumbers))
	return mux
}

func (s *Service) admin(next http.HandlerFunc) http.HandlerFunc {
	h := s.cfg.Tokens.Require(func(w http.ResponseWriter, r *http.Request) {
		if !auth.IsAdmin(r) {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		next(w, r)
	})
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		h(w, r)
	}
}

func fail(w http.ResponseWriter, status int, code, message string) {
	httpx.JSON(w, status, map[string]string{"error": message, "code": code})
}

// stamp is a time as the page gets it: UTC, whole seconds.
func stamp(t time.Time) time.Time { return t.UTC().Truncate(time.Second) }

type memoryDTO struct {
	UsedBytes   *int64 `json:"usedBytes"`
	LimitBytes  *int64 `json:"limitBytes"`
	GoHeapBytes uint64 `json:"goHeapBytes"`
}

type cpuDTO struct {
	UsedCores  *float64 `json:"usedCores"`
	LimitCores *float64 `json:"limitCores"`
}

type serviceDTO struct {
	Name string `json:"name"`
	OK   bool   `json:"ok"`
}

type liveDTO struct {
	Quizzes        int `json:"quizzes"`
	QuizPlayers    int `json:"quizPlayers"`
	Lessons        int `json:"lessons"`
	LessonStudents int `json:"lessonStudents"`
}

type poolDTO struct {
	Open  int32 `json:"open"`
	InUse int32 `json:"inUse"`
	Max   int32 `json:"max"`
}

type serverDTO struct {
	TakenAt       time.Time    `json:"takenAt"`
	StartedAt     time.Time    `json:"startedAt"`
	UptimeSeconds int64        `json:"uptimeSeconds"`
	Version       *string      `json:"version"`
	Memory        memoryDTO    `json:"memory"`
	CPU           cpuDTO       `json:"cpu"`
	Goroutines    int          `json:"goroutines"`
	Services      []serviceDTO `json:"services"`
	Live          liveDTO      `json:"live"`
	DBPool        poolDTO      `json:"dbPool"`
}

// server reports on this process. The page polls it, so it must never query
// the database or take a connection from the pool: Stat only reads counters,
// and the services' /healthz is memory-only too.
func (s *Service) server(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	out := serverDTO{
		TakenAt:       stamp(now),
		StartedAt:     stamp(s.startedAt),
		UptimeSeconds: int64(now.Sub(s.startedAt).Seconds()),
		Version:       shortCommit(s.cfg.Commit),
		Goroutines:    runtime.NumGoroutine(),
	}
	out.Memory.UsedBytes, out.Memory.LimitBytes = s.host.memory()
	out.Memory.GoHeapBytes = goHeap()
	if s.cfg.Live.Quizzes != nil {
		out.Live.Quizzes, out.Live.QuizPlayers = s.cfg.Live.Quizzes()
	}
	if s.cfg.Live.Lessons != nil {
		out.Live.Lessons, out.Live.LessonStudents = s.cfg.Live.Lessons()
	}
	if s.cfg.Pool != nil {
		st := s.cfg.Pool.Stat()
		out.DBPool = poolDTO{Open: st.TotalConns(), InUse: st.AcquiredConns(), Max: st.MaxConns()}
	}
	// CPU first: it may measure for a moment, and the health checks (nine
	// requests to this very process) would show up in it.
	out.CPU.UsedCores, out.CPU.LimitCores = s.host.cpu(r.Context())
	out.Services = s.checkServices(r.Context())
	httpx.JSON(w, http.StatusOK, out)
}

func (s *Service) checkServices(ctx context.Context) []serviceDTO {
	ctx, cancel := context.WithTimeout(ctx, healthTimeout)
	defer cancel()
	out := make([]serviceDTO, len(s.cfg.Services))
	var wg sync.WaitGroup
	for i, name := range s.cfg.Services {
		wg.Go(func() { out[i] = serviceDTO{Name: name, OK: s.cfg.Healthy(ctx, name)} })
	}
	wg.Wait()
	return out
}

// goHeap is the memory held by live and not yet swept Go objects. Unlike
// runtime.ReadMemStats, reading it doesn't stop the program.
func goHeap() uint64 {
	sample := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(sample)
	if sample[0].Value.Kind() != metrics.KindUint64 {
		return 0
	}
	return sample[0].Value.Uint64()
}

// shortCommit is the first 7 characters, or nil when there is no commit.
func shortCommit(commit string) *string {
	if commit == "" {
		return nil
	}
	if len(commit) > 7 {
		commit = commit[:7]
	}
	return &commit
}
