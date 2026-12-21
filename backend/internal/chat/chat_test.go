package chat

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
)

// TestRoutesRegister catches overlapping patterns (http.ServeMux panics) and
// checks the role split: a family token can't use teacher routes and vice versa.
func TestRoutesRegister(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	h := New(nil, tokens).Routes()

	family, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	teacher, _ := tokens.IssueTeacher(uuid.New(), "t@example.com")
	child, _ := tokens.IssueChild(uuid.New(), "c@example.com")
	admin, _ := tokens.IssueAdmin(uuid.New(), "a@example.com")
	other := "/api/chat/children/" + uuid.NewString()
	for _, tc := range []struct {
		name, method, path, token string
		want                      int
	}{
		{"no token", "GET", "/api/chat/teacher/conversations", "", http.StatusUnauthorized},
		{"family token on teacher routes", "GET", "/api/chat/teacher/conversations", family, http.StatusForbidden},
		{"family token can't make groups", "POST", "/api/chat/teacher/groups", family, http.StatusForbidden},
		{"teacher token on child routes", "GET", "/api/chat/children/" + uuid.NewString() + "/conversations", teacher, http.StatusForbidden},
		{"bad child id", "GET", "/api/chat/children/x/conversations", family, http.StatusNotFound},
		{"admin token on child routes", "GET", other + "/conversations", admin, http.StatusForbidden},
		{"child token on teacher routes", "GET", "/api/chat/teacher/conversations", child, http.StatusForbidden},
		{"child token can't make groups", "POST", "/api/chat/teacher/groups", child, http.StatusForbidden},
		{"child token can't delete messages", "DELETE", "/api/chat/teacher/messages/" + uuid.NewString(), child, http.StatusForbidden},
		{"child token, another child's inbox", "GET", other + "/conversations", child, http.StatusForbidden},
		{"child token, another child's sync", "GET", other + "/sync", child, http.StatusForbidden},
		{"child token, another child's send", "POST", other + "/conversations/" + uuid.NewString() + "/messages", child, http.StatusForbidden},
		{"child token, another child's read", "POST", other + "/conversations/" + uuid.NewString() + "/read", child, http.StatusForbidden},
		{"child token, another child's direct", "POST", other + "/direct", child, http.StatusForbidden},
		{"child token, another child's teachers", "GET", other + "/teachers", child, http.StatusForbidden},
		{"child token, bad child id", "GET", "/api/chat/children/x/conversations", child, http.StatusNotFound},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		if tc.token != "" {
			req.Header.Set("Authorization", "Bearer "+tc.token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, rec.Code, tc.want)
		}
	}
}

func TestNotifierWakesOnlyTheRightKeys(t *testing.T) {
	n := newNotifier(1000)
	ctx := context.Background()

	// a first poll (unknown version) answers at once
	if v := n.wait(ctx, "c:a", -1, time.Second); v != 1000 {
		t.Fatalf("first poll: got %d", v)
	}

	woke := make(chan int64, 1)
	go func() { woke <- n.wait(ctx, "c:a", 1000, 5*time.Second) }()
	time.Sleep(20 * time.Millisecond)
	n.bump("t:x") // someone else's change
	select {
	case v := <-woke:
		t.Fatalf("woke for another key with %d", v)
	case <-time.After(50 * time.Millisecond):
	}
	n.bump("c:a", "t:x")
	select {
	case v := <-woke:
		if v <= 1000 {
			t.Fatalf("new version %d not after 1000", v)
		}
	case <-time.After(time.Second):
		t.Fatal("did not wake")
	}

	// times out with the same version when nothing happens
	start := time.Now()
	v := n.current("c:b")
	if got := n.wait(ctx, "c:b", v, 60*time.Millisecond); got != v || time.Since(start) < 50*time.Millisecond {
		t.Fatalf("timeout: got %d after %v", got, time.Since(start))
	}

	// a version from before a restart differs, so it answers at once
	if got := newNotifier(2000).wait(ctx, "c:a", 1001, time.Second); got != 2000 {
		t.Fatalf("after restart: got %d", got)
	}
}

func TestCleanBody(t *testing.T) {
	if b, p := cleanBody("  Salam!  "); b != "Salam!" || p != "" {
		t.Fatalf("got %q %q", b, p)
	}
	for _, raw := range []string{"", "   \n ", strings.Repeat("ə", 2001)} {
		if _, p := cleanBody(raw); p == "" {
			t.Errorf("%d runes accepted", len([]rune(raw)))
		}
	}
	if _, p := cleanBody(strings.Repeat("ə", 2000)); p != "" {
		t.Errorf("2000 runes refused: %s", p)
	}
}

func TestGroupValidation(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	g := groupIn{Title: "  4-A sinfi ", ChildIDs: []uuid.UUID{a, b, a, uuid.Nil}}
	if p := g.clean(); p != "" || g.Title != "4-A sinfi" || len(g.ChildIDs) != 2 {
		t.Fatalf("got %q %q %v", p, g.Title, g.ChildIDs)
	}
	many := make([]uuid.UUID, maxGroupSize+1)
	for i := range many {
		many[i] = uuid.New()
	}
	for name, g := range map[string]groupIn{
		"no title":    {Title: " ", ChildIDs: []uuid.UUID{a}},
		"long title":  {Title: strings.Repeat("a", 61), ChildIDs: []uuid.UUID{a}},
		"no students": {Title: "Qrup", ChildIDs: []uuid.UUID{uuid.Nil}},
		"too many":    {Title: "Qrup", ChildIDs: many},
	} {
		if g.clean() == "" {
			t.Errorf("%s accepted", name)
		}
	}
}

// TestAsChild covers who may act as a student: the child's own token (its
// family isn't checked, so an unlinked child passes), or the token of the
// family that owns the child.
func TestAsChild(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	s := New(nil, tokens)
	childID, familyID, gone := uuid.New(), uuid.New(), uuid.New()
	s.childFamily = func(_ context.Context, id uuid.UUID) (uuid.UUID, error) {
		if id == childID {
			return familyID, nil
		}
		return uuid.Nil, pgx.ErrNoRows
	}
	var got viewer
	h := tokens.Require(s.asChild(func(w http.ResponseWriter, _ *http.Request, v viewer) {
		got = v
		w.WriteHeader(http.StatusOK)
	}))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /c/{childId}", h)

	own, _ := tokens.IssueChild(childID, "c@example.com")
	goneTok, _ := tokens.IssueChild(gone, "g@example.com")
	parent, _ := tokens.IssueFamily(familyID, uuid.New(), "p@example.com")
	stranger, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "x@example.com")
	for _, tc := range []struct {
		name, child, token string
		want               int
	}{
		{"own child token", childID.String(), own, http.StatusOK},
		{"child token, another child", uuid.NewString(), own, http.StatusForbidden},
		{"child token, deleted child", gone.String(), goneTok, http.StatusNotFound},
		{"parent of the child", childID.String(), parent, http.StatusOK},
		{"another family's parent", childID.String(), stranger, http.StatusForbidden},
		{"parent, unknown child", uuid.NewString(), parent, http.StatusNotFound},
	} {
		got = viewer{}
		req := httptest.NewRequest("GET", "/c/"+tc.child, nil)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, rec.Code, tc.want)
		}
		if tc.want == http.StatusOK && (got.childID != childID || got.isTeacher()) {
			t.Errorf("%s: viewer %+v", tc.name, got)
		}
	}
}
