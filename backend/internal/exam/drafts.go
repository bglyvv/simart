package exam

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Answers are autosaved while a child works (PUT .../answers), as exam_answers
// rows without points. That makes a lost connection or a closed tab cheap:
// the work is on the server, so another tab or device resumes it, and when
// the time runs out the server hands in whatever was saved — the attempt is
// scored (and pays XP) even if the child's device never comes back online.

// mergeAnswers lays the submitted answers over the saved drafts: a submitted
// answer wins, a question missing from the submission keeps its draft.
func mergeAnswers(drafts, submitted []answerIn) []answerIn {
	byQuestion := map[uuid.UUID]answerIn{}
	order := []uuid.UUID{}
	for _, list := range [][]answerIn{drafts, submitted} {
		for _, a := range list {
			if _, seen := byQuestion[a.QuestionID]; !seen {
				order = append(order, a.QuestionID)
			}
			byQuestion[a.QuestionID] = a
		}
	}
	out := make([]answerIn, 0, len(order))
	for _, id := range order {
		out = append(out, byQuestion[id])
	}
	return out
}

func loadDrafts(ctx context.Context, q querier, attemptID uuid.UUID) ([]answerIn, error) {
	rows, err := q.Query(ctx, `SELECT question_id, option_ids, text_answer FROM exam_answers WHERE attempt_id = $1`, attemptID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (answerIn, error) {
		var a answerIn
		err := row.Scan(&a.QuestionID, &a.OptionIDs, &a.Text)
		return a, err
	})
}

const upsertAnswer = `INSERT INTO exam_answers (id, attempt_id, question_id, option_ids, text_answer, points_awarded, graded_at)
	VALUES ($1, $2, $3, $4, $5, $6, $7)
	ON CONFLICT (attempt_id, question_id) DO UPDATE SET option_ids = EXCLUDED.option_ids,
		text_answer = EXCLUDED.text_answer, points_awarded = EXCLUDED.points_awarded, graded_at = EXCLUDED.graded_at`

// writeSubmission scores the answers, stores them and hands the attempt in at
// `at`. With no open answer waiting it is finished (scored, XP paid) at once.
// Call inside a transaction holding the attempt row's lock.
func writeSubmission(ctx context.Context, tx pgx.Tx, a *attemptRow, questions []questionFull, answers []answerIn, at time.Time) error {
	graded := gradeSubmission(questions, answers)
	b := &pgx.Batch{}
	pending := false
	for _, g := range graded {
		var gradedAt *time.Time
		if g.Points != nil {
			gradedAt = &at
		} else {
			pending = true
		}
		b.Queue(upsertAnswer, uuid.New(), a.ID, g.QuestionID, g.OptionIDs, g.Text, g.Points, gradedAt)
	}
	if err := tx.SendBatch(ctx, b).Close(); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE exam_attempts SET submitted_at = $2, status = $3 WHERE id = $1`,
		a.ID, at, statusPendingReview); err != nil {
		return err
	}
	if pending {
		return nil
	}
	return finishAttempt(ctx, tx, a)
}

// lockInProgress locks the attempt row and reports whether it is still being
// taken.
func lockInProgress(ctx context.Context, tx pgx.Tx, attemptID uuid.UUID) (bool, error) {
	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM exam_attempts WHERE id = $1 FOR UPDATE`, attemptID).Scan(&status); err != nil {
		return false, err
	}
	return status == statusInProgress, nil
}

// expired reports whether answers are no longer accepted for the attempt.
func (a *attemptRow) expired(at time.Time) (time.Time, bool) {
	d := deadline(a.StartedAt, a.TimeLimitMinutes, a.DueAt)
	if d == nil {
		return time.Time{}, false
	}
	return *d, at.After(d.Add(submitGrace))
}

// finalizeAttempt hands in an attempt whose time ran out, from its saved
// answers, stamped with the deadline. It reports whether it did anything.
func (s *Service) finalizeAttempt(ctx context.Context, attemptID uuid.UUID) (bool, error) {
	done := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		open, err := lockInProgress(ctx, tx, attemptID)
		if err != nil || !open {
			return err
		}
		a, err := scanAttemptRow(tx.QueryRow(ctx, attemptRowSQL, attemptID))
		if err != nil || a == nil {
			return err
		}
		closedAt, isExpired := a.expired(now())
		if !isExpired {
			return nil
		}
		questions, err := loadQuestions(ctx, tx, a.ExamID)
		if err != nil {
			return err
		}
		drafts, err := loadDrafts(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		done = true
		return writeSubmission(ctx, tx, a, questions, drafts, closedAt)
	})
	return done, err
}

