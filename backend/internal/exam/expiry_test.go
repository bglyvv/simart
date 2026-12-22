package exam

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

// The expiry scheduler on a fake clock: timers and sweeps are handed to the
// test, which fires them and answers them by hand.

type fakeExpiryTimer struct {
	d       time.Duration
	c       chan time.Time
	stopped atomic.Bool
}

type sweepCall struct {
	reply chan sweepReply
}

type sweepReply struct {
	next *time.Time
	err  error
}

type expiryHarness struct {
	clock  *fakeClock
	e      *expiryScheduler
	timers chan *fakeExpiryTimer
	sweeps chan sweepCall
	stop   chan struct{}
	done   chan struct{}
}

func newExpiryHarness(t *testing.T) *expiryHarness {
	t.Helper()
	h := &expiryHarness{
		clock:  &fakeClock{t: time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)},
		timers: make(chan *fakeExpiryTimer, 10),
		sweeps: make(chan sweepCall, 10),
		stop:   make(chan struct{}),
		done:   make(chan struct{}),
	}
	h.e = newExpiryScheduler(h.clock.now, func(context.Context) (*time.Time, error) {
		c := sweepCall{reply: make(chan sweepReply)}
		h.sweeps <- c
		r := <-c.reply
		return r.next, r.err
	})
	h.e.newTimer = func(d time.Duration) (<-chan time.Time, func() bool) {
		ft := &fakeExpiryTimer{d: d, c: make(chan time.Time, 1)}
		h.timers <- ft
		return ft.c, func() bool { return !ft.stopped.Swap(true) }
	}
	go func() {
		h.e.run(h.stop)
		close(h.done)
	}()
	t.Cleanup(func() {
		close(h.stop)
		select {
		case <-h.done:
		case <-time.After(2 * time.Second):
			t.Error("the scheduler goroutine did not stop")
		}
	})
	return h
}

func (h *expiryHarness) expectSweep(t *testing.T, next *time.Time, err error) {
	t.Helper()
	select {
	case c := <-h.sweeps:
		c.reply <- sweepReply{next, err}
	case <-time.After(2 * time.Second):
		t.Fatal("expected a sweep")
	}
}

func (h *expiryHarness) expectTimer(t *testing.T, want time.Duration) *fakeExpiryTimer {
	t.Helper()
	select {
	case ft := <-h.timers:
		if ft.d != want {
			t.Fatalf("timer for %v, want %v", ft.d, want)
		}
		return ft
	case <-time.After(2 * time.Second):
		t.Fatalf("expected a timer for %v", want)
		return nil
	}
}

// expectIdle checks that nothing is scheduled and nothing queries.
func (h *expiryHarness) expectIdle(t *testing.T) {
	t.Helper()
	select {
	case ft := <-h.timers:
		t.Fatalf("unexpected timer for %v", ft.d)
	case <-h.sweeps:
		t.Fatal("unexpected sweep (database query)")
	case <-time.After(60 * time.Millisecond):
	}
}

func (h *expiryHarness) fire(ft *fakeExpiryTimer) {
	h.clock.advance(ft.d)
	ft.c <- h.clock.now()
}

func ptr(t time.Time) *time.Time { return &t }

const wakeDelay = submitGrace + sweepSlack

func TestExpiryStartupLoadAndFiresAtDeadline(t *testing.T) {
	h := newExpiryHarness(t)
	start := h.clock.now()
	deadline := start.Add(10 * time.Minute)

	// Start-up: one sweep at once, which loads the earliest deadline.
	h.expectSweep(t, &deadline, nil)
	// The deploy-overlap recheck comes first (5 min < 10 min).
	ft := h.expectTimer(t, startupRecheck)
	h.expectIdle(t)
	h.fire(ft)
	h.expectSweep(t, &deadline, nil)

	// Then it sleeps until the deadline plus grace, sweeps once, and with
	// nothing left open it goes fully idle: no timer, no query.
	ft = h.expectTimer(t, deadline.Add(wakeDelay).Sub(h.clock.now()))
	h.expectIdle(t)
	h.fire(ft)
	h.expectSweep(t, nil, nil)
	h.expectIdle(t)
}

func TestExpiryNothingOpenStaysIdleUntilAnAttemptStarts(t *testing.T) {
	h := newExpiryHarness(t)
	h.expectSweep(t, nil, nil) // start-up: nothing open
	ft := h.expectTimer(t, startupRecheck)
	h.fire(ft)
	h.expectSweep(t, nil, nil)
	h.expectIdle(t)

	// Hours pass with no attempt: still nothing.
	h.clock.advance(6 * time.Hour)
	h.expectIdle(t)

	// A child starts a 20-minute exam: the sleeping scheduler wakes and sets
	// one timer for that deadline.
	d := h.clock.now().Add(20 * time.Minute)
	h.e.noteDeadline(d)
	ft = h.expectTimer(t, 20*time.Minute+wakeDelay)
	h.fire(ft)
	h.expectSweep(t, nil, nil)
	h.expectIdle(t)
}

func TestExpiryEarlierDeadlineReplacesTheTimer(t *testing.T) {
	h := newExpiryHarness(t)
	h.expectSweep(t, nil, nil)
	recheck := h.expectTimer(t, startupRecheck)
	h.fire(recheck)
	h.expectSweep(t, nil, nil)

	now := h.clock.now()
	h.e.noteDeadline(now.Add(time.Hour))
	long := h.expectTimer(t, time.Hour+wakeDelay)

	// A later deadline changes nothing.
	h.e.noteDeadline(now.Add(2 * time.Hour))
	h.expectIdle(t)

	// An earlier one stops the long timer and sets a shorter one.
	h.e.noteDeadline(now.Add(5 * time.Minute))
	short := h.expectTimer(t, 5*time.Minute+wakeDelay)
	if !long.stopped.Load() {
		t.Fatal("the long timer was not stopped")
	}
	h.fire(short)
	// The sweep reports the 1-hour attempt is still open.
	h.expectSweep(t, ptr(now.Add(time.Hour)), nil)
	h.expectTimer(t, now.Add(time.Hour+wakeDelay).Sub(h.clock.now()))
}

func TestExpiryRetriesAfterAnErrorAndNeverSpins(t *testing.T) {
	h := newExpiryHarness(t)
	start := h.clock.now()
	h.expectSweep(t, nil, errors.New("database down"))
	// The retry (1 min) comes before the start-up recheck.
	ft := h.expectTimer(t, sweepRetry)
	h.fire(ft)
	// An attempt that keeps failing to hand in reports a deadline already in
	// the past: the next sweep waits at least minSweepGap, not zero.
	h.expectSweep(t, ptr(start.Add(-time.Hour)), nil)
	ft = h.expectTimer(t, minSweepGap)
	h.fire(ft)
	h.expectSweep(t, nil, nil)
	// The start-up recheck is still pending.
	h.expectTimer(t, start.Add(startupRecheck).Sub(h.clock.now()))
}

func TestNoteDeadlineOnNilSchedulerIsSafe(t *testing.T) {
	var e *expiryScheduler
	e.noteDeadline(time.Now())
}
