package exam

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// fakeClock is a settable now() for the hub.
type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type quizFixture struct {
	h       *hub
	clock   *fakeClock
	host    owner
	session *session
	saved   []QuizResult
	q1Right uuid.UUID
	q1Wrong uuid.UUID
	q2Right uuid.UUID
	// scheduled holds the timers the hub set (question time-up, auto-advance),
	// so a test can fire them by hand.
	scheduled []func()
}

// fire runs the most recently scheduled timer.
func (f *quizFixture) fire(t *testing.T) {
	t.Helper()
	if len(f.scheduled) == 0 {
		t.Fatal("nothing scheduled")
	}
	fn := f.scheduled[len(f.scheduled)-1]
	f.scheduled = f.scheduled[:len(f.scheduled)-1]
	fn()
}

func newQuizFixture(t *testing.T) *quizFixture {
	return newQuizFixtureWith(t, quizSettings{RevealEach: true, RevealEnd: true})
}

func newQuizFixtureWith(t *testing.T, settings quizSettings) *quizFixture {
	t.Helper()
	f := &quizFixture{clock: &fakeClock{t: time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)},
		host: owner{ownerTeacher, uuid.New()}, q1Right: uuid.New(), q1Wrong: uuid.New(), q2Right: uuid.New()}
	f.h = newHub(f.clock.now, func(_ uuid.UUID, _ time.Time, r []QuizResult) { f.saved = r })
	f.h.afterFunc = func(_ time.Duration, fn func()) *time.Timer { // no real timers: tests fire them
		f.scheduled = append(f.scheduled, fn)
		return time.NewTimer(time.Hour)
	}
	questions := []liveQuestion{
		{ID: uuid.New(), Type: typeSingle, Text: "1", Limit: 20 * time.Second,
			Options: []liveOption{{ID: f.q1Right, Correct: true}, {ID: f.q1Wrong}}},
		{ID: uuid.New(), Type: typeSingle, Text: "2", Limit: 20 * time.Second,
			Options: []liveOption{{ID: f.q2Right, Correct: true}, {ID: uuid.New()}}},
	}
	f.session = f.h.create(uuid.New(), uuid.New(), f.host, "Test", questions, settings)
	return f
}

func (f *quizFixture) mustAct(t *testing.T, action string) {
	t.Helper()
	if err := f.h.act(f.session.ID, f.host, action); err != nil {
		t.Fatalf("%s: %v", action, err)
	}
}

func TestQuizFullGame(t *testing.T) {
	f := newQuizFixture(t)
	ali, err := f.h.join(f.session.Pin, "Əli")
	if err != nil {
		t.Fatal(err)
	}
	ayan, err := f.h.join(f.session.Pin, "  Ayan  ")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.h.join(f.session.Pin, "əli"); !errors.Is(err, errNicknameTaken) {
		t.Fatalf("duplicate nickname (case-insensitive): %v", err)
	}
	if _, err := f.h.join(f.session.Pin, "A"); !errors.Is(err, errNickname) {
		t.Fatalf("1-letter nickname: %v", err)
	}
	if err := f.h.answer(ali, []uuid.UUID{f.q1Right}); !errors.Is(err, errNotQuestion) {
		t.Fatalf("answer in lobby: %v", err)
	}
	if err := f.h.act(f.session.ID, owner{ownerTeacher, uuid.New()}, actionStart); !errors.Is(err, errNotHost) {
		t.Fatalf("another teacher started it: %v", err)
	}

	// Question 1: Ali answers right after 10 s (750), Ayan wrong.
	f.mustAct(t, actionStart)
	pv, _ := f.h.playerState(context.Background(), ali, -1)
	if pv.Question == nil || len(pv.CorrectOptionIDs) != 0 || pv.Question.Options[0].Correct != nil {
		t.Fatalf("the correct answer leaked to a player before the reveal: %+v", pv)
	}
	f.clock.advance(10 * time.Second)
	if err := f.h.answer(ali, []uuid.UUID{f.q1Right}); err != nil {
		t.Fatal(err)
	}
	if err := f.h.answer(ali, []uuid.UUID{f.q1Right}); !errors.Is(err, errAlreadyAnswered) {
		t.Fatalf("second answer: %v", err)
	}
	if err := f.h.answer(ayan, []uuid.UUID{f.q1Wrong}); err != nil {
		t.Fatal(err)
	}
	if f.session.Phase != phaseReveal {
		t.Fatalf("everyone answered, expected an automatic reveal, got %s", f.session.Phase)
	}
	hv, _ := f.h.hostState(context.Background(), f.session.ID, f.host, -1)
	if hv.Distribution[0] != 1 || hv.Distribution[1] != 1 || hv.Leaderboard[0].Nickname != "Əli" || hv.Leaderboard[0].Score != 750 {
		t.Fatalf("reveal view: %+v", hv)
	}

	// Question 2: Ayan answers too late; Ali doesn't answer; host reveals.
	f.mustAct(t, actionNext)
	f.clock.advance(21 * time.Second)
	if err := f.h.answer(ayan, []uuid.UUID{f.q2Right}); !errors.Is(err, errTooLate) {
		t.Fatalf("late answer: %v", err)
	}
	f.mustAct(t, actionReveal)
	if err := f.h.act(f.session.ID, f.host, actionStart); !errors.Is(err, errBadAction) {
		t.Fatalf("start during reveal: %v", err)
	}
	f.mustAct(t, actionNext) // past the last question: the quiz ends

	if f.session.Phase != phaseEnded {
		t.Fatalf("expected ended, got %s", f.session.Phase)
	}
	if len(f.saved) != 2 || f.saved[0].Nickname != "Əli" || f.saved[0].Rank != 1 || f.saved[1].Score != 0 || f.saved[1].Rank != 2 {
		t.Fatalf("saved results: %+v", f.saved)
	}
	if _, err := f.h.join(f.session.Pin, "Gec"); !errors.Is(err, errSessionEnded) {
		t.Fatalf("join after the end: %v", err)
	}
}

