package chat

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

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
	for _, tc := range []struct {
		name, method, path, token string
		want                      int
	}{
		{"no token", "GET", "/api/chat/teacher/conversations", "", http.StatusUnauthorized},
		{"family token on teacher routes", "GET", "/api/chat/teacher/conversations", family, http.StatusForbidden},
		{"family token can't make groups", "POST", "/api/chat/teacher/groups", family, http.StatusForbidden},
		{"teacher token on child routes", "GET", "/api/chat/children/" + uuid.NewString() + "/conversations", teacher, http.StatusForbidden},
		{"bad child id", "GET", "/api/chat/children/x/conversations", family, http.StatusNotFound},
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
