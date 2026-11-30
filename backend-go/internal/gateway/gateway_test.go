package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestGateway(t *testing.T, legacy bool) *Gateway {
	t.Helper()
	ups := map[string]string{Identity: "http://identity.test", Site: "http://site.test", Family: "http://family.test",
		Content: "http://content.test", Partners: "http://partners.test"}
	if legacy {
		ups[Legacy] = "http://legacy.test"
	}
	g, err := New(Config{Upstreams: ups, Routes: DefaultRoutes, AllowedOrigins: []string{"http://localhost:5173"}})
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func TestMatch(t *testing.T) {
	g := newTestGateway(t, true)
	cases := map[string]string{
		"/api/identity/login":                    Identity,
		"/api/identity/families/x/children":      Identity,
		"/api/admin/login":                       Identity,
		"/api/admin/families":                    Identity,
		"/api/admin/families/deactivated":        Identity,
		"/api/admin/parents/abc":                 Identity,
		"/api/admin/children/abc":                Identity,
		"/api/partners/login":                    Identity,
		"/api/books":                             Site,
		"/api/books/images/abc":                  Site,
		"/api/books/order":                       Site,
		"/api/contact/messages":                  Site,
		"/api/admin/contact-messages":            Site,
		"/api/admin/contact-messages/abc/read":   Site,
		"/api/admin/login/extra":                 Legacy, // exact route only
		"/api/habits/categories":                 Family,
		"/api/social/posts/x/comments":           Family,
		"/api/content/children/x/watch-progress": Family,
		"/api/wallet/donation-campaigns":         Family,
		"/api/content/playlists":                 Content,
		"/api/content/sync":                      Content,
		"/api/partners/vouchers/ABC":             Partners,
		"/api/partners/reward-proposals":         Partners,
		"/api/admin/reward-proposals/x/accept":   Partners,
		"/api/unknown/thing":                     Legacy, // not owned by any service
		"/api/booksx":                            Legacy, // prefix boundary
		"/not-api":                               "",
	}
	for path, want := range cases {
		if got := g.Match(path); got != want {
			t.Errorf("Match(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestNoLegacyMeans404(t *testing.T) {
	g := newTestGateway(t, false)
	if got := g.Match("/api/unknown/thing"); got != "" {
		t.Fatalf("without LEGACY_URL unported routes should not match, got %q", got)
	}
	rec := httptest.NewRecorder()
	g.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/unknown/thing", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

func TestProxyAndCORS(t *testing.T) {
	var gotClientIP, gotPath string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotClientIP, gotPath = r.Header.Get("X-Client-IP"), r.URL.Path
		w.Header().Set("Access-Control-Allow-Origin", "*") // must be stripped
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer upstream.Close()

	g, err := New(Config{
		Upstreams:      map[string]string{Identity: upstream.URL, Site: upstream.URL, Family: upstream.URL, Content: upstream.URL, Partners: upstream.URL},
		Routes:         DefaultRoutes,
		AllowedOrigins: []string{"http://localhost:5173"},
	})
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/books", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	req.Header.Set("X-Forwarded-For", "6.6.6.6, 1.2.3.4") // last entry is the real client
	req.Header.Set("X-Client-IP", "9.9.9.9")              // spoof attempt, must be overwritten
	rec := httptest.NewRecorder()
	g.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK || gotPath != "/api/books" {
		t.Fatalf("status %d path %q", rec.Code, gotPath)
	}
	if gotClientIP != "1.2.3.4" {
		t.Errorf("X-Client-IP = %q, want 1.2.3.4", gotClientIP)
	}
	if v := rec.Header().Values("Access-Control-Allow-Origin"); len(v) != 1 || v[0] != "http://localhost:5173" {
		t.Errorf("Access-Control-Allow-Origin = %v", v)
	}
}

func TestPreflight(t *testing.T) {
	g := newTestGateway(t, false)
	req := httptest.NewRequest(http.MethodOptions, "/api/books", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	req.Header.Set("Access-Control-Request-Method", "PUT")
	req.Header.Set("Access-Control-Request-Headers", "authorization,content-type")
	rec := httptest.NewRecorder()
	g.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Access-Control-Allow-Methods"), "PUT") ||
		rec.Header().Get("Access-Control-Allow-Headers") != "authorization,content-type" {
		t.Errorf("preflight headers = %v", rec.Header())
	}

	// A disallowed origin gets no CORS headers.
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	g.ServeHTTP(rec, req)
	if rec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("disallowed origin got CORS headers")
	}
}

func TestUnknownUpstreamRejected(t *testing.T) {
	_, err := New(Config{Upstreams: map[string]string{Identity: "http://x"}, Routes: DefaultRoutes})
	if err == nil {
		t.Fatal("expected an error for routes pointing at the site upstream without a URL")
	}
}
