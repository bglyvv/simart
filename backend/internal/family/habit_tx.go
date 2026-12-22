package family

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/dates"
	"simart/internal/platform/httpx"
)

// Habit writes are latency-bound: Neon is far from a local backend (about
// 220 ms a round trip), so every statement used to cost a round trip. They
// now run as two pgx batches on one connection:
//
//  1. begin + the child's advisory lock + every read the request needs
//     (ownership, task, progress, completion, its XP, recent completion dates,
//     questions), and
//  2. the writes + commit.
//
// Statements in a batch run one after another, each with its own snapshot
// (READ COMMITTED), so the reads still happen after the lock is held, and
// everything stays one transaction.

const lockChildSQL = `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`

// queuedStatement is a write sent with the commit.
type queuedStatement struct {
	sql  string
	args []any
}

// lockedTx is a transaction opened by beginLocked; it must end with commit or
// rollback, which release the connection.
type lockedTx struct{ conn *pgxpool.Conn }

// beginLocked opens a transaction, takes the child's advisory lock and runs
// the queued reads in one round trip. scan reads their results in order.
func (s *Service) beginLocked(ctx context.Context, childID uuid.UUID,
	queue func(*pgx.Batch), scan func(pgx.BatchResults) error) (*lockedTx, error) {
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	t := &lockedTx{conn: conn}
	b := &pgx.Batch{}
	b.Queue("begin")
	b.Queue(lockChildSQL, childID.String())
	queue(b)
	br := conn.SendBatch(ctx, b)
	_, err = br.Exec()
	if err == nil {
		_, err = br.Exec()
	}
	if err == nil {
		err = scan(br)
	}
	if cerr := br.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		t.rollback(ctx)
		return nil, err
	}
	return t, nil
}

// commit sends the writes and commit in one round trip; on failure it rolls
// back.
func (t *lockedTx) commit(ctx context.Context, writes []queuedStatement) error {
	b := &pgx.Batch{}
	for _, q := range writes {
		b.Queue(q.sql, q.args...)
	}
	b.Queue("commit")
	if err := t.conn.SendBatch(ctx, b).Close(); err != nil {
		t.rollback(ctx)
		return err
	}
	t.conn.Release()
	return nil
}

// rollback ends the transaction (also for a cancelled request). If it can't,
// the pool drops the connection on release, since it isn't idle.
func (t *lockedTx) rollback(ctx context.Context) {
	_, _ = t.conn.Exec(context.WithoutCancel(ctx), "rollback")
	t.conn.Release()
}

// ---------------------------------------------------------------- ownership without a round trip of its own

// childPath does the checks of ownedChild that need no database: the caller is
// a parent or a child account (else 403), {childId} is a GUID (else 404), and
// a child token names itself (else 403).
func childPath(w http.ResponseWriter, r *http.Request) (childID uuid.UUID, who caller, ok bool) {
	who, ok = callerOf(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return uuid.Nil, caller{}, false
	}
	childID, ok = httpx.PathUUID(w, r, "childId")
	if !ok {
		return uuid.Nil, caller{}, false
	}
	if !who.mayAct(childID) {
		httpx.Status(w, http.StatusForbidden)
		return uuid.Nil, caller{}, false
	}
	return childID, who, true
}

// ownerOK answers like ownedChildID from a family id read along with the
// request's data (nil = no such active child).
func ownerOK(w http.ResponseWriter, childID uuid.UUID, family *uuid.UUID, who caller) bool {
	if family == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", childID))
		return false
	}
	if !who.owns(childID, *family) {
		httpx.Status(w, http.StatusForbidden)
		return false
	}
	return true
}

// ownedQueryDate reads a required date parameter. A missing or bad one still
// answers after the ownership check (404/403 first), as before.
func (s *Service) ownedQueryDate(w http.ResponseWriter, r *http.Request, childID uuid.UUID, name string) (dates.Date, bool) {
	if raw := r.URL.Query().Get(name); raw != "" {
		if d, err := dates.Parse(raw); err == nil {
			return d, true
		}
	}
	if _, ok := s.ownedChildID(w, r, childID); ok {
		queryDate(w, r, name) // writes the 400
	}
	return dates.Date{}, false
}

// decodeQuiet is httpx.Decode without writing the 400, so the ownership check
// can answer first.
func decodeQuiet(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, httpx.MaxJSONBody)
	err := json.NewDecoder(r.Body).Decode(dst)
	return err == nil || errors.Is(err, io.EOF)
}

// ---------------------------------------------------------------- the completion state

// completionTask is what a completion needs to know about a task.
type completionTask struct {
	ID          uuid.UUID
	Title       string
	XPValue     int
	TargetCount int
}

