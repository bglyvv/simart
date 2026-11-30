package httpx

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRequireInternal(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	cases := []struct {
		token, sent, path string
		want              int
	}{
		{"s3cret", "s3cret", "/api/books", 200},
		{"s3cret", "", "/api/books", 403},
		{"s3cret", "wrong", "/api/books", 403},
		{"s3cret", "", "/healthz", 200}, // platform health checks stay open
		{"", "", "/api/books", 200},     // disabled locally
	}
	for _, c := range cases {
		req := httptest.NewRequest(http.MethodGet, c.path, nil)
		if c.sent != "" {
			req.Header.Set(InternalTokenHeader, c.sent)
		}
		rec := httptest.NewRecorder()
		RequireInternal(c.token)(ok).ServeHTTP(rec, req)
		if rec.Code != c.want {
			t.Errorf("token %q sent %q path %s: status %d, want %d", c.token, c.sent, c.path, rec.Code, c.want)
		}
	}
}
