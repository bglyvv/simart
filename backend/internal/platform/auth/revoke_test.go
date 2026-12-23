package auth

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"
)

func TestRevokeAdminBefore(t *testing.T) {
	tk, _ := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	id, other := uuid.New(), uuid.New()
	issue := func(id uuid.UUID, version int) string {
		raw, err := tk.IssueAdminVersion(id, "a@x.az", version)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	expect := func(name, raw string, ok bool) {
		t.Helper()
		if _, err := tk.Parse(raw); (err == nil) != ok || (!ok && !errors.Is(err, ErrRevoked)) {
			t.Errorf("%s: %v", name, err)
		}
	}
	unversioned, _ := tk.IssueAdmin(id, "a@x.az") // as issued before versions existed
	v1, v2 := issue(id, 1), issue(id, 2)
	expect("unversioned before", unversioned, true)

	tk.RevokeAdminBefore(id, 1)
	expect("unversioned after", unversioned, false)
	expect("fresh token in the same second", v1, true)
	expect("another admin", issue(other, 0), true)

	tk.RevokeAdminBefore(id, 2)
	tk.RevokeAdminBefore(id, 1) // late: must not lower it
	expect("version 1", v1, false)
	expect("version 2", v2, true)

	// The same id on other account types is untouched.
	for name, f := range map[string]func() (string, error){
		"family":  func() (string, error) { return tk.IssueFamily(id, id, "a@x.az") },
		"child":   func() (string, error) { return tk.IssueChild(id, "a@x.az") },
		"partner": func() (string, error) { return tk.IssuePartner(id, "a@x.az") },
		"teacher": func() (string, error) { return tk.IssueTeacher(id, "a@x.az") },
	} {
		raw, _ := f()
		expect(name, raw, true)
	}

	// Through the middleware: 401 from Require, anonymous from Optional.
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Authorization", "Bearer "+v1)
	rec := httptest.NewRecorder()
	tk.Require(func(http.ResponseWriter, *http.Request) { t.Error("Require let a revoked token in") })(rec, req)
	if rec.Code != http.StatusUnauthorized || rec.Header().Get("WWW-Authenticate") == "" {
		t.Errorf("Require: %d", rec.Code)
	}
	tk.Optional(func(_ http.ResponseWriter, r *http.Request) {
		if IsAdmin(r) {
			t.Error("Optional kept a revoked admin")
		}
	})(httptest.NewRecorder(), req)
	req.Header.Set("Authorization", "Bearer "+v2)
	tk.Require(func(_ http.ResponseWriter, r *http.Request) {
		if AdminVersion(r) != 2 {
			t.Errorf("AdminVersion = %d", AdminVersion(r))
		}
	})(httptest.NewRecorder(), req)
}

func TestRevokeConcurrently(t *testing.T) {
	tk, _ := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	id := uuid.New()
	raw, _ := tk.IssueAdmin(id, "a@x.az")
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() { tk.RevokeAdminBefore(id, i+1) })
		wg.Go(func() { _, _ = tk.Parse(raw) })
	}
	wg.Wait()
	last, _ := tk.IssueAdminVersion(id, "a@x.az", 49)
	if _, err := tk.Parse(last); !errors.Is(err, ErrRevoked) {
		t.Errorf("version 49 after 50: %v", err)
	}
}
