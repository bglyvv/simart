package family

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

// These tests never reach the database: every case is decided by the token,
// the path and the (faked) children lookup before any other query runs.

type accessFixture struct {
	t        *testing.T
	tokens   *auth.Tokens
	svc      *Service
	children map[uuid.UUID]*childInfo
	lookups  int
}

func newAccessFixture(t *testing.T) *accessFixture {
	t.Helper()
	tk, err := auth.NewTokens("test-signing-key-that-is-long-enough-123", "SimartBackend", "SimartFrontend")
	if err != nil {
		t.Fatal(err)
	}
	f := &accessFixture{t: t, tokens: tk, children: map[uuid.UUID]*childInfo{}}
	f.svc = New(nil, tk)
	f.svc.lookupChild = func(_ context.Context, id uuid.UUID) (*childInfo, error) {
		f.lookups++
		return f.children[id], nil
	}
	return f
}

func (f *accessFixture) addChild(family uuid.UUID, hasParent bool) uuid.UUID {
	id := uuid.New()
	f.children[id] = &childInfo{ID: id, FamilyID: family, Name: "Test", AvatarEmoji: "🦊", HasParent: hasParent}
	return id
}

func (f *accessFixture) parentToken(family uuid.UUID) string {
	raw, err := f.tokens.IssueFamily(family, uuid.New(), "p@test.az")
	if err != nil {
		f.t.Fatal(err)
	}
	return raw
}

func (f *accessFixture) childToken(child uuid.UUID) string {
	raw, err := f.tokens.IssueChild(child, "c@test.az")
	if err != nil {
		f.t.Fatal(err)
	}
	return raw
}

func (f *accessFixture) adminToken() string {
	raw, err := f.tokens.IssueAdmin(uuid.New(), "a@test.az")
	if err != nil {
		f.t.Fatal(err)
	}
	return raw
}

// do sends a request through h with the token.
func do(h http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// probe is a handler that runs only the ownership check and answers 200.
func (f *accessFixture) probe() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /owned/{childId}", f.tokens.Require(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := f.svc.ownedChild(w, r); ok {
			w.WriteHeader(http.StatusOK)
		}
	}))
	mux.HandleFunc("GET /path/{childId}", f.tokens.Require(func(w http.ResponseWriter, r *http.Request) {
		childID, who, ok := childPath(w, r)
		if !ok {
			return
		}
		var family *uuid.UUID
		if c := f.children[childID]; c != nil {
			family = &c.FamilyID
		}
		if ownerOK(w, childID, family, who) {
			w.WriteHeader(http.StatusOK)
		}
	}))
	return mux
}

func TestChildOwnershipRule(t *testing.T) {
	f := newAccessFixture(t)
	famA, famB := uuid.New(), uuid.New()
	a1 := f.addChild(famA, true)
	a2 := f.addChild(famA, true) // a sibling in the same family
	b1 := f.addChild(famB, true)
	unknown := uuid.New()
	h := f.probe()

	cases := []struct {
		name  string
		token string
		child uuid.UUID
		want  int
	}{
		{"parent, own child", f.parentToken(famA), a1, 200},
		{"parent, sibling", f.parentToken(famA), a2, 200},
		{"parent, other family", f.parentToken(famA), b1, 403},
		{"parent, unknown child", f.parentToken(famA), unknown, 404},
		{"child token, itself", f.childToken(a1), a1, 200},
		{"child token, its sibling", f.childToken(a1), a2, 403},
		{"child token, other family", f.childToken(a1), b1, 403},
		{"child token, unknown child", f.childToken(a1), unknown, 403},
		{"admin token", f.adminToken(), a1, 403},
	}
	for _, prefix := range []string{"/owned/", "/path/"} {
		for _, c := range cases {
			rec := do(h, "GET", prefix+c.child.String(), c.token, "")
			if rec.Code != c.want {
				t.Errorf("%s %s: got %d, want %d", prefix, c.name, rec.Code, c.want)
			}
		}
	}

	// A child token naming another child is refused before any lookup.
	f.lookups = 0
	do(h, "GET", "/owned/"+a2.String(), f.childToken(a1), "")
	if f.lookups != 0 {
		t.Errorf("a mismatched child token should not read the children table, %d lookups", f.lookups)
	}

	// The child's family is read on every request: moving it (linking) is
	// seen at once, for both the old and the new family's parent.
	f.children[a1].FamilyID = famB
	if got := do(h, "GET", "/owned/"+a1.String(), f.parentToken(famA), "").Code; got != 403 {
		t.Errorf("old family's parent after a move: got %d, want 403", got)
	}
	if got := do(h, "GET", "/owned/"+a1.String(), f.parentToken(famB), "").Code; got != 200 {
		t.Errorf("new family's parent after a move: got %d, want 200", got)
	}
	if got := do(h, "GET", "/owned/"+a1.String(), f.childToken(a1), "").Code; got != 200 {
		t.Errorf("the child itself after a move: got %d, want 200", got)
	}
}

