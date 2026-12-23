package identity

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestNormalizePhone(t *testing.T) {
	for _, tc := range []struct {
		in, want string
		ok       bool
	}{
		{"+994 50 123 45 67", "+994 50 123 45 67", true},
		{"  (012)  555-12-34 ", "(012) 555-12-34", true},
		{"0501234567", "0501234567", true},
		{"1234567", "1234567", true},
		{"123456", "", false},                // 6 digits
		{strings.Repeat("1", 21), "", false}, // 21 digits
		{strings.Repeat("1", 20), strings.Repeat("1", 20), true},
		{"994+501234567", "", false},    // + not first
		{"+994 50 abc 4567", "", false}, // letters
		{"050.123.45.67", "", false},    // dots
		{"", "", false},
	} {
		got, ok := normalizePhone(tc.in)
		if ok != tc.ok || got != tc.want {
			t.Errorf("%q: got %q %v, want %q %v", tc.in, got, ok, tc.want, tc.ok)
		}
	}
}

func TestPartnerSignupValidate(t *testing.T) {
	ok := partnerSignupBody{BusinessName: " Kitab Evi ", Email: "shop@example.az", Password: "12345678",
		Phone: "+994 50 123 45 67", BusinessType: "bookstore"}
	for _, tc := range []struct {
		name string
		mod  func(*partnerSignupBody)
		want string
	}{
		{"ok", func(*partnerSignupBody) {}, ""},
		{"name blank", func(b *partnerSignupBody) { b.BusinessName = "  " }, msgPartnerNameInvalid},
		{"name too long", func(b *partnerSignupBody) { b.BusinessName = strings.Repeat("ş", 101) }, msgPartnerNameInvalid},
		{"name 100 ok", func(b *partnerSignupBody) { b.BusinessName = strings.Repeat("ş", 100) }, ""},
		{"bad email", func(b *partnerSignupBody) { b.Email = "shop@x" }, msgTeacherEmailInvalid},
		{"short password", func(b *partnerSignupBody) { b.Password = "1234567" }, "Şifrə ən azı 8 simvol olmalıdır."},
		{"bad phone", func(b *partnerSignupBody) { b.Phone = "12" }, msgPartnerPhoneInvalid},
		{"no type", func(b *partnerSignupBody) { b.BusinessType = "" }, msgPartnerTypeInvalid},
		{"unknown type", func(b *partnerSignupBody) { b.BusinessType = "Bookstore" }, msgPartnerTypeInvalid},
	} {
		b := ok
		tc.mod(&b)
		_, _, got := b.validate()
		if got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
	name, phone, _ := ok.validate()
	if name != "Kitab Evi" || phone != "+994 50 123 45 67" {
		t.Errorf("not trimmed: %q %q", name, phone)
	}
	for _, slug := range []string{"bookstore", "cafe", "bank", "toy_store", "education", "entertainment", "other"} {
		if !validBusinessType(slug) {
			t.Errorf("slug %s rejected", slug)
		}
	}
}

func TestPartnerLoginOutcome(t *testing.T) {
	for _, tc := range []struct {
		name        string
		found, pwOK bool
		status      string
		code        int
		msg         string
		ok          bool
	}{
		{"unknown", false, false, "", 401, "", false},
		{"wrong password pending", true, false, "pending", 401, "", false},
		{"wrong password active", true, false, "active", 401, "", false},
		{"pending", true, true, "pending", 403, msgPartnerPending, false},
		{"rejected", true, true, "rejected", 403, msgPartnerRejected, false},
		{"active", true, true, "active", 200, "", true},
	} {
		code, msg, ok := partnerLoginOutcome(tc.found, tc.pwOK, tc.status)
		if code != tc.code || msg != tc.msg || ok != tc.ok {
			t.Errorf("%s: got %d %q %v", tc.name, code, msg, ok)
		}
	}
}

func TestPartnerReviewProblem(t *testing.T) {
	for _, tc := range []struct{ current, target, want string }{
		{"pending", "active", ""},
		{"rejected", "active", ""},
		{"active", "active", msgPartnerAlreadyActive},
		{"pending", "rejected", ""},
		{"active", "rejected", msgPartnerRejectActive},
		{"rejected", "rejected", msgPartnerAlreadyReject},
	} {
		if got := partnerReviewProblem(tc.current, tc.target); got != tc.want {
			t.Errorf("%s→%s: got %q", tc.current, tc.target, got)
		}
	}
}

func TestResetPartnerTokenRuleAndEmail(t *testing.T) {
	id := uuid.New()
	if got := resetPasswordProblem(&resetToken{PartnerID: &id}, "1234567"); got != "Şifrə ən azı 8 simvol olmalıdır." {
		t.Errorf("partner 7 chars: %q", got)
	}
	if got := resetPasswordProblem(&resetToken{PartnerID: &id}, "12345678"); got != "" {
		t.Errorf("partner 8 chars: %q", got)
	}
	m := newResetMailer("k", "f", "https://app")
	if got := m.resetLink("tok", resetKindPartner); got != "https://app/sifre-sifirla?token=tok&kind=partner" {
		t.Errorf("partner link: %s", got)
	}
	subj, body := resetEmail("Kitab & Co", "https://app/sifre-sifirla?token=tok&kind=partner", resetKindPartner)
	if subj != "SİMART — Partnyor hesabınızın şifrəsini sıfırlayın" ||
		!strings.Contains(body, "Hörmətli Kitab &amp; Co") || !strings.Contains(body, "partnyor hesabınız") {
		t.Errorf("partner email: %s / %s", subj, body)
	}
	if (resetOwner{PartnerID: &id}).kind() != "partner" || (resetOwner{ParentID: &id}).kind() != "parent" ||
		(resetOwner{ChildID: &id}).kind() != "child" ||
		(resetOwner{}).empty() != true || (resetOwner{PartnerID: &id}).empty() {
		t.Error("resetOwner kind/empty")
	}
}

// Answers that come before the database (the store has no pool here).
func TestPartnerRoutesWithoutDB(t *testing.T) {
	tokens := testTokens(t)
	h := New(nil, tokens, Config{FrontendBaseURL: "http://x"}).Routes()
	family, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	partner, _ := tokens.IssuePartner(uuid.New(), "s@example.com")
	do := func(method, path, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.RemoteAddr = "203.0.113.9:1234"
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	pid := uuid.New().String()
	for _, tc := range []struct {
		name, method, path, token, body string
		want                            int
	}{
		{"signup invalid", "POST", "/api/partners/signup", "", `{"businessName":"","email":"a@b.az"}`, 400},
		{"signup bad type", "POST", "/api/partners/signup", "",
			`{"businessName":"X","email":"a@b.az","password":"12345678","phone":"0501234567","businessType":"zoo"}`, 400},
		{"login blank", "POST", "/api/partners/login", "", `{}`, 400},
		{"list no token", "GET", "/api/admin/partners", "", "", 401},
		{"list family token", "GET", "/api/admin/partners", family, "", 403},
		{"list partner token", "GET", "/api/admin/partners", partner, "", 403},
		{"approve no token", "POST", "/api/admin/partners/" + pid + "/approve", "", "", 401},
		{"approve family", "POST", "/api/admin/partners/" + pid + "/approve", family, "", 403},
		{"reject partner", "POST", "/api/admin/partners/" + pid + "/reject", partner, "", 403},
	} {
		if rec := do(tc.method, tc.path, tc.token, tc.body); rec.Code != tc.want {
			t.Errorf("%s: got %d %s", tc.name, rec.Code, rec.Body.String())
		}
	}

	// 10 signups per IP per hour; the 11th (even an invalid one) is 429.
	h = New(nil, tokens, Config{}).Routes()
	for i := 0; i < 10; i++ {
		if rec := do("POST", "/api/partners/signup", "", `{}`); rec.Code != 400 {
			t.Fatalf("signup %d: %d", i, rec.Code)
		}
	}
	rec := do("POST", "/api/partners/signup", "", `{}`)
	var e map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if rec.Code != http.StatusTooManyRequests || e["error"] != msgTooManyAttempts {
		t.Errorf("11th signup: %d %s", rec.Code, rec.Body.String())
	}
}

// The forgot-password limits answer 429 before the store is used, so a
// limited request never reaches the (nil) pool.
func TestForgotPasswordRateLimit(t *testing.T) {
	s := New(nil, testTokens(t), Config{})
	h := s.Routes()
	post := func(ip, body string) int {
		req := httptest.NewRequest("POST", "/api/identity/forgot-password", strings.NewReader(body))
		req.RemoteAddr = ip + ":1"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	// Use up one email's 5 without touching the database.
	for i := 0; i < 5; i++ {
		if !s.forgotLimitEmail.Allow("a@b.az") {
			t.Fatal("email limit too small")
		}
	}
	if code := post("198.51.100.1", `{"email":" A@B.az ","kind":"teacher"}`); code != 429 {
		t.Errorf("6th for one email (any case, any kind): %d", code)
	}
	// Use up one IP's 20.
	for i := 0; i < 20; i++ {
		s.forgotLimitIP.Allow("198.51.100.2")
	}
	if code := post("198.51.100.2", `{"email":"other@b.az"}`); code != 429 {
		t.Errorf("21st from one IP: %d", code)
	}
	// Validation 400s still come first.
	if code := post("198.51.100.2", `{"email":"x","kind":"partner"}`); code != 400 {
		t.Errorf("bad email: %d", code)
	}
}
