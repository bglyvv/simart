package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func newTestGateway(t *testing.T, legacy bool) *Gateway {
	t.Helper()
	ups := map[string]string{Identity: "http://identity.test", Site: "http://site.test", Family: "http://family.test",
		Content: "http://content.test", Partners: "http://partners.test", Exam: "http://exam.test", Chat: "http://chat.test", Lesson: "http://lesson.test", Mail: "http://mail.test"}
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
		"/api/admin/admins":                      Identity,
		"/api/admin/admins/x/deactivate":         Identity,
		"/api/admin/admins/x/reset-password":     Identity,
		"/api/admin/admins-x":                    Legacy,
		"/api/admin/me/password":                 Identity,
		"/api/admin/me/password/x":               Legacy, // exact route only
		"/api/admin/me":                          Legacy,
		"/api/admin/families":                    Identity,
		"/api/admin/families/deactivated":        Identity,
		"/api/admin/parents/abc":                 Identity,
		"/api/admin/children/abc":                Identity,
		"/api/partners/login":                    Identity,
		"/api/partners/signup":                   Identity,
		"/api/partners/signup/extra":             Partners, // exact route only; falls to /api/partners
		"/api/admin/partners":                    Identity,
		"/api/admin/partners/x/approve":          Identity,
		"/api/admin/partners/x/reject":           Identity,
		"/api/admin/partners-x":                  Legacy, // prefix needs a "/" boundary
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
		"/api/teachers/login":                    Identity,
		"/api/admin/teachers/x/deactivate":       Identity,
		"/api/exams/x/assignments":               Exam,
		"/api/exam-attempts/x/submit":            Exam,
		"/api/exam-children/x":                   Exam,
		"/api/exam-grading":                      Exam,
		"/api/classes/join":                      Exam,
		"/api/quiz/play/state":                   Exam,
		"/api/chat/teacher/sync":                 Chat,
		"/api/lessons/teacher/lessons":           Lesson,
		"/api/mail/folders/inbox/messages/7":     Mail,
		"/api/mail/send":                         Mail,
		"/api/mailx":                             Legacy, // prefix boundary
		"/api/examsx":                            Legacy, // prefix boundary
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
		Upstreams:      map[string]string{Identity: upstream.URL, Site: upstream.URL, Family: upstream.URL, Content: upstream.URL, Partners: upstream.URL, Exam: upstream.URL, Chat: upstream.URL, Lesson: upstream.URL, Mail: upstream.URL},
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

func TestInternalToken(t *testing.T) {
	got := map[string]string{} // upstream name -> token it received
	server := func(name string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got[name] = r.Header.Get("X-Internal-Token")
		}))
	}
	svc, legacy := server("service"), server("legacy")
	defer svc.Close()
	defer legacy.Close()

	// A service given as host:port (Render's private-network hostport) means http.
	host := strings.TrimPrefix(svc.URL, "http://")
	g, err := New(Config{
		Upstreams:     map[string]string{Identity: host, Site: host, Family: host, Content: host, Partners: host, Exam: host, Chat: host, Lesson: host, Mail: host, Legacy: legacy.URL},
		Routes:        DefaultRoutes,
		InternalToken: "s3cret",
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/books", "/api/unknown/thing"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("X-Internal-Token", "client-forged") // must never pass through
		g.ServeHTTP(httptest.NewRecorder(), req)
	}
	if got["service"] != "s3cret" {
		t.Errorf("service got token %q, want the gateway's", got["service"])
	}
	if got["legacy"] != "" {
		t.Errorf("legacy got token %q, want none", got["legacy"])
	}
}

func TestWarmUpPingsServices(t *testing.T) {
	hit := make(chan string, 10)
	svc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit <- r.URL.Path }))
	defer svc.Close()
	g, err := New(Config{
		Upstreams: map[string]string{Identity: svc.URL, Site: svc.URL, Family: svc.URL, Content: svc.URL, Partners: svc.URL, Exam: svc.URL, Chat: svc.URL, Lesson: svc.URL, Mail: svc.URL},
		Routes:    DefaultRoutes,
	})
	if err != nil {
		t.Fatal(err)
	}
	g.WarmUp()
	for i := 0; i < 5; i++ {
		select {
		case p := <-hit:
			if p != "/healthz" {
				t.Errorf("warm-up hit %q, want /healthz", p)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("only %d of 5 services were warmed up", i)
		}
	}
}

func TestResourcesRoutes(t *testing.T) {
	ups := map[string]string{Resources: "http://resources.test"}
	for _, rt := range DefaultRoutes {
		ups[rt.Upstream] = "http://service.test"
	}
	g, err := New(Config{Upstreams: ups, Routes: append(append([]Route(nil), DefaultRoutes...), ResourcesRoutes...)})
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{
		"/api/admin/resources":            Resources,
		"/api/admin/resources/database":   Resources,
		"/api/admin/resources/render":     Resources,
		"/api/admin/resources/":           "", // exact routes only
		"/api/admin/resources/other":      "",
		"/api/admin/resources/database/x": "",
		"/api/admin/resourcesx":           "",
	} {
		if got := g.Match(path); got != want {
			t.Errorf("Match(%q) = %q, want %q", path, got, want)
		}
	}
	// A split deployment has no such upstream.
	if got := newTestGateway(t, false).Match("/api/admin/resources"); got != "" {
		t.Errorf("without the upstream: %q", got)
	}
}
