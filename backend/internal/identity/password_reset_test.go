package identity

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestResetPasswordProblem(t *testing.T) {
	id := uuid.New()
	teacher := &resetToken{TeacherID: &id}
	parent := &resetToken{ParentID: &id}
	child := &resetToken{ChildID: &id}
	const family = "Password must be at least 6 characters."
	const teacherMsg = "Şifrə ən azı 8 simvol olmalıdır."
	for _, tc := range []struct {
		name string
		tok  *resetToken
		pw   string
		want string
	}{
		{"teacher 7 chars", teacher, "1234567", teacherMsg},
		{"teacher 3 chars", teacher, "abc", teacherMsg},
		{"teacher 8 runes ok", teacher, "əəəəəəəə", ""},
		{"parent 6 ok", parent, "123456", ""},
		{"parent 5", parent, "12345", family},
		{"child 6 ok (teacher rule not applied)", child, "abcdef", ""},
		{"child blank", child, "      ", family},
		{"unknown token keeps the family rule", nil, "123", family},
		{"unknown token 6 ok", nil, "123456", ""},
	} {
		if got := resetPasswordProblem(tc.tok, tc.pw); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestResetLink(t *testing.T) {
	m := newResetMailer("k", "from@x", "https://app.example/")
	if got := m.resetLink("a+b/c", ""); got != "https://app.example/sifre-sifirla?token=a%2Bb%2Fc" {
		t.Errorf("family link: %s", got)
	}
	if got := m.resetLink("tok", resetKindTeacher); got != "https://app.example/sifre-sifirla?token=tok&kind=teacher" {
		t.Errorf("teacher link: %s", got)
	}
}

func TestResetEmailCopy(t *testing.T) {
	subj, body := resetEmail("<Aynur>", "https://x/sifre-sifirla?token=t&kind=teacher", resetKindTeacher)
	if !strings.Contains(subj, "Müəllim") {
		t.Errorf("teacher subject: %s", subj)
	}
	for _, want := range []string{"Hörmətli &lt;Aynur&gt;", "müəllim hesabınız", "8 simvol", "token=t&amp;kind=teacher"} {
		if !strings.Contains(body, want) {
			t.Errorf("teacher body lacks %q", want)
		}
	}
	subj, body = resetEmail("Ana", "https://x/sifre-sifirla?token=t", "")
	if subj != "SİMART — Şifrənizi sıfırlayın" || !strings.Contains(body, "Salam Ana") || strings.Contains(body, "müəllim") {
		t.Errorf("family email changed: %s / %s", subj, body)
	}
}

func TestResetMailerSendsTeacherEmail(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer key" {
			t.Errorf("auth header: %q", r.Header.Get("Authorization"))
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	m := newResetMailer("key", "SİMART <no-reply@x>", "https://app.example")
	m.endpoint = srv.URL
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := m.send(ctx, "t@example.com", "Müəllim", "raw", resetKindTeacher); err != nil {
		t.Fatal(err)
	}
	if got["subject"] != "SİMART — Müəllim hesabınızın şifrəsini sıfırlayın" {
		t.Errorf("subject: %v", got["subject"])
	}
	if !strings.Contains(got["html"].(string), "token=raw&amp;kind=teacher") {
		t.Errorf("html lacks the teacher link: %v", got["html"])
	}
}

// Validation that answers before the database is touched (no pool here).
func TestForgotPasswordValidation(t *testing.T) {
	h := New(nil, testTokens(t), Config{FrontendBaseURL: "http://x"}).Routes()
	for _, tc := range []struct {
		name, body string
		want       int
		msg        string
	}{
		{"bad kind", `{"email":"a@b.az","kind":"admin"}`, http.StatusBadRequest, msgKindInvalid},
		{"teacher bad email", `{"email":"nope","kind":"teacher"}`, http.StatusBadRequest, "A valid email is required."},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/identity/forgot-password", strings.NewReader(tc.body))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want || !strings.Contains(rec.Body.String(), tc.msg) {
			t.Errorf("%s: %d %s", tc.name, rec.Code, rec.Body.String())
		}
	}
}
