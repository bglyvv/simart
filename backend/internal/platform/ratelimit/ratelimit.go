// Package ratelimit is a fixed-window limiter per key (client IP), the same
// policy ASP.NET's FixedWindowRateLimiter applied to the contact form.
//
// State is in memory, so each service instance counts on its own. That is
// fine for one instance; with several, move this to Redis.
package ratelimit

import (
	"net/http"
	"sync"
	"time"
)

// Limiter allows Limit requests per Window per key.
type Limiter struct {
	Limit  int
	Window time.Duration

	mu      sync.Mutex
	windows map[string]*window
	now     func() time.Time
}

type window struct {
	start time.Time
	count int
}

// New returns a Limiter.
func New(limit int, per time.Duration) *Limiter {
	return &Limiter{Limit: limit, Window: per, windows: map[string]*window{}, now: time.Now}
}

// Allow counts one request for key and reports whether it is within the limit.
func (l *Limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.windows) > 10_000 {
		l.sweep(now)
	}
	w, ok := l.windows[key]
	if !ok || now.Sub(w.start) >= l.Window {
		l.windows[key] = &window{start: now, count: 1}
		return true
	}
	if w.count >= l.Limit {
		return false
	}
	w.count++
	return true
}

// Refund takes back one Allow, for a request that turned out not to count.
func (l *Limiter) Refund(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if w, ok := l.windows[key]; ok && w.count > 0 {
		w.count--
	}
}

func (l *Limiter) sweep(now time.Time) {
	for k, w := range l.windows {
		if now.Sub(w.start) >= l.Window {
			delete(l.windows, k)
		}
	}
}

// Middleware rejects over-limit requests with an empty 429, keyed by keyFn.
func (l *Limiter) Middleware(keyFn func(*http.Request) string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !l.Allow(keyFn(r)) {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		next(w, r)
	}
}
