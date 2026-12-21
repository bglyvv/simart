package auth

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

const testKey = "test-signing-key-that-is-long-enough-123"

func TestIssueAndParse(t *testing.T) {
	tk, err := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	if err != nil {
		t.Fatal(err)
	}
	family, parent := uuid.New(), uuid.New()
	raw, err := tk.IssueFamily(family, parent, "a@b.az")
	if err != nil {
		t.Fatal(err)
	}

	// Wire shape the .NET validator expects: aud is a plain string.
	payload, _ := base64.RawURLEncoding.DecodeString(strings.Split(raw, ".")[1])
	var m map[string]any
	_ = json.Unmarshal(payload, &m)
	if m["aud"] != "SimartFrontend" || m["iss"] != "SimartBackend" || m["sub"] != parent.String() ||
		m["familyId"] != family.String() || m["email"] != "a@b.az" {
		t.Fatalf("unexpected payload %v", m)
	}
	if _, has := m["adminId"]; has {
		t.Fatal("family token must not carry adminId")
	}

	c, err := tk.Parse(raw)
	if err != nil || c.FamilyID != family.String() || c.Subject != parent.String() {
		t.Fatalf("parse: %v %+v", err, c)
	}
}

func TestRejects(t *testing.T) {
	tk, _ := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	other, _ := NewTokens(testKey+"x", "SimartBackend", "SimartFrontend")
	wrongAud, _ := NewTokens(testKey, "SimartBackend", "Other")
	raw, _ := other.IssueAdmin(uuid.New(), "x@y.az")
	if _, err := tk.Parse(raw); err == nil {
		t.Error("token signed with another key accepted")
	}
	raw, _ = wrongAud.IssueAdmin(uuid.New(), "x@y.az")
	if _, err := tk.Parse(raw); err == nil {
		t.Error("token for another audience accepted")
	}
	expired, _ := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	expired.now = func() time.Time { return time.Now().Add(-TokenLifetime - 10*time.Minute) }
	raw, _ = expired.IssueAdmin(uuid.New(), "x@y.az")
	if _, err := tk.Parse(raw); err == nil {
		t.Error("expired token accepted")
	}
	if _, err := NewTokens("short", "a", "b"); err == nil {
		t.Error("short key accepted")
	}
}

func TestRequireMiddleware(t *testing.T) {
	tk, _ := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	h := tk.Require(func(w http.ResponseWriter, r *http.Request) {
		if !IsAdmin(r) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	rec := httptest.NewRecorder()
	h(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusUnauthorized || rec.Header().Get("WWW-Authenticate") != "Bearer" || rec.Body.Len() != 0 {
		t.Errorf("no token: %d %q", rec.Code, rec.Header().Get("WWW-Authenticate"))
	}

	family, _ := tk.IssueFamily(uuid.New(), uuid.New(), "p@x.az")
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Authorization", "Bearer "+family)
	rec = httptest.NewRecorder()
	h(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("family token on admin endpoint: %d, want 403", rec.Code)
	}

	admin, _ := tk.IssueAdmin(uuid.New(), "a@x.az")
	req.Header.Set("Authorization", "bearer "+admin) // scheme is case-insensitive
	rec = httptest.NewRecorder()
	h(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Errorf("admin token: %d, want 204", rec.Code)
	}
}

func TestTeacherTokenIsDisjoint(t *testing.T) {
	tk, err := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	if err != nil {
		t.Fatal(err)
	}
	teacher := uuid.New()
	raw, err := tk.IssueTeacher(teacher, "t@b.az")
	if err != nil {
		t.Fatal(err)
	}
	c, err := tk.Parse(raw)
	if err != nil || c.TeacherID != teacher.String() || c.Subject != teacher.String() {
		t.Fatalf("parse: %v %+v", err, c)
	}
	if c.FamilyID != "" || c.AdminID != "" || c.PartnerID != "" {
		t.Fatalf("teacher token carries another account claim: %+v", c)
	}
}

func TestChildTokenIsDisjoint(t *testing.T) {
	tk, err := NewTokens(testKey, "SimartBackend", "SimartFrontend")
	if err != nil {
		t.Fatal(err)
	}
	child := uuid.New()
	raw, err := tk.IssueChild(child, "c@b.az")
	if err != nil {
		t.Fatal(err)
	}

	payload, _ := base64.RawURLEncoding.DecodeString(strings.Split(raw, ".")[1])
	var m map[string]any
	_ = json.Unmarshal(payload, &m)
	if m["sub"] != child.String() || m["childId"] != child.String() || m["email"] != "c@b.az" {
		t.Fatalf("unexpected payload %v", m)
	}
	for _, k := range []string{"familyId", "adminId", "partnerId", "teacherId"} {
		if _, has := m[k]; has {
			t.Fatalf("child token must not carry %s: %v", k, m)
		}
	}

	c, err := tk.Parse(raw)
	if err != nil || c.ChildID != child.String() || c.Subject != child.String() {
		t.Fatalf("parse: %v %+v", err, c)
	}

	// Through Require: only ChildID (and Subject) resolve.
	var got struct {
		child, family, admin, partner, teacher, isAdmin bool
		childID                                         uuid.UUID
	}
	h := tk.Require(func(w http.ResponseWriter, r *http.Request) {
		got.childID, got.child = ChildID(r)
		_, got.family = FamilyID(r)
		_, got.admin = AdminID(r)
		_, got.partner = PartnerID(r)
		_, got.teacher = TeacherID(r)
		got.isAdmin = IsAdmin(r)
		w.WriteHeader(http.StatusNoContent)
	})
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	h(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("child token rejected by Require: %d", rec.Code)
	}
	if !got.child || got.childID != child {
		t.Errorf("ChildID: %v %v", got.childID, got.child)
	}
	if got.family || got.admin || got.partner || got.teacher || got.isAdmin {
		t.Errorf("child token passed another account check: %+v", got)
	}

	// And the other way: no other token type yields a ChildID.
	others := []func() (string, error){
		func() (string, error) { return tk.IssueFamily(uuid.New(), uuid.New(), "p@x.az") },
		func() (string, error) { return tk.IssueAdmin(uuid.New(), "a@x.az") },
		func() (string, error) { return tk.IssuePartner(uuid.New(), "pa@x.az") },
		func() (string, error) { return tk.IssueTeacher(uuid.New(), "t@x.az") },
	}
	for i, issue := range others {
		tok, _ := issue()
		var ok bool
		h := tk.Require(func(w http.ResponseWriter, r *http.Request) { _, ok = ChildID(r) })
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		h(httptest.NewRecorder(), req)
		if ok {
			t.Errorf("token type %d yields a ChildID", i)
		}
	}
}
