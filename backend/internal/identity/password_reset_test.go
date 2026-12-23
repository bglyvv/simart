package identity

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/ratelimit"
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
	if got := m.resetLink("a+b/c", resetKindParent); got != "https://app.example/sifre-sifirla?token=a%2Bb%2Fc&kind=parent" {
		t.Errorf("parent link: %s", got)
	}
	if got := m.resetLink("tok", resetKindChild); got != "https://app.example/sifre-sifirla?token=tok&kind=child" {
		t.Errorf("child link: %s", got)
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
	for kind, subject := range map[string]string{
		resetKindParent: "SİMART — Şifrənizi sıfırlayın", resetKindChild: "SİMART — Şifrəni sıfırla",
		resetKindTeacher: "SİMART — Müəllim hesabınızın şifrəsini sıfırlayın",
		resetKindPartner: "SİMART — Partnyor hesabınızın şifrəsini sıfırlayın",
	} {
		line := map[string]string{
			resetKindParent:  "<p>Hesab növü: <strong>Valideyn</strong><br>Daxil olarkən «Valideyn» seçin.</p>",
			resetKindChild:   "<p>Hesab növü: <strong>Uşaq</strong><br>Daxil olarkən «Uşaq» seç.</p>",
			resetKindTeacher: "<p>Hesab növü: <strong>Müəllim</strong></p>",
			resetKindPartner: "<p>Hesab növü: <strong>Partnyor</strong></p>",
		}[kind]
		can, formal := "bilərsiniz", true
		if kind == resetKindChild {
			can, formal = "bilərsən", false
		}
		link := "https://x/sifre-sifirla?token=t&amp;kind=" + kind
		subj, body = resetEmail("Ana", "https://x/sifre-sifirla?token=t&kind="+kind, kind)
		if subj != subject || strings.Count(body, "Hesab növü:") != 1 || strings.Contains(body, "nəzərə almayın") != formal || strings.Contains(body, "siz ") != formal ||
			// request, account type, "the link below:", then the link itself
			!strings.Contains(body, "tələbi aldıq.</p>\n"+line+"\n<p>Aşağıdakı linkə klikləyərək yeni şifrə təyin edə "+can+
				" — link 1 saat etibarlıdır:</p>\n<p><a href=\""+link+"\">"+link+"</a></p>\n") ||
			!strings.Contains(body, " Ana,</p>") || strings.Contains(body, "%!") {
			t.Errorf("%s email: %s / %s", kind, subj, body)
		}
		t.Logf("%s: %s\n%s", kind, subj, body)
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

func TestFamilyAccountForReset(t *testing.T) {
	aParent, aChild := &parent{}, &child{}
	for _, kind := range []string{resetKindParent, resetKindChild, ""} {
		for _, has := range []string{"parent", "child", "none"} {
			var calls string
			p, c, err := familyAccountForReset(kind,
				func() (*parent, error) {
					calls += "p"
					if has == "parent" {
						return aParent, nil
					}
					return nil, nil
				},
				func() (*child, error) {
					calls += "c"
					if has == "child" {
						return aChild, nil
					}
					return nil, nil
				})
			if err != nil || (p != nil) != (has == "parent") || (c != nil) != (has == "child") {
				t.Errorf("kind %q, %s account: %v %v %v", kind, has, p, c, err)
			}
			if has == "none" && len(calls) != 2 {
				t.Errorf("kind %q, unknown email: lookups %q, want both", kind, calls)
			}
		}
		// A failed lookup is an error, not "no account".
		boom := errors.New("boom")
		if _, _, err := familyAccountForReset(kind, func() (*parent, error) { return nil, boom },
			func() (*child, error) { return nil, boom }); !errors.Is(err, boom) {
			t.Errorf("kind %q: error lost: %v", kind, err)
		}
	}
}

// Every kind against every account, with a fake mail server: who gets the
// token and which link is sent. Skipped without IDENTITY_TEST_DATABASE_URL.
func TestForgotPasswordSQL(t *testing.T) {
	pool := testDatabase(t)
	ctx := context.Background()
	var sent []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m map[string]any
		_ = json.NewDecoder(r.Body).Decode(&m)
		sent = append(sent, m)
	}))
	defer srv.Close()

	s := New(pool, testTokens(t), Config{ResendAPIKey: "k", ResendFromAddress: "x@simart.test", FrontendBaseURL: "https://app.example"})
	s.mailer.endpoint = srv.URL
	s.forgotLimitIP = ratelimit.New(1000, time.Hour)
	s.forgotLimitEmail = ratelimit.New(1000, time.Hour)
	h := s.Routes()
	signup := func(path, body string) {
		t.Helper()
		if rec := call(h, "POST", path, "", body); rec.Code/100 != 2 {
			t.Fatalf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	signup("/api/identity/signup", `{"fullName":"Ana","email":"parent@simart.test","password":"123456"}`)
	signup("/api/identity/child/signup", `{"name":"Uşaq","email":"child@simart.test","password":"123456","gender":"boy","dateOfBirth":"2015-01-01","city":"Bakı"}`)
	signup("/api/teachers/signup", `{"fullName":"Müəllim","email":"teacher@simart.test","password":"12345678"}`)
	signup("/api/partners/signup", `{"businessName":"Kitab","email":"partner@simart.test","password":"12345678","phone":"+994501234567","businessType":"bookstore"}`)
	// The parent's email is a teacher's too, which is allowed.
	signup("/api/teachers/signup", `{"fullName":"Ana","email":"parent@simart.test","password":"12345678"}`)

	var empty http.Header
	for _, tc := range []struct{ email, kind, want string }{
		{"parent@simart.test", "parent", "parent"},
		{"parent@simart.test", "", "parent"},
		{" Parent@Simart.TEST ", "child", "parent"},
		{"child@simart.test", "child", "child"},
		{"child@simart.test", "parent", "child"},
		{"child@simart.test", "", "child"},
		{"none@simart.test", "parent", ""},
		{"none@simart.test", "child", ""},
		{"none@simart.test", "", ""},
		{"teacher@simart.test", "parent", ""},
		{"teacher@simart.test", "child", ""},
		{"partner@simart.test", "", ""},
		{"partner@simart.test", "child", ""},
		{"child@simart.test", "teacher", ""},
		{"child@simart.test", "partner", ""},
		{"parent@simart.test", "partner", ""},
		{"parent@simart.test", "teacher", "teacher"},
		{"teacher@simart.test", "teacher", "teacher"},
		{"partner@simart.test", "partner", "partner"},
	} {
		sent = nil
		if _, err := pool.Exec(ctx, `DELETE FROM password_reset_tokens`); err != nil {
			t.Fatal(err)
		}
		rec := call(h, "POST", "/api/identity/forgot-password", "", `{"email":"`+tc.email+`","kind":"`+tc.kind+`"}`)
		if empty == nil {
			empty = rec.Header()
		}
		if rec.Code != 204 || rec.Body.Len() != 0 || !reflect.DeepEqual(rec.Header(), empty) {
			t.Errorf("%+v: %d %q %v", tc, rec.Code, rec.Body, rec.Header())
		}
		var owner string
		err := pool.QueryRow(ctx, `SELECT CASE WHEN parent_id IS NOT NULL THEN 'parent' WHEN child_id IS NOT NULL THEN 'child'
			WHEN teacher_id IS NOT NULL THEN 'teacher' ELSE 'partner' END FROM password_reset_tokens`).Scan(&owner)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			t.Fatal(err)
		}
		if owner != tc.want {
			t.Errorf("%+v: token for %q", tc, owner)
		}
		if tc.want == "" {
			if len(sent) != 0 {
				t.Errorf("%+v: sent %v", tc, sent)
			}
			continue
		}
		if len(sent) != 1 {
			t.Fatalf("%+v: %d emails", tc, len(sent))
		}
		to := sent[0]["to"].([]any)[0]
		if to != normalizeEmail(tc.email) || !strings.Contains(sent[0]["html"].(string), "&amp;kind="+tc.want+`"`) {
			t.Errorf("%+v: %v", tc, sent[0])
		}
	}

	// A deactivated parent is not found through either kind.
	if _, err := pool.Exec(ctx, `UPDATE parents SET is_deleted = true`); err != nil {
		t.Fatal(err)
	}
	sent = nil
	for _, kind := range []string{"parent", "child"} {
		call(h, "POST", "/api/identity/forgot-password", "", `{"email":"parent@simart.test","kind":"`+kind+`"}`)
	}
	if len(sent) != 0 {
		t.Errorf("a deactivated parent got %v", sent)
	}
}
