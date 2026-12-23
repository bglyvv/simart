// Package gateway is the single public entry point. The frontend talks only
// to the gateway; it routes each request to the service that owns that part
// of the API, and handles CORS in one place.
//
// The migration from the .NET backend is incremental ("strangler fig"):
// routes not yet ported to a Go service fall through to the legacy backend,
// so the app keeps working fully while services move over one by one.
package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sort"
	"strings"
	"time"

	"simart/internal/platform/httpx"
)

// Upstream names.
const (
	Identity = "identity"
	Site     = "site"
	Family   = "family"
	Content  = "content"
	Partners = "partners"
	Exam     = "exam"
	Chat     = "chat"
	Lesson   = "lesson"
	Mail     = "mail"
	// Resources is cmd/all's own admin page backend, not a tenth service.
	Resources = "resources"
	Legacy    = "legacy"
)

// Route sends requests whose path equals Prefix, or starts with Prefix + "/"
// (unless Exact), to Upstream. The longest matching prefix wins.
type Route struct {
	Prefix   string
	Exact    bool
	Upstream string
}

// DefaultRoutes is the routing table. Anything under /api not listed here
// goes to the legacy backend (when one is configured).
var DefaultRoutes = []Route{
	// identity — every account type, PINs, password reset, admin directory
	{Prefix: "/api/identity", Upstream: Identity},
	{Prefix: "/api/admin/login", Exact: true, Upstream: Identity},
	{Prefix: "/api/admin/admins", Upstream: Identity},
	{Prefix: "/api/admin/me/password", Exact: true, Upstream: Identity},
	{Prefix: "/api/partners/login", Exact: true, Upstream: Identity},
	{Prefix: "/api/partners/signup", Exact: true, Upstream: Identity},
	{Prefix: "/api/admin/partners", Upstream: Identity},
	{Prefix: "/api/admin/families", Upstream: Identity},
	{Prefix: "/api/admin/parents", Upstream: Identity},
	{Prefix: "/api/admin/children", Upstream: Identity},
	{Prefix: "/api/teachers", Upstream: Identity},
	{Prefix: "/api/admin/teachers", Upstream: Identity},

	// site — the public website: landing-page books and the contact form
	{Prefix: "/api/books", Upstream: Site},
	{Prefix: "/api/contact", Upstream: Site},
	{Prefix: "/api/admin/contact-messages", Upstream: Site},

	// family — the parental-control dashboard
	{Prefix: "/api/habits", Upstream: Family},
	{Prefix: "/api/focus", Upstream: Family},
	{Prefix: "/api/leagues", Upstream: Family},
	{Prefix: "/api/wallet", Upstream: Family},
	{Prefix: "/api/games", Upstream: Family},
	{Prefix: "/api/social", Upstream: Family},
	{Prefix: "/api/content/children", Upstream: Family}, // a child's watch progress

	// content — playlists and videos, the YouTube sync and review
	{Prefix: "/api/content", Upstream: Content},

	// partners — QR vouchers and reward proposals (partner login is identity's)
	{Prefix: "/api/partners", Upstream: Partners},
	{Prefix: "/api/admin/reward-proposals", Upstream: Partners},

	// exam — exams, classes, grading and live quizzes (teacher login is identity's)
	{Prefix: "/api/exams", Upstream: Exam},
	{Prefix: "/api/exam-assignments", Upstream: Exam},
	{Prefix: "/api/exam-attempts", Upstream: Exam},
	{Prefix: "/api/exam-children", Upstream: Exam},
	{Prefix: "/api/exam-grading", Upstream: Exam},
	{Prefix: "/api/classes", Upstream: Exam},
	{Prefix: "/api/quiz", Upstream: Exam},

	// chat — teacher messaging: direct chats and groups
	{Prefix: "/api/chat", Upstream: Chat},

	// lesson — live lessons: whiteboard and voice coordination, board pictures
	{Prefix: "/api/lessons", Upstream: Lesson},

	// mail — the admin's shared inbox (email.simart.az)
	{Prefix: "/api/mail", Upstream: Mail},

	// Every .NET route is now served by a Go service; Legacy only catches
	// anything unexpected while both backends run.
}