func TestCallerOwns(t *testing.T) {
	fam, child, other := uuid.New(), uuid.New(), uuid.New()
	p := caller{family: fam}
	c := caller{child: child}
	if !p.mayAct(other) || !p.owns(other, fam) || p.owns(child, uuid.New()) {
		t.Error("a parent may name any child and owns its family's children only")
	}
	if !c.mayAct(child) || c.mayAct(other) || !c.owns(child, uuid.New()) || c.owns(other, fam) {
		t.Error("a child token acts for and owns itself only, whatever its family")
	}
}

func TestParentOnlyEndpointsRefuseChildTokens(t *testing.T) {
	f := newAccessFixture(t)
	fam := uuid.New()
	child := f.addChild(fam, true)
	h := f.svc.Routes()
	tok := f.childToken(child)

	cases := []struct{ method, path, body string }{
		{"POST", "/api/habits/families/" + fam.String() + "/tasks", `{"title":"x","xpValue":1}`},
		{"GET", "/api/habits/families/" + fam.String() + "/tasks", ""},
		{"DELETE", "/api/habits/families/" + fam.String() + "/tasks/" + uuid.NewString(), ""},
		{"GET", "/api/leagues/pending-redemptions?familyId=" + fam.String(), ""},
		{"POST", "/api/leagues/redemptions/" + uuid.NewString() + "/approve", ""},
		{"POST", "/api/leagues/redemptions/" + uuid.NewString() + "/reject", ""},
		{"POST", "/api/wallet/children/" + child.String() + "/allowance", `{"amountAzn":5}`},
		{"POST", "/api/social/posts/" + uuid.NewString() + "/approve", ""},
		// admin catalog endpoints
		{"POST", "/api/habits/categories", `{"key":"k","title":"t","icon":"i"}`},
		{"GET", "/api/habits/tasks/" + uuid.NewString(), ""},
	}
	for _, c := range cases {
		rec := do(h, c.method, c.path, tok, c.body)
		if rec.Code != http.StatusForbidden || rec.Body.Len() != 0 {
			t.Errorf("%s %s with a child token: got %d %q, want an empty 403", c.method, c.path, rec.Code, rec.Body.String())
		}
	}
}

func TestChildTokenOtherChildRefused(t *testing.T) {
	f := newAccessFixture(t)
	fam := uuid.New()
	me := f.addChild(fam, true)
	sibling := f.addChild(fam, true)
	h := f.svc.Routes()
	tok := f.childToken(me)
	s := sibling.String()

	paths := []struct{ method, path, body string }{
		{"GET", "/api/habits/children/" + s + "/completions?logDate=2026-12-21", ""},
		{"POST", "/api/habits/children/" + s + "/completions", `{"taskId":"` + uuid.NewString() + `","logDate":"2026-12-21"}`},
		{"DELETE", "/api/habits/children/" + s + "/completions/" + uuid.NewString() + "?logDate=2026-12-21", ""},
		{"POST", "/api/habits/children/" + s + "/progress", `{"taskId":"` + uuid.NewString() + `","logDate":"2026-12-21","step":1}`},
		{"GET", "/api/habits/children/" + s + "/progress?date=2026-12-21", ""},
		{"GET", "/api/habits/children/" + s + "/streak?today=2026-12-21", ""},
		{"GET", "/api/habits/children/" + s + "/xp", ""},
		{"GET", "/api/habits/categories?childId=" + s, ""},
		{"POST", "/api/focus/children/" + s + "/lock", `{"minutes":15}`},
		{"GET", "/api/focus/children/" + s + "/lock/active", ""},
		{"POST", "/api/focus/children/" + s + "/screen-time", `{"date":"2026-12-21","seconds":10}`},
		{"GET", "/api/focus/children/" + s + "/screen-time?date=2026-12-21", ""},
		{"GET", "/api/leagues/children/" + s + "/rewards", ""},
		{"POST", "/api/leagues/children/" + s + "/rewards/" + uuid.NewString() + "/redeem", ""},
		{"GET", "/api/wallet/children/" + s + "/balance", ""},
		{"GET", "/api/wallet/children/" + s + "/transactions", ""},
		{"POST", "/api/wallet/children/" + s + "/donations", `{"campaignId":"` + uuid.NewString() + `"}`},
		{"POST", "/api/games/children/" + s + "/plays", `{"gameId":"memory","score":50}`},
		{"GET", "/api/games/children/" + s + "/plays", ""},
		{"GET", "/api/games/children/" + s + "/levels", ""},
		{"POST", "/api/games/children/" + s + "/sessions", `{"gameId":"memory"}`},
		{"GET", "/api/games/children/" + s + "/sessions", ""},
		{"GET", "/api/content/children/" + s + "/watch-progress", ""},
		{"POST", "/api/content/children/" + s + "/watch-progress", `{"youtubeId":"x","percent":10}`},
		{"GET", "/api/social/posts?childId=" + s, ""},
		{"POST", "/api/social/children/" + s + "/posts", `{"caption":"hi"}`},
		{"POST", "/api/social/children/" + s + "/posts/" + uuid.NewString() + "/like", ""},
		{"DELETE", "/api/social/children/" + s + "/posts/" + uuid.NewString() + "/like", ""},
		{"POST", "/api/social/children/" + s + "/posts/" + uuid.NewString() + "/comments", `{"body":"hi"}`},
	}
	for _, c := range paths {
		rec := do(h, c.method, c.path, tok, c.body)
		if rec.Code != http.StatusForbidden || rec.Body.Len() != 0 {
			t.Errorf("%s %s for a sibling: got %d %q, want an empty 403", c.method, c.path, rec.Code, rec.Body.String())
		}
	}
}