// habitState is everything a habit write reads, in one statement (plus the
// questions), under the child's lock.
type habitState struct {
	childFamily  *uuid.UUID
	task         *completionTask
	count        int        // stored partial count (0 without a row)
	completionID *uuid.UUID // that day's completion
	paid         *int       // the XP it paid
	priorDates   []time.Time
	questions    []adminQuestionDTO
}

// streakWindowDays: how far back completion dates are read for the streak;
// the bonus caps at maxStreakBonusXP, the window leaves room to spare.
const streakWindowDays = maxStreakBonusXP + 7

const habitStateSQL = `
SELECT c.family_id, t.id, t.title, t.xp_value, t.target_count,
       COALESCE((SELECT p.count FROM habit_progress p
                 WHERE p.child_id = $1 AND p.task_id = $2 AND p.log_date = $3), 0),
       hc.id,
       (SELECT x.amount FROM xp_transactions x WHERE x.source_type = $5 AND x.source_id = hc.id LIMIT 1),
       ARRAY(SELECT d.log_date FROM habit_completions d
             WHERE d.child_id = $1 AND d.task_id = $2 AND d.log_date < $3 AND d.log_date >= $4)
FROM (SELECT 1) AS one
LEFT JOIN children c ON c.id = $1 AND NOT c.is_deleted
LEFT JOIN habit_tasks t ON t.id = $2 AND NOT t.is_deleted
LEFT JOIN LATERAL (SELECT h.id FROM habit_completions h
                   WHERE h.child_id = $1 AND h.task_id = $2 AND h.log_date = $3 LIMIT 1) hc ON true`

// queue adds the state read and the task's questions to the first batch.
func (st *habitState) queue(childID, taskID uuid.UUID, logDate dates.Date) func(*pgx.Batch) {
	return func(b *pgx.Batch) {
		b.Queue(habitStateSQL, childID, taskID, logDate.Time, logDate.AddDays(-streakWindowDays).Time, sourceHabit)
		b.Queue(questionsSQL, []uuid.UUID{taskID})
	}
}

func (st *habitState) scan(br pgx.BatchResults) error {
	var taskID *uuid.UUID
	var title *string
	var xp, target *int
	if err := br.QueryRow().Scan(&st.childFamily, &taskID, &title, &xp, &target,
		&st.count, &st.completionID, &st.paid, &st.priorDates); err != nil {
		return err
	}
	if taskID != nil {
		st.task = &completionTask{ID: *taskID, Title: *title, XPValue: *xp, TargetCount: *target}
	}
	rows, err := br.Query()
	if err != nil {
		return err
	}
	qs, err := scanQuestions(rows)
	if err != nil {
		return err
	}
	if st.task != nil {
		st.questions = qs[st.task.ID]
	}
	return nil
}

// streakFromDates is the number of consecutive days ending on day on which
// the task was done, counting day itself (being completed, or just completed)
// and the earlier completion dates in prior.
func streakFromDates(day dates.Date, prior []time.Time) int {
	done := map[string]bool{}
	for _, d := range prior {
		done[dates.Of(d).String()] = true
	}
	n := 1
	for cursor := day.AddDays(-1); done[cursor.String()]; cursor = cursor.AddDays(-1) {
		n++
	}
	return n
}

