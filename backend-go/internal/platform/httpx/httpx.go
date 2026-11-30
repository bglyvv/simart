// Package httpx holds the HTTP plumbing every service shares: JSON responses
// in the same shapes the .NET backend used, request decoding, and middleware.
package httpx

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/google/uuid"
)

// JSON writes v as JSON with the given status.
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Error("write json response", "err", err)
	}
}

// Error writes {"error": message} — the body shape every error used in the
// .NET backend, which the frontend reads.
func Error(w http.ResponseWriter, status int, message string) {
	JSON(w, status, map[string]string{"error": message})
}

// Created writes 201 with a Location header.
func Created(w http.ResponseWriter, location string, v any) {
	w.Header().Set("Location", location)
	JSON(w, http.StatusCreated, v)
}

// NoContent writes 204.
func NoContent(w http.ResponseWriter) { w.WriteHeader(http.StatusNoContent) }

// Status writes a bare status with an empty body (ASP.NET's Results.Forbid(),
// Results.NotFound() and Results.Unauthorized() send no body either).
func Status(w http.ResponseWriter, status int) { w.WriteHeader(status) }

// Internal logs err and writes a generic 500.
func Internal(w http.ResponseWriter, r *http.Request, err error) {
	slog.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	Error(w, http.StatusInternalServerError, "An unexpected error occurred.")
}

// MaxJSONBody caps request bodies that are decoded as JSON.
const MaxJSONBody = 1 << 20

// Decode reads a JSON body into dst. On failure it writes a 400 and returns
// false. Unknown fields are allowed (the frontend sends whole objects).
func Decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, MaxJSONBody)
	err := json.NewDecoder(r.Body).Decode(dst)
	if err == nil || errors.Is(err, io.EOF) {
		return true
	}
	Error(w, http.StatusBadRequest, "Invalid JSON body.")
	return false
}

// PathUUID parses a {name} path segment. Like ASP.NET's {id:guid} route
// constraint, a value that isn't a GUID means "no such route": 404.
func PathUUID(w http.ResponseWriter, r *http.Request, name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(r.PathValue(name))
	if err != nil {
		Status(w, http.StatusNotFound)
		return uuid.Nil, false
	}
	return id, true
}

// ClientIP is the caller's address. Behind the gateway it is the
// X-Client-IP header the gateway sets (it overwrites any value a client sent);
// a service is never meant to be reachable except through the gateway.
func ClientIP(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("X-Client-IP")); ip != "" {
		return ip
	}
	host := r.RemoteAddr
	if i := strings.LastIndex(host, ":"); i > 0 {
		host = host[:i]
	}
	return strings.Trim(host, "[]")
}
