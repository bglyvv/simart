package lesson

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

func TestRoutesRegister(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	h := New(nil, tokens, Config{}).Routes()
	family, _ := tokens.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	teacher, _ := tokens.IssueTeacher(uuid.New(), "t@example.com")
	childID := uuid.New()
	child, _ := tokens.IssueChild(childID, "c@example.com")
	other := "/api/lessons/children/" + uuid.NewString()
	for _, tc := range []struct {
		name, method, path, token string
		want                      int
	}{
		{"no token", "GET", "/api/lessons/teacher/lessons", "", http.StatusUnauthorized},
		{"family token can't start lessons", "POST", "/api/lessons/teacher/lessons", family, http.StatusForbidden},
		{"family token can't save boards", "POST", "/api/lessons/teacher/lessons/" + uuid.NewString() + "/boards", family, http.StatusForbidden},
		{"teacher token on child routes", "GET", "/api/lessons/children/" + uuid.NewString() + "/lessons", teacher, http.StatusForbidden},
		{"child token for another child: lessons", "GET", other + "/lessons", child, http.StatusForbidden},
		{"child token for another child: ICE", "GET", other + "/ice", child, http.StatusForbidden},
		{"child token for another child: state", "GET", other + "/lessons/" + uuid.NewString() + "/state", child, http.StatusForbidden},
		{"child token for another child: signal", "POST", other + "/lessons/" + uuid.NewString() + "/signal", child, http.StatusForbidden},
		{"child token for another child: hand", "POST", other + "/lessons/" + uuid.NewString() + "/hand", child, http.StatusForbidden},
		{"child token for another child: board picture", "GET", other + "/lessons/" + uuid.NewString() + "/boards/" + uuid.NewString(), child, http.StatusForbidden},
		{"child token can't start lessons", "POST", "/api/lessons/teacher/lessons", child, http.StatusForbidden},
		{"child token can't use teacher ICE", "GET", "/api/lessons/teacher/ice", child, http.StatusForbidden},
		{"teacher gets the ICE servers", "GET", "/api/lessons/teacher/ice", teacher, http.StatusOK},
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

func TestStudentAccess(t *testing.T) {
	tokens, err := auth.NewTokens(strings.Repeat("k", 32), "i", "a")
	if err != nil {
		t.Fatal(err)
	}
	familyID, childID := uuid.New(), uuid.New()
	family, _ := tokens.IssueFamily(familyID, uuid.New(), "p@example.com")
	child, _ := tokens.IssueChild(childID, "c@example.com")
	teacher, _ := tokens.IssueTeacher(uuid.New(), "t@example.com")
	for _, tc := range []struct {
		name, token         string
		target              uuid.UUID
		allowed, mustOwnFam bool
	}{
		{"child acting as itself", child, childID, true, false},
		{"child acting for another child", child, uuid.New(), false, false},
		{"parent token (family checked against the row)", family, childID, true, true},
		{"teacher token", teacher, childID, false, false},
	} {
		var gotFam uuid.UUID
		var isFam, allowed bool
		h := tokens.Require(func(w http.ResponseWriter, r *http.Request) {
			gotFam, isFam, allowed = studentAccess(r, tc.target)
		})
		req := httptest.NewRequest("GET", "/", nil)
		req.Header.Set("Authorization", "Bearer "+tc.token)
		h.ServeHTTP(httptest.NewRecorder(), req)
		if allowed != tc.allowed || isFam != tc.mustOwnFam {
			t.Errorf("%s: allowed=%v isFamily=%v, want %v %v", tc.name, allowed, isFam, tc.allowed, tc.mustOwnFam)
		}
		if tc.mustOwnFam && gotFam != familyID {
			t.Errorf("%s: family %v, want %v", tc.name, gotFam, familyID)
		}
	}
}

func TestICEServersIncludeTURNWhenSet(t *testing.T) {
	s := New(nil, nil, Config{TURNURLs: []string{"turn:relay.example:3478"}, TURNUsername: "u", TURNCredential: "c"})
	if len(s.ice) != 2 || s.ice[1].URLs[0] != "turn:relay.example:3478" || s.ice[1].Credential != "c" {
		t.Fatalf("got %+v", s.ice)
	}
	if len(New(nil, nil, Config{}).ice) != 1 {
		t.Fatal("STUN only expected without TURN")
	}
}

func TestPresenceHandsAndPermissions(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	h := newHub(c.now, nil)
	r := h.open(uuid.New(), uuid.New())
	kid := uuid.New()

	v0 := h.snapshot(r, teacherMail, nil, 0).Version
	h.seenChild(r, kid, "Aylin", "🐰")
	snap := h.snapshot(r, teacherMail, nil, 0)
	if snap.Version == v0 || len(snap.Participants) != 1 || !snap.Participants[0].Present {
		t.Fatalf("join not seen: %+v", snap)
	}
	if p := snap.Participants[0]; p.Mic || p.Pen || p.Hand {
		t.Fatalf("students must start muted and view-only: %+v", p)
	}
	if !h.setHand(r, kid, true) || !h.snapshot(r, teacherMail, nil, 0).Participants[0].Hand {
		t.Fatal("hand not raised")
	}
	h.setPermissions(r, kid, true, false)
	me := h.snapshot(r, kid.String(), &kid, 0).Me
	if me == nil || !me.Mic || me.Hand {
		t.Fatalf("granting the mic should lower the hand: %+v", me)
	}
	if h.setPermissions(r, uuid.New(), true, true) || h.setHand(r, uuid.New(), true) {
		t.Fatal("a student who never joined can't be changed")
	}

	// stops polling: away (and the hand goes down) after the presence window
	h.setHand(r, kid, true)
	c.add(presenceWindow + time.Second)
	h.seenTeacher(r, "")
	h.sweep()
	if p := h.snapshot(r, teacherMail, nil, 0).Participants[0]; p.Present || p.Hand {
		t.Fatalf("should be away: %+v", p)
	}
}

func TestSignalsReachOnlyTheirMailboxAndAreAcked(t *testing.T) {
	h := newHub(time.Now, nil)
	r := h.open(uuid.New(), uuid.New())
	a, b := uuid.New(), uuid.New()
	ctx := context.Background()

	done := make(chan struct{})
	go func() {
		snap := h.snapshot(r, teacherMail, nil, 0)
		h.wait(ctx, r, b.String(), snap.Version, 0, 300*time.Millisecond) // b waits
		close(done)
	}()
	time.Sleep(20 * time.Millisecond)
	h.send(r, a.String(), teacherMail, json.RawMessage(`{"type":"answer"}`)) // for a, not b
	select {
	case <-done:
		t.Fatal("b woke for a's message")
	case <-time.After(100 * time.Millisecond):
	}
	h.send(r, b.String(), teacherMail, json.RawMessage(`{"type":"answer"}`))
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("b did not wake for its message")
	}

	got := h.snapshot(r, b.String(), &b, 0).Signals
	if len(got) != 1 || got[0].From != teacherMail {
		t.Fatalf("got %+v", got)
	}
	if again := h.snapshot(r, b.String(), &b, got[0].Seq).Signals; len(again) != 0 {
		t.Fatalf("acked messages came back: %+v", again)
	}
	for i := 0; i < mailboxCap+20; i++ {
		h.send(r, a.String(), teacherMail, json.RawMessage(`{}`))
	}
	if n := len(h.snapshot(r, a.String(), &a, 0).Signals); n != mailboxCap {
		t.Fatalf("mailbox holds %d, want %d", n, mailboxCap)
	}
}

func TestTeacherEpochAndAbandon(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	var abandoned []uuid.UUID
	h := newHub(c.now, func(id uuid.UUID, _ time.Time) { abandoned = append(abandoned, id) })
	id := uuid.New()
	r := h.open(id, uuid.New())
	h.seenTeacher(r, "page-1")
	v1 := h.snapshot(r, teacherMail, nil, 0)
	if !v1.TeacherOnline || v1.TeacherEpoch != "page-1" {
		t.Fatalf("got %+v", v1)
	}
	h.seenTeacher(r, "page-2") // reloaded page: students reconnect
	if v2 := h.snapshot(r, teacherMail, nil, 0); v2.Version == v1.Version || v2.TeacherEpoch != "page-2" {
		t.Fatalf("new epoch not announced: %+v", v2)
	}

	c.add(abandonAfter - time.Minute)
	h.sweep()
	if len(abandoned) != 0 || h.snapshot(r, teacherMail, nil, 0).TeacherOnline {
		t.Fatal("away but not yet abandoned")
	}
	c.add(2 * time.Minute)
	h.sweep()
	if len(abandoned) != 1 || abandoned[0] != id || !h.snapshot(r, teacherMail, nil, 0).Ended {
		t.Fatalf("not ended: %v", abandoned)
	}
	c.add(endedKeep + time.Second)
	h.sweep()
	h.mu.Lock()
	_, still := h.rooms[id]
	h.mu.Unlock()
	if still {
		t.Fatal("ended room not dropped")
	}
}

func TestBoardCopy(t *testing.T) {
	h := newHub(time.Now, nil)
	r := h.open(uuid.New(), uuid.New())
	if b, v := h.getBoard(r); b != nil || v != 0 {
		t.Fatal("empty board expected")
	}
	h.setBoard(r, json.RawMessage(`{"ops":[]}`))
	if b, v := h.getBoard(r); string(b) != `{"ops":[]}` || v != 1 {
		t.Fatalf("got %s %d", b, v)
	}
}

func TestCleanTitle(t *testing.T) {
	if got, p := cleanTitle("  Kəsrlər  "); got != "Kəsrlər" || p != "" {
		t.Fatalf("got %q %q", got, p)
	}
	for _, raw := range []string{" ", strings.Repeat("ə", 81)} {
		if _, p := cleanTitle(raw); p == "" {
			t.Errorf("%q accepted", raw)
		}
	}
}

func TestLiveCounts(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	h := newHub(c.now, nil)
	check := func(lessons, students int) {
		t.Helper()
		if l, s := h.counts(); l != lessons || s != students {
			t.Fatalf("counts = %d lessons, %d students; want %d, %d", l, s, lessons, students)
		}
	}
	check(0, 0)
	r := h.open(uuid.New(), uuid.New())
	h.seenChild(r, uuid.New(), "Aysel", "")
	stays := uuid.New()
	h.seenChild(r, stays, "Murad", "")
	check(1, 2)
	c.add(presenceWindow + time.Second)
	h.seenChild(r, stays, "Murad", "")
	h.sweep()
	check(1, 1) // the other one stopped polling
	h.end(r.id)
	check(0, 0)
}