// planCompletion decides a completion (task XP + streak bonus) from the state.
// Idempotent: a completion that already exists that day is reported with what
// it paid, without checking answers. A task with questions passes only with
// every answer exactly right; otherwise it returns *wrongAnswersError. The
// writes are returned to be sent with the commit.
func (st *habitState) planCompletion(childID uuid.UUID, logDate dates.Date, answers []answerInput) (habitCompletionResultDTO, []queuedStatement, error) {
	task := st.task
	days := streakFromDates(logDate, st.priorDates)
	bonus := streakBonus(days)
	if st.completionID != nil {
		total := task.XPValue
		if st.paid != nil {
			total = *st.paid
		}
		return habitCompletionResultDTO{ID: *st.completionID, ChildID: childID, TaskID: task.ID, LogDate: logDate,
			XPAwarded: total, BaseXP: total - bonus, BonusXP: bonus, StreakDays: days}, nil, nil
	}
	if len(st.questions) > 0 {
		if wrong := wrongQuestionIDs(st.questions, answers); len(wrong) > 0 {
			return habitCompletionResultDTO{}, nil, &wrongAnswersError{ids: wrong}
		}
	}
	id := uuid.New()
	at := now()
	writes := []queuedStatement{
		{`INSERT INTO habit_completions (id, child_id, task_id, log_date, completed_at) VALUES ($1,$2,$3,$4,$5)`,
			[]any{id, childID, task.ID, logDate.Time, at}},
		{`INSERT INTO xp_transactions (id, child_id, amount, reason, source_type, source_id, created_at)
		  VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			[]any{uuid.New(), childID, task.XPValue + bonus, "Vərdiş: " + task.Title, sourceHabit, id, at}},
	}
	return habitCompletionResultDTO{ID: id, ChildID: childID, TaskID: task.ID, LogDate: logDate,
		XPAwarded: task.XPValue + bonus, BaseXP: task.XPValue, BonusXP: bonus, StreakDays: days}, writes, nil
}

// removeCompletion deletes that day's completion and the XP it paid.
func (st *habitState) removeCompletion() []queuedStatement {
	if st.completionID == nil {
		return nil
	}
	return []queuedStatement{
		{`DELETE FROM xp_transactions WHERE source_type = $1 AND source_id = $2`, []any{sourceHabit, *st.completionID}},
		{`DELETE FROM habit_completions WHERE id = $1`, []any{*st.completionID}},
	}
}

// progressWrite keeps a positive count, or drops the row at 0.
func progressWrite(childID, taskID uuid.UUID, logDate dates.Date, count int) queuedStatement {
	if count <= 0 {
		return queuedStatement{`DELETE FROM habit_progress WHERE child_id = $1 AND task_id = $2 AND log_date = $3`,
			[]any{childID, taskID, logDate.Time}}
	}
	return queuedStatement{
		`INSERT INTO habit_progress (child_id, task_id, log_date, count, updated_at) VALUES ($1,$2,$3,$4,$5)
		 ON CONFLICT (child_id, task_id, log_date) DO UPDATE SET count = EXCLUDED.count, updated_at = EXCLUDED.updated_at`,
		[]any{childID, taskID, logDate.Time, count, now()}}
}

// taskNotFound: an unknown or soft-deleted task.
func taskNotFound(w http.ResponseWriter) {
	httpx.Error(w, http.StatusNotFound, "Vərdiş tapılmadı.")
}

// wrongAnswersError aborts a completion: nothing is written.
type wrongAnswersError struct{ ids []uuid.UUID }

func (e *wrongAnswersError) Error() string { return "wrong habit answers" }

func writeWrongAnswers(w http.ResponseWriter, err error) {
	var wrong *wrongAnswersError
	if errors.As(err, &wrong) {
		httpx.JSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error": "Bəzi cavablar yanlışdır.", "wrongQuestionIds": wrong.ids})
	}
}

// ---------------------------------------------------------------- uncomplete

// uncompleteSQL removes that day's completion, the XP it paid and the day's
// progress, only when the child is the caller's ($4 = a parent's family, or
// $6 = a child token's own id; the other one is the nil GUID) and the task is
// not deleted (a deleted task keeps the XP it paid). It returns the child's
// family (NULL when there is no such active child) and whether the task exists.
const uncompleteSQL = `
WITH own AS (SELECT family_id FROM children WHERE id = $1 AND NOT is_deleted),
     tk AS (SELECT 1 FROM habit_tasks WHERE id = $2 AND NOT is_deleted),
     ok AS (SELECT 1 FROM own WHERE (family_id = $4 OR $1 = $6) AND EXISTS (SELECT 1 FROM tk)),
     hc AS (SELECT id FROM habit_completions
            WHERE child_id = $1 AND task_id = $2 AND log_date = $3 AND EXISTS (SELECT 1 FROM ok) LIMIT 1),
     dx AS (DELETE FROM xp_transactions WHERE source_type = $5 AND source_id IN (SELECT id FROM hc)),
     dc AS (DELETE FROM habit_completions WHERE id IN (SELECT id FROM hc)),
     dp AS (DELETE FROM habit_progress
            WHERE child_id = $1 AND task_id = $2 AND log_date = $3 AND EXISTS (SELECT 1 FROM ok))
SELECT (SELECT family_id FROM own), EXISTS (SELECT 1 FROM tk)`

// uncompleteLocked runs begin + lock + uncompleteSQL + commit in one round
// trip and returns the child's family and whether the task exists (not
// deleted); nothing is removed when it doesn't.
func (s *Service) uncompleteLocked(ctx context.Context, childID uuid.UUID, who caller, taskID uuid.UUID, logDate dates.Date) (*uuid.UUID, bool, error) {
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return nil, false, err
	}
	b := &pgx.Batch{}
	b.Queue("begin")
	b.Queue(lockChildSQL, childID.String())
	b.Queue(uncompleteSQL, childID, taskID, logDate.Time, who.family, sourceHabit, who.child)
	b.Queue("commit")
	br := conn.SendBatch(ctx, b)
	var family *uuid.UUID
	var taskExists bool
	_, err = br.Exec()
	if err == nil {
		_, err = br.Exec()
	}
	if err == nil {
		err = br.QueryRow().Scan(&family, &taskExists)
	}
	if err == nil {
		_, err = br.Exec()
	}
	if cerr := br.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		(&lockedTx{conn: conn}).rollback(ctx)
		return nil, false, err
	}
	conn.Release()
	return family, taskExists, nil
}
