package identity

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
	"simart/internal/platform/password"
)

func TestInviteCodes(t *testing.T) {
	seen := map[string]bool{}
	for range 2000 {
		c := newInviteCode()
		if len(c) != inviteLen {
			t.Fatalf("code %q has length %d", c, len(c))
		}
		for _, r := range c {
			if strings.ContainsRune("0O1IL", r) || !strings.ContainsRune(inviteAlphabet, r) {
				t.Fatalf("code %q has a forbidden character %q", c, r)
			}
		}
		if normalizeInviteCode(c) != c {
			t.Fatalf("code %q doesn't round-trip", c)
		}
		seen[c] = true
	}
	if len(seen) < 1990 {
		t.Fatalf("only %d distinct codes out of 2000", len(seen))
	}

	for in, want := range map[string]string{
		"ABCD-2345":    "ABCD2345",
		"abcd2345":     "ABCD2345",
		" ab cd-23 45": "ABCD2345",
		"ABCD-234":     "", // too short
		"ABCD-23456":   "", // too long
		"ABCD-2340":    "", // 0 isn't in the alphabet
		"ABCO-2345":    "", // nor O
		"ABCD_2345":    "", // unknown separator
		"":             "",
	} {
		if got := normalizeInviteCode(in); got != want {
			t.Errorf("normalizeInviteCode(%q) = %q, want %q", in, got, want)
		}
	}
	if got := formatInviteCode("ABCD2345"); got != "ABCD-2345" {
		t.Errorf("formatInviteCode = %q", got)
	}
}

func TestDecideLink(t *testing.T) {
	for _, tc := range []struct {
		name                                      string
		same                                      bool
		fcParents, fcOther, fpParents, fpChildren int
		want                                      linkPlan
	}{
		{"same family", true, 1, 0, 1, 1, planAlreadyLinked},
		{"parentless child joins a lone parent", false, 0, 0, 1, 0, planMoveChild},
		{"parentless child joins a family with kids", false, 0, 0, 2, 3, planMoveChild},
		{"lone parent becomes 2nd parent", false, 1, 0, 1, 0, planMoveParent},
		{"lone parent, child has siblings", false, 1, 2, 1, 0, planMoveParent},
		{"child's family already has 2 parents", false, 2, 0, 1, 0, planFamilyFull},
		{"parent has own children", false, 1, 0, 1, 1, planBothHaveFamilies},
		{"parent's family has 2 parents", false, 1, 0, 2, 0, planBothHaveFamilies},
	} {
		got := decideLink(tc.same, tc.fcParents, tc.fcOther, tc.fpParents, tc.fpChildren)
		if got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}
}

