package identity

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

func TestNormalizeSchool(t *testing.T) {
	str := func(s string) *string { return &s }
	long := strings.Repeat("ə", maxSchoolLen) // 200 runes, 400 bytes: allowed
	for _, tc := range []struct {
		name string
		in   *string
		want *string
		msg  string
	}{
		{"nil", nil, nil, ""},
		{"empty", str(""), nil, ""},
		{"blank", str("   "), nil, ""},
		{"trimmed", str("  Bakı şəhəri 6 nömrəli tam orta məktəb "), str("Bakı şəhəri 6 nömrəli tam orta məktəb"), ""},
		{"200 runes", str(long), str(long), ""},
		{"200 runes after trim", str("  " + long + "  "), str(long), ""},
		{"201 runes", str(long + "a"), nil, msgSchoolTooLong},
	} {
		got, msg := normalizeSchool(tc.in)
		if msg != tc.msg {
			t.Errorf("%s: msg %q, want %q", tc.name, msg, tc.msg)
		}
		if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestOptionalSchoolJSON(t *testing.T) {
	for _, tc := range []struct {
		body      string
		set       bool
		value     *string
		wantError bool
	}{
		{`{"newName":"A","newAvatarEmoji":"🦊"}`, false, nil, false},
		{`{"newSchool":null}`, true, nil, false},
		{`{"newSchool":""}`, true, ptr(""), false},
		{`{"newSchool":"Məktəb 1"}`, true, ptr("Məktəb 1"), false},
		{`{"newSchool":5}`, false, nil, true},
	} {
		var b profileChangeBody
		err := json.Unmarshal([]byte(tc.body), &b)
		if (err != nil) != tc.wantError {
			t.Errorf("%s: err %v", tc.body, err)
			continue
		}
		if tc.wantError {
			continue
		}
		if b.NewSchool.Set != tc.set {
			t.Errorf("%s: set %v, want %v", tc.body, b.NewSchool.Set, tc.set)
		}
		if (b.NewSchool.Value == nil) != (tc.value == nil) || (tc.value != nil && *b.NewSchool.Value != *tc.value) {
			t.Errorf("%s: value %v, want %v", tc.body, b.NewSchool.Value, tc.value)
		}
	}
}

func ptr(s string) *string { return &s }

func TestProfileChangeBodyNormalize(t *testing.T) {
	ok := profileChangeBody{NewName: " Aysu ", NewAvatarEmoji: "🦊"}
	name, avatar, school, msg := ok.normalize()
	if msg != "" || name != "Aysu" || avatar != "🦊" || school != nil {
		t.Fatalf("no school key: %q %q %v %q", name, avatar, school, msg)
	}
	ok.NewSchool = optionalSchool{Set: true, Value: ptr("  Məktəb 7 ")}
	if _, _, school, msg = ok.normalize(); msg != "" || school == nil || *school != "Məktəb 7" {
		t.Fatalf("school set: %v %q", school, msg)
	}
	ok.NewSchool = optionalSchool{Set: true, Value: ptr("")}
	if _, _, school, msg = ok.normalize(); msg != "" || school != nil {
		t.Fatalf("school cleared: %v %q", school, msg)
	}
	ok.NewSchool = optionalSchool{Set: true, Value: ptr(strings.Repeat("a", 201))}
	if _, _, _, msg = ok.normalize(); msg != msgSchoolTooLong {
		t.Fatalf("long school: %q", msg)
	}
	if _, _, _, msg = (profileChangeBody{NewAvatarEmoji: "🦊"}).normalize(); msg != msgNameRequired {
		t.Fatalf("no name: %q", msg)
	}
}

// The avatar is optional: empty, blank, missing or null all mean "no
// avatar" and normalize to "".
func TestProfileChangeNoAvatar(t *testing.T) {
	for _, raw := range []string{
		`{"newName":"Aysu","newAvatarEmoji":""}`,
		`{"newName":"Aysu","newAvatarEmoji":"  "}`,
		`{"newName":"Aysu","newAvatarEmoji":null}`,
		`{"newName":"Aysu"}`,
	} {
		var b profileChangeBody
		if err := json.Unmarshal([]byte(raw), &b); err != nil {
			t.Fatalf("%s: %v", raw, err)
		}
		name, avatar, _, msg := b.normalize()
		if msg != "" || name != "Aysu" || avatar != "" {
			t.Fatalf("%s: %q %q %q", raw, name, avatar, msg)
		}
	}
	if _, _, _, msg := (profileChangeBody{NewName: " "}).normalize(); msg != msgNameRequired {
		t.Fatalf("blank name, no avatar: %q", msg)
	}
}

func TestChildSignupNoAvatar(t *testing.T) {
	today := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	for _, raw := range []string{
		`{"name":"Aysu","email":"a@example.com","password":"secret1","pin":"1234","avatarEmoji":"","gender":"girl","dateOfBirth":"2016-05-01","city":"Bakı"}`,
		`{"name":"Aysu","email":"a@example.com","password":"secret1","pin":"1234","avatarEmoji":null,"gender":"girl","dateOfBirth":"2016-05-01","city":"Bakı"}`,
		`{"name":"Aysu","email":"a@example.com","password":"secret1","pin":"1234","gender":"girl","dateOfBirth":"2016-05-01","city":"Bakı"}`,
	} {
		var b childSignupBody
		if err := json.Unmarshal([]byte(raw), &b); err != nil {
			t.Fatalf("%s: %v", raw, err)
		}
		if msg := b.validate(today); msg != "" {
			t.Fatalf("%s: %q", raw, msg)
		}
		if b.AvatarEmoji != "" {
			t.Fatalf("%s: avatar %q", raw, b.AvatarEmoji)
		}
	}
}

func TestChildSignupValidateSchool(t *testing.T) {
	today := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	b := childSignupBody{Name: "Aysu", Email: "a@example.com", Password: "secret1", Pin: "1234",
		AvatarEmoji: "🦊", Gender: "girl", DateOfBirth: Date{Time: time.Date(2016, 5, 1, 0, 0, 0, 0, time.UTC)}, City: "Bakı"}
	b.School = ptr("Bakı şəhəri 6 nömrəli tam orta məktəb")
	if msg := b.validate(today); msg != "" {
		t.Fatalf("valid school rejected: %s", msg)
	}
	b.School = ptr("")
	if msg := b.validate(today); msg != "" {
		t.Fatalf("empty school rejected: %s", msg)
	}
	b.School = ptr(strings.Repeat("x", 201))
	if msg := b.validate(today); msg != msgSchoolTooLong {
		t.Fatalf("long school: got %q", msg)
	}
}

// TestAdminUpdateChildSchoolValidation: a too-long school is a 400 before
// the database is touched (the store has no pool here).
func TestAdminUpdateChildSchoolValidation(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	h := New(nil, tokens, Config{FrontendBaseURL: "http://x"}).Routes()
	admin, _ := tokens.IssueAdmin(uuid.New(), "a@example.com")
	body := `{"name":"Aysu","city":"Bakı","school":"` + strings.Repeat("a", 201) + `"}`
	req := httptest.NewRequest(http.MethodPatch, "/api/admin/children/"+uuid.New().String(), strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+admin)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), msgSchoolTooLong) {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
}