// expiredAttemptsSQL selects in-progress attempts past their deadline and
// grace period (the same rule as attemptRow.expired, in SQL).
const expiredAttemptsSQL = `SELECT t.id FROM exam_attempts t
	JOIN exam_assignments a ON a.id = t.assignment_id
	JOIN exams e ON e.id = a.exam_id
	WHERE t.status = 'in_progress'
	  AND ((e.time_limit_minutes IS NOT NULL
	        AND t.started_at + make_interval(mins => e.time_limit_minutes) + interval '30 seconds' < now())
	    OR (a.due_at IS NOT NULL AND a.due_at + interval '30 seconds' < now()))
	  AND `

// finalizeExpired hands in every expired attempt matching `scope` (a SQL
// condition over t/a/e with $1.. placeholders). Failures are logged, not
// returned: callers are reads that should still answer.
func (s *Service) finalizeExpired(ctx context.Context, scope string, args ...any) {
	rows, err := s.pool.Query(ctx, expiredAttemptsSQL+scope, args...)
	if err != nil {
		slog.ErrorContext(ctx, "finding expired exam attempts failed", "err", err)
		return
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		slog.ErrorContext(ctx, "finding expired exam attempts failed", "err", err)
		return
	}
	for _, id := range ids {
		if _, err := s.finalizeAttempt(ctx, id); err != nil {
			slog.ErrorContext(ctx, "handing in an expired exam attempt failed", "attempt", id, "err", err)
		}
	}
}

// expirySweeper hands in expired attempts regularly, so a child who never
// comes back still gets a result (and the author sees it to grade).
func (s *Service) expirySweeper(every time.Duration) {
	for range time.Tick(every) {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		s.finalizeExpired(ctx, "true")
		cancel()
	}
}

// saveAnswers autosaves the child's current answers (no scoring yet).
func (s *Service) saveAnswers(w http.ResponseWriter, r *http.Request) {
	a, ok := s.loadAttempt(w, r)
	if !ok {
		return
	}
	if _, ok := s.ownedChild(w, r, a.ChildID); !ok {
		return
	}
	var body struct {
		Answers []answerIn `json:"answers"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	for _, ans := range body.Answers {
		if runes(ans.Text) > maxOpenAnswerRunes {
			httpx.Error(w, http.StatusBadRequest, "Cavab ən çox 5000 simvol ola bilər.")
			return
		}
	}
	ctx := r.Context()
	if _, isExpired := a.expired(now()); isExpired {
		if _, err := s.finalizeAttempt(ctx, a.ID); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		httpx.Error(w, http.StatusConflict, "İmtahanın vaxtı bitib, saxlanılan cavablar təhvil verildi.")
		return
	}
	closed := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		open, err := lockInProgress(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		if !open {
			closed = true
			return nil
		}
		questions, err := loadQuestions(ctx, tx, a.ExamID)
		if err != nil {
			return err
		}
		sent := map[uuid.UUID]bool{}
		for _, ans := range body.Answers {
			sent[ans.QuestionID] = true
		}
		b := &pgx.Batch{}
		// gradeSubmission normalizes (valid option ids, trimmed text); its
		// points are ignored here — a draft has none.
		for _, g := range gradeSubmission(questions, body.Answers) {
			if sent[g.QuestionID] {
				b.Queue(upsertAnswer, uuid.New(), a.ID, g.QuestionID, g.OptionIDs, g.Text, nil, nil)
			}
		}
		return tx.SendBatch(ctx, b).Close()
	})
	switch {
	case err != nil:
		httpx.Internal(w, r, err)
	case closed:
		httpx.Error(w, http.StatusConflict, "Bu imtahan artıq təhvil verilib.")
	default:
		httpx.NoContent(w)
	}
}

// recordViolation counts one exit from the full-screen exam panel (another
// tab or app, or leaving full screen) and returns the total. The panel hands
// the exam in itself at the limit; authors see the count with the result.
func (s *Service) recordViolation(w http.ResponseWriter, r *http.Request) {
	a, ok := s.loadAttempt(w, r)
	if !ok {
		return
	}
	if _, ok := s.ownedChild(w, r, a.ChildID); !ok {
		return
	}
	count := a.FocusViolations
	err := s.pool.QueryRow(r.Context(),
		`UPDATE exam_attempts SET focus_violations = focus_violations + 1
		 WHERE id = $1 AND status = 'in_progress' RETURNING focus_violations`, a.ID).Scan(&count)
	if err != nil && err != pgx.ErrNoRows {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"violations": count, "limit": focusViolationLimit})
}