func TestChildSignupValidate(t *testing.T) {
	today := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	ok := childSignupBody{Name: "Aysu", Email: "a@example.com", Password: "secret1", Pin: "1234",
		AvatarEmoji: "🦊", Gender: "girl", DateOfBirth: Date{Time: time.Date(2016, 5, 1, 0, 0, 0, 0, time.UTC)}, City: "Bakı"}
	if msg := ok.validate(today); msg != "" {
		t.Fatalf("valid body rejected: %s", msg)
	}
	for _, tc := range []struct {
		name string
		mod  func(*childSignupBody)
		want string
	}{
		{"no name", func(b *childSignupBody) { b.Name = " " }, msgNameRequired},
		{"bad email", func(b *childSignupBody) { b.Email = "nope" }, msgEmailInvalid},
		{"short password", func(b *childSignupBody) { b.Password = "12345" }, msgPasswordShort},
		{"blank password", func(b *childSignupBody) { b.Password = "      " }, msgPasswordShort},
		{"3-digit pin", func(b *childSignupBody) { b.Pin = "123" }, msgPinInvalid},
		{"letters in pin", func(b *childSignupBody) { b.Pin = "12a4" }, msgPinInvalid},
		{"no pin is fine", func(b *childSignupBody) { b.Pin = "" }, ""},
		{"blank pin is invalid", func(b *childSignupBody) { b.Pin = "    " }, msgPinInvalid},
		{"no avatar is fine", func(b *childSignupBody) { b.AvatarEmoji = "" }, ""},
		{"blank avatar is fine", func(b *childSignupBody) { b.AvatarEmoji = "  " }, ""},
		{"bad gender", func(b *childSignupBody) { b.Gender = "x" }, msgGenderInvalid},
		{"no birth date", func(b *childSignupBody) { b.DateOfBirth = Date{} }, msgDobRequired},
		{"future birth date", func(b *childSignupBody) { b.DateOfBirth = Date{Time: today.AddDate(0, 0, 2)} }, msgDobFuture},
		{"no city", func(b *childSignupBody) { b.City = "" }, msgCityRequired},
	} {
		b := ok
		tc.mod(&b)
		if got := b.validate(today); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

// TestAccountRoutes checks auth, validation and rate limits that answer
// before the database is touched (the store has no pool here).
func TestAccountRoutes(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	h := New(nil, tokens, Config{FrontendBaseURL: "http://x"}).Routes()

	familyID, childID := uuid.New(), uuid.New()
	parent, _ := tokens.IssueFamily(familyID, uuid.New(), "p@example.com")
	kid, _ := tokens.IssueChild(childID, "c@example.com")
	admin, _ := tokens.IssueAdmin(uuid.New(), "a@example.com")
	teacher, _ := tokens.IssueTeacher(uuid.New(), "t@example.com")
	fam := "/api/identity/families/" + familyID.String()
	other := "/api/identity/children/" + uuid.New().String()

	do := func(method, path, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	for _, tc := range []struct {
		name, method, path, token, body string
		want                            int
	}{
		{"old add-child is gone", "POST", fam + "/children", parent, `{}`, http.StatusMethodNotAllowed},
		{"child signup bad body", "POST", "/api/identity/child/signup", "", `{"name":""}`, http.StatusBadRequest},
		{"child login blank", "POST", "/api/identity/child/login", "", `{}`, http.StatusBadRequest},
		{"me no token", "GET", "/api/identity/me", "", "", http.StatusUnauthorized},
		{"me admin", "GET", "/api/identity/me", admin, "", http.StatusForbidden},
		{"invite teacher", "GET", "/api/identity/invite", teacher, "", http.StatusForbidden},
		{"regenerate admin", "POST", "/api/identity/invite/regenerate", admin, "", http.StatusForbidden},
		{"preview admin", "GET", "/api/identity/invite/ABCD2345", admin, "", http.StatusForbidden},
		{"link admin", "POST", "/api/identity/link", admin, `{"code":"ABCD2345"}`, http.StatusForbidden},
		{"link bad code", "POST", "/api/identity/link", kid, `{"code":"0000"}`, http.StatusBadRequest},
		{"unlink as child", "POST", fam + "/children/" + childID.String() + "/unlink", kid, "", http.StatusForbidden},
		{"unlink other family", "POST", "/api/identity/families/" + uuid.New().String() + "/children/" + childID.String() + "/unlink", parent, "", http.StatusForbidden},
		{"parent PIN check with child token", "POST", "/api/identity/verify-pin", kid, `{"pin":"1234"}`, http.StatusForbidden},
		{"parent PIN change with child token", "POST", "/api/identity/change-pin", kid, `{}`, http.StatusForbidden},
		{"child PIN of another child", "POST", other + "/verify-pin", kid, `{"pin":"1234"}`, http.StatusForbidden},
		{"another child's profile change", "POST", other + "/profile-change-requests", kid, `{}`, http.StatusForbidden},
		{"children list with child token", "GET", fam + "/children", kid, "", http.StatusForbidden},
		{"family requests with child token", "GET", fam + "/profile-change-requests/pending", kid, "", http.StatusForbidden},
		{"forgot bad kind", "POST", "/api/identity/forgot-password", "", `{"email":"a@b.c","kind":"teacher"}`, http.StatusBadRequest},
	} {
		if rec := do(tc.method, tc.path, tc.token, tc.body); rec.Code != tc.want {
			t.Errorf("%s: got %d, want %d (%s)", tc.name, rec.Code, tc.want, rec.Body.String())
		}
	}

	// Code attempts are rate limited per account: 20 per 10 minutes.
	limited := false
	for i := range 25 {
		rec := do("GET", "/api/identity/invite/bad", parent, "")
		if rec.Code == http.StatusTooManyRequests {
			if i < 20 {
				t.Fatalf("limited after only %d attempts", i)
			}
			if !strings.Contains(rec.Body.String(), "Çox cəhd") {
				t.Errorf("429 body: %s", rec.Body.String())
			}
			limited = true
			break
		}
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("attempt %d: got %d", i, rec.Code)
		}
	}
	if !limited {
		t.Fatal("preview was never rate limited")
	}
	// Another account still gets through (until the per-IP limit).
	if rec := do("POST", "/api/identity/link", kid, `{"code":"bad"}`); rec.Code != http.StatusBadRequest {
		t.Errorf("other account: got %d", rec.Code)
	}
}

func TestOptionalPin(t *testing.T) {
	for pin, want := range map[string]bool{"": true, "1234": true, "0000": true, "123": false, "12345": false, "12a4": false, " ": false} {
		if got := validOptionalPin(pin); got != want {
			t.Errorf("validOptionalPin(%q) = %v, want %v", pin, got, want)
		}
	}
	if h, err := optionalPinHash(""); err != nil || h != nil {
		t.Fatalf(`optionalPinHash("") = %v, %v; want nil, nil`, h, err)
	}
	h, err := optionalPinHash("1234")
	if err != nil || h == nil || !password.Verify(*h, "1234") || password.Verify(*h, "4321") {
		t.Fatalf(`optionalPinHash("1234") did not give a verifying hash (err %v)`, err)
	}
}