func TestSocialParentGate(t *testing.T) {
	f := newAccessFixture(t)
	lonelyFam := uuid.New()
	lonely := f.addChild(lonelyFam, false) // a child account not linked yet
	h := f.svc.Routes()
	tok := f.childToken(lonely)
	l := lonely.String()
	post := uuid.NewString()

	gated := []struct{ method, path, body string }{
		{"GET", "/api/social/posts?childId=" + l, ""},
		{"GET", "/api/social/posts", ""}, // even before the 400 for a missing childId
		{"GET", "/api/social/leaderboard", ""},
		{"GET", "/api/social/posts/" + post + "/comments", ""},
		{"POST", "/api/social/children/" + l + "/posts", `{"caption":"hi"}`},
		{"POST", "/api/social/children/" + l + "/posts/" + post + "/like", ""},
		{"DELETE", "/api/social/children/" + l + "/posts/" + post + "/like", ""},
		{"POST", "/api/social/children/" + l + "/posts/" + post + "/comments", `{"body":"hi"}`},
		{"POST", "/api/social/posts/" + post + "/approve", ""},
		{"POST", "/api/social/children/" + uuid.NewString() + "/posts", `{"caption":"hi"}`}, // any child id
	}
	check := func(label string, rec *httptest.ResponseRecorder) {
		t.Helper()
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s: got %d, want 403", label, rec.Code)
			return
		}
		var body map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Errorf("%s: body %q is not JSON", label, rec.Body.String())
			return
		}
		if body["code"] != "parent_required" || body["error"] != "Sosial bölməyə daxil olmaq üçün valideynini əlavə et." {
			t.Errorf("%s: body = %v", label, body)
		}
	}
	for _, c := range gated {
		check(c.method+" "+c.path, do(h, c.method, c.path, tok, c.body))
	}

	// Acting for a parentless child with a parent's token of that family
	// (can't normally happen: the caller is that family's parent) is gated too.
	ptok := f.parentToken(lonelyFam)
	check("parent token acting for a parentless child",
		do(h, "POST", "/api/social/children/"+l+"/posts", ptok, `{"caption":"hi"}`))
	check("parent token reading the feed as a parentless child",
		do(h, "GET", "/api/social/posts?childId="+l, ptok, ""))

	// Non-social endpoints stay open to the unlinked child (refused here only
	// for another child, an empty 403, never parent_required).
	other := f.addChild(uuid.New(), true)
	rec := do(h, "GET", "/api/games/children/"+other.String()+"/levels", tok, "")
	if rec.Code != http.StatusForbidden || rec.Body.Len() != 0 {
		t.Errorf("non-social endpoint: got %d %q", rec.Code, rec.Body.String())
	}

	// Once linked (the family gains a parent), the gate opens at once: the
	// next check reaches the ownership rule (an empty 403 for another child).
	f.children[lonely].HasParent = true
	rec = do(h, "POST", "/api/social/children/"+other.String()+"/posts", tok, `{"caption":"hi"}`)
	if rec.Code != http.StatusForbidden || rec.Body.Len() != 0 {
		t.Errorf("linked child, other child id: got %d %q, want an empty 403", rec.Code, rec.Body.String())
	}
	rec = do(h, "POST", "/api/social/posts/"+post+"/approve", tok, "")
	if rec.Code != http.StatusForbidden || rec.Body.Len() != 0 {
		t.Errorf("linked child approving a post: got %d %q, want an empty 403", rec.Code, rec.Body.String())
	}
	// And a deleted child account behind a still-valid token is 404.
	delete(f.children, lonely)
	if got := do(h, "GET", "/api/social/leaderboard", tok, "").Code; got != http.StatusNotFound {
		t.Errorf("deleted child's token: got %d, want 404", got)
	}
}