// ResourcesRoutes are added to DefaultRoutes only where there is a Resources
// upstream (cmd/all): the numbers describe the one process everything runs in.
var ResourcesRoutes = []Route{
	{Prefix: "/api/admin/resources", Exact: true, Upstream: Resources},
	{Prefix: "/api/admin/resources/database", Exact: true, Upstream: Resources},
	{Prefix: "/api/admin/resources/render", Exact: true, Upstream: Resources},
}

// mailTransferTimeout is how long one mail request may take to upload or
// download (the mail service allows the same).
const mailTransferTimeout = 5 * time.Minute

// Config configures the gateway.
type Config struct {
	Upstreams      map[string]string // name -> base URL ("host:port" means http); Legacy may be empty
	Routes         []Route
	AllowedOrigins []string
	// InternalToken is added to every request sent to a Go service (never to
	// Legacy); services reject requests without it. Empty sends none.
	InternalToken string
}

// Gateway routes and proxies requests.
type Gateway struct {
	routes  []Route
	proxies map[string]*httputil.ReverseProxy
	origins map[string]bool
	targets map[string]*url.URL
}

// New builds a Gateway. Every upstream a route points at must have a URL,
// except Legacy, which just disables the fallback when empty.
func New(cfg Config) (*Gateway, error) {
	g := &Gateway{
		proxies: map[string]*httputil.ReverseProxy{},
		origins: map[string]bool{},
		targets: map[string]*url.URL{},
	}
	for _, o := range cfg.AllowedOrigins {
		g.origins[strings.TrimRight(o, "/")] = true
	}
	for name, raw := range cfg.Upstreams {
		if raw == "" {
			continue
		}
		if !strings.Contains(raw, "://") {
			raw = "http://" + raw // Render's private-network hostport has no scheme
		}
		u, err := url.Parse(raw)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return nil, fmt.Errorf("upstream %s: invalid URL %q", name, raw)
		}
		token := cfg.InternalToken
		if name == Legacy {
			token = ""
		}
		g.targets[name] = u
		g.proxies[name] = newProxy(name, u, token)
	}
	for _, rt := range cfg.Routes {
		if _, ok := g.proxies[rt.Upstream]; !ok {
			return nil, fmt.Errorf("route %s points at upstream %q, which has no URL", rt.Prefix, rt.Upstream)
		}
	}
	g.routes = append([]Route(nil), cfg.Routes...)
	sort.SliceStable(g.routes, func(i, j int) bool { return len(g.routes[i].Prefix) > len(g.routes[j].Prefix) })
	return g, nil
}

// Match returns the upstream for a path, or "" when nothing serves it.
func (g *Gateway) Match(path string) string {
	for _, rt := range g.routes {
		if path == rt.Prefix || (!rt.Exact && strings.HasPrefix(path, rt.Prefix+"/")) {
			return rt.Upstream
		}
	}
	if _, ok := g.proxies[Legacy]; ok && strings.HasPrefix(path, "/api/") {
		return Legacy
	}
	return ""
}

// ServeHTTP handles CORS, then proxies.
func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/healthz":
		httpx.Health(w, r)
		return
	case "/readyz":
		g.ready(w, r)
		return
	}

	origin := strings.TrimRight(r.Header.Get("Origin"), "/")
	allowed := origin != "" && g.origins[origin]
	if allowed {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", origin)
		h.Add("Vary", "Origin")
	}
	if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
		g.preflight(w, r, allowed)
		return
	}

	upstream := g.Match(r.URL.Path)
	if upstream == "" {
		httpx.Error(w, http.StatusNotFound, "Not found.")
		return
	}
	if upstream == Mail {
		// Attachments of up to 20 MB on slow connections need more than the
		// server's normal 60 seconds.
		rc := http.NewResponseController(w)
		_ = rc.SetReadDeadline(time.Now().Add(mailTransferTimeout))
		_ = rc.SetWriteDeadline(time.Now().Add(mailTransferTimeout))
	}
	g.proxies[upstream].ServeHTTP(w, r)
}

