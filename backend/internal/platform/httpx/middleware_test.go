package httpx

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLoggerSkipsOnlySuccessfulPolls(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	defer slog.SetDefault(old)
	for _, tc := range []struct {
		method, path string
		status       int // 0 = the handler writes nothing (200)
		logged       bool
	}{
		{"GET", "/healthz", 200, false},
		{"GET", "/healthz", 0, false},
		{"GET", "/healthz", 503, true},
		{"GET", "/api/admin/resources", 200, false},
		{"GET", "/api/admin/resources", 401, true},
		{"GET", "/api/admin/resources", 500, true},
		{"POST", "/api/admin/resources", 405, true},
		{"GET", "/api/admin/resources/database", 200, true},
		{"GET", "/api/admin/resources/render", 200, true},
		{"GET", "/api/admin/resources/", 200, true},
		{"GET", "/readyz", 200, true},
		{"GET", "/api/books", 200, true},
	} {
		buf.Reset()
		h := Logger("test")(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if tc.status != 0 {
				w.WriteHeader(tc.status)
			}
		}))
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(tc.method, tc.path, nil))
		if got := buf.Len() > 0; got != tc.logged {
			t.Errorf("%s %s %d: logged %v, want %v", tc.method, tc.path, tc.status, got, tc.logged)
		}
	}
}
