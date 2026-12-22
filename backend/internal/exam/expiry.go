package exam

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

// The expiry scheduler hands in attempts whose time ran out, so a child who
// never comes back still gets a result (and the author sees it to grade).
//
// It used to be a 2-minute ticker that queried the database forever, which
// kept Neon (scale to zero after ~5 idle minutes) awake around the clock. Now
// it keeps the earliest known deadline among open attempts in memory and
// sleeps until then: with no timed attempt open it runs no query at all.
//
//   - At start-up it sweeps once (hands in what expired while the process was
//     down, and loads the earliest deadline), and once more after
//     startupRecheck, to catch attempts started on the old instance while a
//     deploy overlapped the two.
//   - startAttempt reports each attempt's deadline (noteDeadline). An earlier
//     deadline than the one it waits for wakes it.
//   - At deadline + submitGrace + sweepSlack it sweeps: finalizeExpired over
//     every attempt, then one query for the next deadline, and sleeps again.
//
// A deadline only moves earlier through a new attempt (due_at can't be
// changed, and an exam's time limit is locked once anyone has started it).
// Handing in early needs no update: a stale earlier wake-up only costs one
// query that finds nothing. Like the quiz hub, this needs a single process.

const (
	// sweepSlack is added after the grace period so the database's now() is
	// surely past it (expiredAttemptsSQL compares with the database clock).
	sweepSlack = 5 * time.Second
	// minSweepGap keeps an attempt that fails to hand in (or a clock skew)
	// from turning into a busy loop of queries.
	minSweepGap = time.Minute
	// sweepRetry is the wait after a failed sweep.
	sweepRetry = time.Minute
	// startupRecheck is the second sweep after start-up (deploy overlap).
	startupRecheck = 5 * time.Minute
)

type expiryScheduler struct {
	mu     sync.Mutex
	wakeAt *time.Time // when to sweep next; nil means nothing timed is open
	wake   chan struct{}

	now func() time.Time
	// newTimer returns a channel that fires after d, and its stop function.
	newTimer func(d time.Duration) (<-chan time.Time, func() bool)
	// sweep hands in expired attempts and returns the earliest deadline still
	// open (nil when none).
	sweep func(ctx context.Context) (*time.Time, error)
}

func newExpiryScheduler(now func() time.Time, sweep func(context.Context) (*time.Time, error)) *expiryScheduler {
	return &expiryScheduler{
		wake: make(chan struct{}, 1),
		now:  now,
		newTimer: func(d time.Duration) (<-chan time.Time, func() bool) {
			t := time.NewTimer(d)
			return t.C, t.Stop
		},
		sweep: sweep,
	}
}

// noteDeadline records an open attempt's deadline. Safe for concurrent use
// and on a nil scheduler (services built in tests).
func (e *expiryScheduler) noteDeadline(d time.Time) {
	if e == nil {
		return
	}
	e.wakeAtLatest(d.Add(submitGrace + sweepSlack))
}

// wakeAtLatest makes sure a sweep happens no later than t.
func (e *expiryScheduler) wakeAtLatest(t time.Time) {
	e.mu.Lock()
	earlier := e.wakeAt == nil || t.Before(*e.wakeAt)
	if earlier {
		e.wakeAt = &t
	}
	e.mu.Unlock()
	if earlier {
		select {
		case e.wake <- struct{}{}:
		default: // a wake-up is already pending
		}
	}
}

// run sweeps at start-up and then whenever the earliest deadline is due,
// until stop is closed (nil: forever).
func (e *expiryScheduler) run(stop <-chan struct{}) {
	start := e.now()
	e.wakeAtLatest(start) // the start-up sweep
	var lastSweep time.Time
	for {
		select { // this read of wakeAt covers any wake-up already sent
		case <-e.wake:
		default:
		}
		e.mu.Lock()
		next := e.wakeAt
		e.mu.Unlock()
		if next == nil {
			select { // nothing timed is open: no timer, no query
			case <-e.wake:
				continue
			case <-stop:
				return
			}
		}
		at := *next
		if !lastSweep.IsZero() && at.Before(lastSweep.Add(minSweepGap)) {
			at = lastSweep.Add(minSweepGap)
		}
		if wait := at.Sub(e.now()); wait > 0 {
			fired, stopTimer := e.newTimer(wait)
			select {
			case <-fired:
			case <-e.wake: // an earlier deadline arrived
				stopTimer()
				continue
			case <-stop:
				stopTimer()
				return
			}
		}

		// Clear before querying: a deadline noted from here on is kept, and
		// one dropped earlier (later than wakeAt) was committed before it was
		// noted, so the query below sees it.
		e.mu.Lock()
		e.wakeAt = nil
		e.mu.Unlock()
		lastSweep = e.now()
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		d, err := e.sweep(ctx)
		cancel()
		switch {
		case err != nil:
			slog.Error("exam expiry sweep failed", "err", err)
			e.wakeAtLatest(e.now().Add(sweepRetry))
		case d != nil:
			e.noteDeadline(*d)
		}
		if recheck := start.Add(startupRecheck); lastSweep.Before(recheck) {
			e.wakeAtLatest(recheck) // kept until the recheck itself has run
		}
	}
}

// nextDeadlineSQL is the earliest deadline among open attempts (the same rule
// as deadline(): the time limit or the due time, whichever comes first).
// LEAST and min skip NULLs, so untimed attempts don't count.
const nextDeadlineSQL = `SELECT min(LEAST(
		CASE WHEN e.time_limit_minutes IS NOT NULL
		     THEN t.started_at + make_interval(mins => e.time_limit_minutes) END,
		a.due_at))
	FROM exam_attempts t
	JOIN exam_assignments a ON a.id = t.assignment_id
	JOIN exams e ON e.id = a.exam_id
	WHERE t.status = 'in_progress'`

// sweepExpired is the scheduler's sweep: hand in every expired attempt, then
// read the next deadline.
func (s *Service) sweepExpired(ctx context.Context) (*time.Time, error) {
	s.finalizeExpired(ctx, "true")
	var next *time.Time
	if err := s.pool.QueryRow(ctx, nextDeadlineSQL).Scan(&next); err != nil {
		return nil, err
	}
	return next, nil
}