func TestQuizTiesShareRank(t *testing.T) {
	f := newQuizFixture(t)
	a, _ := f.h.join(f.session.Pin, "Ana")
	b, _ := f.h.join(f.session.Pin, "Bəy")
	f.mustAct(t, actionStart)
	_ = f.h.answer(a, []uuid.UUID{f.q1Right})
	_ = f.h.answer(b, []uuid.UUID{f.q1Right})
	f.mustAct(t, actionEnd)
	if f.saved[0].Rank != 1 || f.saved[1].Rank != 1 || f.saved[0].Score != 1000 {
		t.Fatalf("tie: %+v", f.saved)
	}
}

func TestQuizLongPollWakesOnChange(t *testing.T) {
	f := newQuizFixture(t)
	token, _ := f.h.join(f.session.Pin, "Nərmin")
	first, _ := f.h.playerState(context.Background(), token, -1)

	done := make(chan playerView, 1)
	go func() {
		v, _ := f.h.playerState(context.Background(), token, first.Version)
		done <- v
	}()
	select {
	case <-done:
		t.Fatal("long-poll returned before anything changed")
	case <-time.After(50 * time.Millisecond):
	}
	f.mustAct(t, actionStart)
	select {
	case v := <-done:
		if v.Phase != phaseQuestion {
			t.Fatalf("woke with phase %s", v.Phase)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("long-poll did not wake on start")
	}
}

func TestQuizSweep(t *testing.T) {
	f := newQuizFixture(t)
	token, _ := f.h.join(f.session.Pin, "Sevil")
	f.mustAct(t, actionEnd)
	f.h.sweep()
	if _, err := f.h.playerState(context.Background(), token, -1); err != nil {
		t.Fatalf("ended session swept too early: %v", err)
	}
	f.clock.advance(endedKeep + time.Minute)
	f.h.sweep()
	if _, err := f.h.playerState(context.Background(), token, -1); !errors.Is(err, errPlayerUnknown) {
		t.Fatalf("ended session not swept: %v", err)
	}
}

func TestQuizHiddenResultsUntilReleased(t *testing.T) {
	f := newQuizFixtureWith(t, quizSettings{RevealEach: false, RevealEnd: false})
	saves := 0
	f.h.persist = func(_ uuid.UUID, _ time.Time, r []QuizResult) { saves++; f.saved = r }
	a, _ := f.h.join(f.session.Pin, "Lalə")
	f.mustAct(t, actionStart)
	_ = f.h.answer(a, []uuid.UUID{f.q1Right}) // the only player answered: reveal
	pv, _ := f.h.playerState(context.Background(), a, -1)
	if !pv.ResultsHidden || pv.Score != 0 || pv.LastPoints != 0 || len(pv.CorrectOptionIDs) != 0 || len(pv.Leaderboard) != 0 {
		t.Fatalf("player saw results after a question with RevealEach off: %+v", pv)
	}
	hv, _ := f.h.hostState(context.Background(), f.session.ID, f.host, -1)
	if !hv.ResultsHidden || len(hv.Leaderboard) != 0 || hv.Question.Options[0].Correct != nil {
		t.Fatalf("host screen showed results with RevealEach off: %+v", hv)
	}
	f.mustAct(t, actionEnd)
	hv, _ = f.h.hostState(context.Background(), f.session.ID, f.host, -1)
	pv, _ = f.h.playerState(context.Background(), a, -1)
	if !hv.CanRelease || len(hv.Leaderboard) != 0 || len(hv.Review) != 0 || !pv.ResultsHidden || len(pv.Review) != 0 {
		t.Fatalf("results visible at the end before release: host %+v player %+v", hv, pv)
	}
	if saves != 1 || f.saved[0].Score == 0 {
		t.Fatalf("results must still be saved for the host at the end: saves=%d %+v", saves, f.saved)
	}
	f.mustAct(t, actionRelease)
	hv, _ = f.h.hostState(context.Background(), f.session.ID, f.host, -1)
	pv, _ = f.h.playerState(context.Background(), a, -1)
	if hv.CanRelease || len(hv.Leaderboard) != 1 || len(hv.Review) != 2 || *hv.Review[0].Options[0].Correct != true {
		t.Fatalf("host after release: %+v", hv)
	}
	if pv.ResultsHidden || pv.Score == 0 || pv.Rank != 1 || len(pv.Review) != 2 || !pv.Review[0].YourCorrect || pv.Review[1].YourCorrect {
		t.Fatalf("player after release: %+v", pv)
	}
	if err := f.h.act(f.session.ID, f.host, actionRelease); !errors.Is(err, errBadAction) {
		t.Fatalf("second release: %v", err)
	}
	if saves != 1 {
		t.Fatalf("release must not save the results again: %d", saves)
	}
}

func TestQuizAutoAdvanceAndDoublePoints(t *testing.T) {
	f := newQuizFixtureWith(t, quizSettings{RevealEach: true, RevealEnd: true, AutoAdvance: true})
	f.session.Questions[0].DoublePoints = true
	a, _ := f.h.join(f.session.Pin, "Tural")
	b, _ := f.h.join(f.session.Pin, "Səbinə")
	f.mustAct(t, actionStart)
	if f.session.Phase != phaseIntro {
		t.Fatalf("a double-points question is announced first, got %s", f.session.Phase)
	}
	if err := f.h.answer(a, []uuid.UUID{f.q1Right}); !errors.Is(err, errNotQuestion) {
		t.Fatalf("answering during the announcement: %v", err)
	}
	f.clock.advance(introDuration)
	f.fire(t) // the announcement ends: the question and its timer start
	if f.session.Phase != phaseQuestion {
		t.Fatalf("after the announcement the question starts, got %s", f.session.Phase)
	}
	_ = f.h.answer(a, []uuid.UUID{f.q1Right}) // instantly: 1000 × 2
	f.clock.advance(21 * time.Second)
	f.fire(t) // question 1's time is up: reveal (b never answered)
	if f.session.Phase != phaseReveal {
		t.Fatalf("time-up should reveal, got %s", f.session.Phase)
	}
	pv, _ := f.h.playerState(context.Background(), a, -1)
	if pv.LastPoints != 2000 || !pv.AutoAdvance || pv.NextInMs != revealPause.Milliseconds() {
		t.Fatalf("double points / auto-advance info: %+v", pv)
	}
	f.fire(t) // the reveal pause ends: question 2 by itself
	if f.session.Phase != phaseQuestion || f.session.Index != 1 {
		t.Fatalf("auto-advance should start question 2, got %s #%d", f.session.Phase, f.session.Index)
	}
	_ = f.h.answer(a, []uuid.UUID{f.q2Right})
	_ = f.h.answer(b, []uuid.UUID{f.q2Right}) // everyone answered: reveal at once
	if f.session.Phase != phaseReveal {
		t.Fatalf("all answered should reveal, got %s", f.session.Phase)
	}
	f.fire(t) // pause ends after the last question: the quiz ends and saves
	if f.session.Phase != phaseEnded || len(f.saved) != 2 || f.saved[0].Nickname != "Tural" || f.saved[0].Score != 3000 {
		t.Fatalf("auto end: phase %s saved %+v", f.session.Phase, f.saved)
	}
}

func TestQuizAutoAdvanceYieldsToHost(t *testing.T) {
	f := newQuizFixtureWith(t, quizSettings{RevealEach: true, RevealEnd: true, AutoAdvance: true})
	a, _ := f.h.join(f.session.Pin, "Nərmin")
	f.mustAct(t, actionStart)
	_ = f.h.answer(a, []uuid.UUID{f.q1Right}) // reveal; auto-advance scheduled for question 1
	pending := f.scheduled[len(f.scheduled)-1]
	f.mustAct(t, actionNext) // the host skips ahead first
	if f.session.Index != 1 {
		t.Fatal("host next should move to question 2")
	}
	pending() // the stale auto-advance must not skip question 2
	if f.session.Phase != phaseQuestion || f.session.Index != 1 {
		t.Fatalf("stale auto-advance moved the game: %s #%d", f.session.Phase, f.session.Index)
	}
}

func TestLiveCounts(t *testing.T) {
	f := newQuizFixture(t)
	check := func(quizzes, players int) {
		t.Helper()
		if q, p := f.h.counts(); q != quizzes || p != players {
			t.Fatalf("counts = %d quizzes, %d players; want %d, %d", q, p, quizzes, players)
		}
	}
	check(1, 0) // the lobby counts
	for _, name := range []string{"Aysel", "Murad"} {
		if _, err := f.h.join(f.session.Pin, name); err != nil {
			t.Fatal(err)
		}
	}
	check(1, 2)
	if err := f.h.act(f.session.ID, f.host, actionEnd); err != nil {
		t.Fatal(err)
	}
	check(0, 0) // still kept for the podium, but over
}
