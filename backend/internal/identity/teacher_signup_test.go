package identity

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

func testTokens(t *testing.T) *auth.Tokens {
	t.Helper()
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	return tokens
}

func TestTeacherAccountProblem(t *testing.T) {
	long := strings.Repeat("ə", maxTeacherName+1)
	cases := []struct {
		name, fullName, email, password, want string
	}{
		{"ok", "Aynur Məmmədova", "aynur@example.az", "12345678", ""},
		{"name blank", "  ", "a@b.az", "12345678", msgTeacherNameInvalid},
		{"name too long", long, "a@b.az", "12345678", msgTeacherNameInvalid},
		{"name 100 runes ok", strings.Repeat("ə", maxTeacherName), "a@b.az", "12345678", ""},
		{"email empty", "A", "", "12345678", msgTeacherEmailInvalid},
		{"email no at", "A", "ab.az", "12345678", msgTeacherEmailInvalid},
		{"email no domain dot", "A", "a@b", "12345678", msgTeacherEmailInvalid},
		{"email two ats", "A", "a@b@c.az", "12345678", msgTeacherEmailInvalid},
		{"email space", "A", "a b@c.az", "12345678", msgTeacherEmailInvalid},
		{"email too long", "A", strings.Repeat("a", 200) + "@b.az", "12345678", msgTeacherEmailInvalid},
		{"password short", "A", "a@b.az", "1234567", "Şifrə ən azı 8 simvol olmalıdır."},
		{"password 8 runes ok", "A", "a@b.az", "əəəəəəəə", ""},
	}
	for _, c := range cases {
		if got := teacherAccountProblem(c.fullName, c.email, c.password); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestNormalizeTeacherSchool(t *testing.T) {
	str := func(s string) *string { return &s }
	if v, ok := normalizeTeacherSchool(nil); v != nil || !ok {
		t.Fatal("nil school should stay nil")
	}
	if v, ok := normalizeTeacherSchool(str("   ")); v != nil || !ok {
		t.Fatal("blank school should become nil")
	}
	if v, ok := normalizeTeacherSchool(str("  6 nömrəli məktəb ")); !ok || *v != "6 nömrəli məktəb" {
		t.Fatalf("school not trimmed: %v", v)
	}
	if _, ok := normalizeTeacherSchool(str(strings.Repeat("ş", maxTeacherSchool+1))); ok {
		t.Fatal("too long school accepted")
	}
}

func TestTeacherLoginOutcome(t *testing.T) {
	cases := []struct {
		name       string
		found, pwd bool
		status     string
		wantCode   int
		wantOK     bool
		wantMsg    string
	}{
		{"unknown email", false, false, "", http.StatusUnauthorized, false, msgTeacherLoginWrong},
		// A wrong password never reveals the status (or that the email exists).
		{"pending wrong password", true, false, teacherPending, http.StatusUnauthorized, false, msgTeacherLoginWrong},
		{"rejected wrong password", true, false, teacherRejected, http.StatusUnauthorized, false, msgTeacherLoginWrong},
		{"active wrong password", true, false, teacherActive, http.StatusUnauthorized, false, msgTeacherLoginWrong},
		{"active", true, true, teacherActive, http.StatusOK, true, ""},
		{"pending", true, true, teacherPending, http.StatusForbidden, false, msgTeacherPending},
		{"rejected", true, true, teacherRejected, http.StatusForbidden, false, msgTeacherRejected},
		{"unknown status", true, true, "weird", http.StatusUnauthorized, false, msgTeacherLoginWrong},
	}
	for _, c := range cases {
		code, msg, ok := teacherLoginOutcome(c.found, c.pwd, c.status)
		if code != c.wantCode || ok != c.wantOK || msg != c.wantMsg {
			t.Errorf("%s: got (%d, %q, %v)", c.name, code, msg, ok)
		}
	}
	if statusErrorCode(teacherPending) != "pending_approval" || statusErrorCode(teacherRejected) != "rejected" {
		t.Fatal("wrong 403 codes")
	}
}

func TestTeacherReviewProblem(t *testing.T) {
	cases := []struct{ current, target, want string }{
		{teacherPending, teacherActive, ""},
		{teacherRejected, teacherActive, ""},
		{teacherActive, teacherActive, msgTeacherAlreadyActive},
		{teacherPending, teacherRejected, ""},
		{teacherActive, teacherRejected, msgTeacherRejectActive},
		{teacherRejected, teacherRejected, msgTeacherAlreadyReject},
	}
	for _, c := range cases {
		if got := teacherReviewProblem(c.current, c.target); got != c.want {
			t.Errorf("%s → %s: got %q, want %q", c.current, c.target, got, c.want)
		}
	}
}

// The new routes are registered with the right guards. Each request below is
// refused before any database call, so a nil pool is fine.
func TestTeacherSignupRoutes(t *testing.T) {
	tokens := testTokens(t)
	h := New(nil, tokens, Config{}).Routes()
	family, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "p@x.az")
	teacher, _ := tokens.IssueTeacher(uuid.New(), "t@x.az")
	admin, _ := tokens.IssueAdmin(uuid.New(), "a@x.az")
	cases := []struct {
		name, method, path, token, body string
		want                            int
	}{
		{"signup invalid body", "POST", "/api/teachers/signup", "", `{"fullName":"","email":"a@b.az","password":"12345678"}`, http.StatusBadRequest},
		{"signup short password", "POST", "/api/teachers/signup", "", `{"fullName":"A","email":"a@b.az","password":"short"}`, http.StatusBadRequest},
		{"signup long school", "POST", "/api/teachers/signup", "", `{"fullName":"A","email":"a@b.az","password":"12345678","school":"` + strings.Repeat("x", 201) + `"}`, http.StatusBadRequest},
		{"approve no token", "POST", "/api/admin/teachers/" + uuid.New().String() + "/approve", "", "", http.StatusUnauthorized},
		{"approve family token", "POST", "/api/admin/teachers/" + uuid.New().String() + "/approve", family, "", http.StatusForbidden},
		{"reject teacher token", "POST", "/api/admin/teachers/" + uuid.New().String() + "/reject", teacher, "", http.StatusForbidden},
		{"list bad status", "GET", "/api/admin/teachers?status=nope", admin, "", http.StatusBadRequest},
		{"list family token", "GET", "/api/admin/teachers?status=pending", family, "", http.StatusForbidden},
		{"approve bad id", "POST", "/api/admin/teachers/nope/approve", admin, "", http.StatusNotFound},
	}
	for _, c := range cases {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader(c.body))
		if c.token != "" {
			req.Header.Set("Authorization", "Bearer "+c.token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != c.want {
			t.Errorf("%s: got %d, want %d (%s)", c.name, rec.Code, c.want, rec.Body.String())
		}
	}
}

func TestTeacherSignupRateLimit(t *testing.T) {
	h := New(nil, testTokens(t), Config{}).Routes()
	got429 := false
	for i := range 11 {
		req := httptest.NewRequest("POST", "/api/teachers/signup", strings.NewReader(`{"fullName":""}`))
		req.RemoteAddr = "203.0.113.9:1234"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if i < 10 && rec.Code != http.StatusBadRequest {
			t.Fatalf("attempt %d: got %d", i+1, rec.Code)
		}
		if i == 10 {
			got429 = rec.Code == http.StatusTooManyRequests
		}
	}
	if !got429 {
		t.Fatal("11th signup from one IP wasn't rate-limited")
	}
}
