package exam

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

func testTokens(t *testing.T) *auth.Tokens {
	t.Helper()
	tk, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	return tk
}

// withToken runs fn inside Require with the given bearer token.
func withToken(t *testing.T, tk *auth.Tokens, raw string, fn func(r *http.Request)) {
	t.Helper()
	called := false
	h := tk.Require(func(w http.ResponseWriter, r *http.Request) { called = true; fn(r) })
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	h(httptest.NewRecorder(), req)
	if !called {
		t.Fatal("token rejected by Require")
	}
}

func TestChildAccessOf(t *testing.T) {
	tk := testTokens(t)
	self, other, family := uuid.New(), uuid.New(), uuid.New()

	childTok, _ := tk.IssueChild(self, "c@x.az")
	parentTok, _ := tk.IssueFamily(family, uuid.New(), "p@x.az")
	teacherTok, _ := tk.IssueTeacher(uuid.New(), "t@x.az")
	adminTok, _ := tk.IssueAdmin(uuid.New(), "a@x.az")

	cases := []struct {
		name   string
		tok    string
		child  uuid.UUID
		want   childAccess
		family uuid.UUID
		side   bool
	}{
		{"child token, own id", childTok, self, accessSelf, uuid.Nil, true},
		{"child token, other child", childTok, other, accessDenied, uuid.Nil, true},
		{"parent token", parentTok, other, accessFamily, family, true},
		{"teacher token", teacherTok, self, accessDenied, uuid.Nil, false},
		{"admin token", adminTok, self, accessDenied, uuid.Nil, false},
	}
	for _, c := range cases {
		withToken(t, tk, c.tok, func(r *http.Request) {
			got, fam := childAccessOf(r, c.child)
			if got != c.want || fam != c.family {
				t.Errorf("%s: got (%v, %v) want (%v, %v)", c.name, got, fam, c.want, c.family)
			}
			if isFamilySide(r) != c.side {
				t.Errorf("%s: isFamilySide = %v", c.name, !c.side)
			}
		})
	}
}

// A child token asking for another child, or an author token on the family
// side, is refused with 403 before any database read (the service here has no
// pool, so reaching the database would panic).
func TestChildTokenRefusedForOtherChild(t *testing.T) {
	tk := testTokens(t)
	s := &Service{tokens: tk, hub: newHub(time.Now, nil)}
	h := s.Routes()
	self, other := uuid.New(), uuid.New()
	childTok, _ := tk.IssueChild(self, "c@x.az")
	teacherTok, _ := tk.IssueTeacher(uuid.New(), "t@x.az")

	cases := []struct {
		name, method, path, body, tok string
	}{
		{"list another child's exams", http.MethodGet, "/api/exam-children/" + other.String(), "", childTok},
		{"another child's classes", http.MethodGet, "/api/classes/children/" + other.String(), "", childTok},
		{"start for another child", http.MethodPost, "/api/exam-assignments/" + uuid.NewString() + "/start", `{"childId":"` + other.String() + `"}`, childTok},
		{"join for another child", http.MethodPost, "/api/classes/join", `{"code":"ABCDEF","childId":"` + other.String() + `"}`, childTok},
		{"leave for another child", http.MethodDelete, "/api/classes/" + uuid.NewString() + "/children/" + other.String(), "", childTok},
		{"teacher on the family side", http.MethodGet, "/api/exam-children/" + self.String(), "", teacherTok},
		{"teacher joining a class", http.MethodPost, "/api/classes/join", `{"code":"ABCDEF","childId":"` + self.String() + `"}`, teacherTok},
	}
	for _, c := range cases {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader(c.body))
		req.Header.Set("Authorization", "Bearer "+c.tok)
		if c.body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s: status %d, want 403", c.name, rec.Code)
		}
	}
}

// Author-only endpoints stay closed to a child token.
func TestChildTokenNotAnAuthor(t *testing.T) {
	tk := testTokens(t)
	s := &Service{tokens: tk, hub: newHub(time.Now, nil)}
	h := s.Routes()
	childTok, _ := tk.IssueChild(uuid.New(), "c@x.az")
	for _, p := range []struct{ method, path string }{
		{http.MethodGet, "/api/exams"},
		{http.MethodGet, "/api/classes"},
		{http.MethodGet, "/api/exam-grading"},
		{http.MethodGet, "/api/quiz/sessions"},
		{http.MethodPost, "/api/classes"},
	} {
		req := httptest.NewRequest(p.method, p.path, strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer "+childTok)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s: status %d, want 403", p.method, p.path, rec.Code)
		}
	}
}
