package httpx

import (
	"crypto/subtle"
	"net/http"
)

// InternalTokenHeader carries the secret the gateway adds to every request it
// forwards. Services reject requests without it, so only the gateway can call
// them even if a service is reachable from outside.
const InternalTokenHeader = "X-Internal-Token"

// RequireInternal rejects requests that don't carry the shared internal token
// (403, empty body). /healthz stays open for platform health checks. An empty
// token disables the check (local development).
func RequireInternal(token string) Middleware {
	return func(next http.Handler) http.Handler {
		if token == "" {
			return next
		}
		want := []byte(token)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/healthz" &&
				subtle.ConstantTimeCompare([]byte(r.Header.Get(InternalTokenHeader)), want) != 1 {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