func (g *Gateway) preflight(w http.ResponseWriter, r *http.Request, allowed bool) {
	if !allowed {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	h := w.Header()
	h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	if req := r.Header.Get("Access-Control-Request-Headers"); req != "" {
		h.Set("Access-Control-Allow-Headers", req)
	}
	h.Set("Access-Control-Max-Age", "600")
	w.WriteHeader(http.StatusNoContent)
}

// WarmUp requests every upstream's /healthz in the background, so services
// that sleep when idle (free Render instances) wake together with the
// gateway instead of one by one on their first real request.
func (g *Gateway) WarmUp() {
	for name, u := range g.targets {
		if name == Legacy {
			continue
		}
		go func(name string, u *url.URL) {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u.JoinPath("/healthz").String(), nil)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				slog.Warn("warm-up failed", "upstream", name, "err", err)
				return
			}
			resp.Body.Close()
		}(name, u)
	}
}

// Probe requests a health URL and reports "ok", "down" (no answer) or the 5xx
// status it got.
func Probe(ctx context.Context, url string) (status string, ok bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "down", false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "down", false
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 500 {
		return resp.Status, false
	}
	return "ok", true
}

// ready reports each upstream's /healthz (Legacy only when configured).
func (g *Gateway) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	status := map[string]string{}
	ok := true
	for name, u := range g.targets {
		path := "/healthz"
		if name == Legacy {
			path = "/api/books" // the .NET backend has no health endpoint; any cheap open GET will do
		}
		text, up := Probe(ctx, u.JoinPath(path).String())
		status[name] = text
		ok = ok && up
	}
	code := http.StatusOK
	if !ok {
		code = http.StatusServiceUnavailable
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(status)
}

// clientIP: behind a hosting proxy (Render), the proxy appends the real client
// address as the LAST X-Forwarded-For entry; earlier entries are client-
// supplied and could be spoofed. Without the header, the TCP peer.
func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		return strings.TrimSpace(parts[len(parts)-1])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func newProxy(name string, target *url.URL, internalToken string) *httputil.ReverseProxy {
	transport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		DialContext:         (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     90 * time.Second,
		// A sleeping free Render service takes about a minute to wake; allow
		// for that plus the request itself.
		ResponseHeaderTimeout: 120 * time.Second,
	}
	return &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			ip := clientIP(pr.In)
			pr.SetURL(target)
			pr.SetXForwarded()
			// The one client address services trust (always overwritten here).
			pr.Out.Header.Set("X-Client-IP", ip)
			if id := pr.In.Header.Get(httpx.RequestIDHeader); id != "" {
				pr.Out.Header.Set(httpx.RequestIDHeader, id)
			}
			// Never pass on a client-sent token; add ours for Go services.
			pr.Out.Header.Del(httpx.InternalTokenHeader)
			if internalToken != "" {
				pr.Out.Header.Set(httpx.InternalTokenHeader, internalToken)
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			// CORS is the gateway's job; drop upstream headers so a browser
			// never sees two Access-Control-Allow-Origin values.
			for k := range resp.Header {
				if strings.HasPrefix(http.CanonicalHeaderKey(k), "Access-Control-") {
					resp.Header.Del(k)
				}
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) {
				return // client went away
			}
			slog.ErrorContext(r.Context(), "upstream error", "upstream", name, "path", r.URL.Path, "err", err)
			httpx.Error(w, http.StatusBadGateway, "Service unavailable.")
		},
	}
}
