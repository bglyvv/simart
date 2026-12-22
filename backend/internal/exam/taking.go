package exam

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// visibleAssignments is the WHERE clause for "assignments child $1 (age $2)
// can see": ones they already started, ones for a class they are in, and the
// admin's all-children ones that match their age.
const visibleAssignments = `
	FROM exam_assignments a
	JOIN exams e ON e.id = a.exam_id AND NOT e.is_deleted AND e.status = 'published' AND e.kind = 'exam'
	LEFT JOIN classes c ON c.id = a.class_id
	LEFT JOIN exam_attempts t ON t.assignment_id = a.id AND t.child_id = $1
	WHERE (t.id IS NOT NULL
	   OR (a.class_id IS NOT NULL AND NOT c.is_deleted
	       AND EXISTS (SELECT 1 FROM class_members m WHERE m.class_id = a.class_id AND m.child_id = $1))
	   OR (a.class_id IS NULL AND ($2::int IS NULL
	       OR ((a.min_age IS NULL OR a.min_age <= $2) AND (a.max_age IS NULL OR a.max_age >= $2)))))`

const childExamCols = `a.id, e.id, e.title, e.description, e.time_limit_minutes,
	(SELECT count(*) FROM exam_questions q WHERE q.exam_id = e.id),
	(SELECT coalesce(sum(q.points), 0) FROM exam_questions q WHERE q.exam_id = e.id),
	c.name, a.due_at, a.created_at, t.id, t.status, t.score::float8, t.xp_awarded, t.started_at, t.submitted_at,
	(e.show_results_immediately OR e.results_released_at IS NOT NULL), e.owner_type, a.starts_at`

type childExamDTO struct {
	AssignmentID     uuid.UUID  `json:"assignmentId"`
	ExamID           uuid.UUID  `json:"examId"`
	Title            string     `json:"title"`
	Description      string     `json:"description"`
	TimeLimitMinutes *int       `json:"timeLimitMinutes"`
	QuestionCount    int        `json:"questionCount"`
	MaxScore         int        `json:"maxScore"`
	ClassName        *string    `json:"className"`
	DueAt            *time.Time `json:"dueAt"`
	AssignedAt       time.Time  `json:"assignedAt"`
	// StartsAt: when the exam opens (null = already open). StartsInMs is the
	// time left until then, measured on the server so device clocks don't
	// matter (null once open).
	StartsAt   *time.Time `json:"startsAt"`
	StartsInMs *int64     `json:"startsInMs"`
	AttemptID  *uuid.UUID `json:"attemptId"`
	// Status: upcoming (start time not reached), new, in_progress,
	// pending_review, graded, or expired (due date passed before it was
	// started).
	Status      string     `json:"status"`
	Score       *float64   `json:"score"`
	XPAwarded   *int       `json:"xpAwarded"`
	StartedAt   *time.Time `json:"startedAt"`
	SubmittedAt *time.Time `json:"submittedAt"`
	// ResultsVisible is false while the author keeps the results hidden
	// (score and XP are then omitted).
	ResultsVisible bool `json:"resultsVisible"`
	// Source: "admin" (SİMART's exams, taken in the exam panel) or "class".
	Source string `json:"source"`
}

func scanChildExam(row pgx.Row, at time.Time) (childExamDTO, error) {
	var x childExamDTO
	var status *string
	err := row.Scan(&x.AssignmentID, &x.ExamID, &x.Title, &x.Description, &x.TimeLimitMinutes, &x.QuestionCount,
		&x.MaxScore, &x.ClassName, &x.DueAt, &x.AssignedAt, &x.AttemptID, &status, &x.Score, &x.XPAwarded,
		&x.StartedAt, &x.SubmittedAt, &x.ResultsVisible, &x.Source, &x.StartsAt)
	if x.Source == ownerTeacher {
		x.Source = "class"
	}
	if !x.ResultsVisible {
		x.Score, x.XPAwarded = nil, nil
	}
	switch {
	case status != nil:
		x.Status = *status
	case x.StartsAt != nil && x.StartsAt.After(at):
		x.Status = statusUpcoming
		ms := x.StartsAt.Sub(at).Milliseconds()
		x.StartsInMs = &ms
	case x.DueAt != nil && at.After(*x.DueAt):
		x.Status = "expired"
	default:
		x.Status = "new"
	}
	return x, err
}

func (s *Service) childExams(w http.ResponseWriter, r *http.Request) {
	child, ok := s.ownedChildPath(w, r)
	if !ok {
		return
	}
	s.finalizeExpired(r.Context(), "t.child_id = $1", child.ID)
	at := now()
	// ?source=admin: the exam panel (SİMART's own exams); ?source=class: the
	// family app (teachers' class exams). No filter: both.
	filter := ""
	switch r.URL.Query().Get("source") {
	case "admin":
		filter = " AND e.owner_type = 'admin'"
	case "class":
		filter = " AND e.owner_type = 'teacher'"
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT `+childExamCols+visibleAssignments+filter+` ORDER BY a.created_at DESC`, child.ID, child.age())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (childExamDTO, error) { return scanChildExam(row, at) })
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []childExamDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

type attemptStartDTO struct {
	AttemptID   uuid.UUID     `json:"attemptId"`
	Title       string        `json:"title"`
	Description string        `json:"description"`
	StartedAt   time.Time     `json:"startedAt"`
	Deadline    *time.Time    `json:"deadline"`
	ServerTime  time.Time     `json:"serverTime"`
	Questions   []questionDTO `json:"questions"`
	// SavedAnswers are the autosaved answers, so another tab or device
	// resumes where the child left off.
	SavedAnswers []answerIn `json:"savedAnswers"`
}

// deadline is when answers stop being accepted (before the grace period):
// the time limit from the start, or the due date, whichever is first.
func deadline(started time.Time, limitMinutes *int, due *time.Time) *time.Time {
	var d *time.Time
	if limitMinutes != nil {
		t := started.Add(time.Duration(*limitMinutes) * time.Minute)
		d = &t
	}
	if due != nil && (d == nil || due.Before(*d)) {
		t := *due
		d = &t
	}
	return d
}

// startAttempt creates (or resumes) the child's attempt and returns the
// questions without their answers.
func (s *Service) startAttempt(w http.ResponseWriter, r *http.Request) {
	assignmentID, ok := httpx.PathUUID(w, r, "assignmentId")
	if !ok {
		return
	}
	var body struct {
		ChildID uuid.UUID `json:"childId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	child, ok := s.ownedChild(w, r, body.ChildID)
	if !ok {
		return
	}
	ctx := r.Context()
	at := now()
	x, err := scanChildExam(s.pool.QueryRow(ctx,
		`SELECT `+childExamCols+visibleAssignments+` AND a.id = $3`, child.ID, child.age(), assignmentID), at)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "İmtahan tapılmadı.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	switch x.Status {
	case statusPendingReview, statusGraded:
		httpx.Error(w, http.StatusConflict, "Bu imtahan artıq təhvil verilib.")
		return
	case "expired":
		httpx.Error(w, http.StatusConflict, "İmtahanın son tarixi keçib.")
		return
	case statusUpcoming:
		httpx.Error(w, http.StatusConflict, "İmtahan hələ başlamayıb.")
		return
	}
	if x.AttemptID == nil {
		if _, err := s.pool.Exec(ctx,
			`INSERT INTO exam_attempts (id, assignment_id, child_id, started_at, status, max_score)
			 VALUES ($1, $2, $3, $4, 'in_progress', $5) ON CONFLICT (assignment_id, child_id) DO NOTHING`,
			uuid.New(), assignmentID, child.ID, at, x.MaxScore); err != nil {
			httpx.Internal(w, r, err)
			return
		}
	}
	out := attemptStartDTO{Title: x.Title, Description: x.Description, ServerTime: at, Questions: []questionDTO{}}
	if err := s.pool.QueryRow(ctx,
		`SELECT id, started_at FROM exam_attempts WHERE assignment_id = $1 AND child_id = $2`,
		assignmentID, child.ID).Scan(&out.AttemptID, &out.StartedAt); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out.Deadline = deadline(out.StartedAt, x.TimeLimitMinutes, x.DueAt)
	if out.Deadline != nil && at.After(out.Deadline.Add(submitGrace)) {
		if _, err := s.finalizeAttempt(ctx, out.AttemptID); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		httpx.Error(w, http.StatusConflict, "İmtahanın vaxtı bitib, saxlanılan cavablar təhvil verildi.")
		return
	}
	if out.Deadline != nil {
		s.expiry.noteDeadline(*out.Deadline) // wakes the expiry scheduler if earlier
	}
	questions, err := loadQuestions(ctx, s.pool, x.ExamID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for _, q := range questions {
		out.Questions = append(out.Questions, q.takerView())
	}
	if out.SavedAnswers, err = loadDrafts(ctx, s.pool, out.AttemptID); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if out.SavedAnswers == nil {
		out.SavedAnswers = []answerIn{}
	}
	httpx.JSON(w, http.StatusOK, out)
}

// attemptRow is an attempt with what access checks and scoring need.
type attemptRow struct {
	ID               uuid.UUID
	ChildID          uuid.UUID
	Status           string
	StartedAt        time.Time
	MaxScore         int
	ExamID           uuid.UUID
	ExamTitle        string
	TimeLimitMinutes *int
	DueAt            *time.Time
	OwnerType        string
	OwnerID          uuid.UUID
	ShowResults      bool
	ReleasedAt       *time.Time
	FocusViolations  int
}

// resultsVisible: may the child see the score, points and correct answers?
func (a *attemptRow) resultsVisible() bool { return a.ShowResults || a.ReleasedAt != nil }

func scanAttemptRow(row pgx.Row) (*attemptRow, error) {
	var a attemptRow
	err := row.Scan(&a.ID, &a.ChildID, &a.Status, &a.StartedAt, &a.MaxScore, &a.ExamID, &a.ExamTitle,
		&a.TimeLimitMinutes, &a.DueAt, &a.OwnerType, &a.OwnerID, &a.ShowResults, &a.ReleasedAt, &a.FocusViolations)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &a, err
}

const attemptRowSQL = `SELECT t.id, t.child_id, t.status, t.started_at, t.max_score, e.id, e.title,
	e.time_limit_minutes, a.due_at, e.owner_type, e.owner_id, e.show_results_immediately, e.results_released_at,
	t.focus_violations
	FROM exam_attempts t JOIN exam_assignments a ON a.id = t.assignment_id JOIN exams e ON e.id = a.exam_id
	WHERE t.id = $1`

func (s *Service) loadAttempt(w http.ResponseWriter, r *http.Request) (*attemptRow, bool) {
	id, ok := httpx.PathUUID(w, r, "attemptId")
	if !ok {
		return nil, false
	}
	a, err := scanAttemptRow(s.pool.QueryRow(r.Context(), attemptRowSQL, id))
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if a == nil {
		httpx.Error(w, http.StatusNotFound, "Cəhd tapılmadı.")
		return nil, false
	}
	return a, true
}

type answerIn struct {
	QuestionID uuid.UUID   `json:"questionId"`
	OptionIDs  []uuid.UUID `json:"optionIds"`
	Text       string      `json:"text"`
}

// gradedAnswer is what submit stores for one question.
type gradedAnswer struct {
	QuestionID uuid.UUID
	OptionIDs  []uuid.UUID
	Text       string
	Points     *float64 // nil = an open answer waiting for the grader
}

// gradeSubmission scores every question of the exam against the submitted
// answers. Unanswered questions get 0; option ids that don't belong to the
// question are dropped; an empty open answer is 0 without review.
func gradeSubmission(questions []questionFull, answers []answerIn) []gradedAnswer {
	byQuestion := map[uuid.UUID]answerIn{}
	for _, a := range answers {
		byQuestion[a.QuestionID] = a
	}
	out := make([]gradedAnswer, 0, len(questions))
	for _, q := range questions {
		in := byQuestion[q.ID]
		g := gradedAnswer{QuestionID: q.ID, OptionIDs: []uuid.UUID{}}
		switch q.Type {
		case typeOpen:
			g.Text = strings.TrimSpace(in.Text)
			if g.Text == "" {
				zero := 0.0
				g.Points = &zero
			}
		default:
			valid := map[uuid.UUID]bool{}
			for _, o := range q.Options {
				valid[o.ID] = true
			}
			seen := map[uuid.UUID]bool{}
			for _, id := range in.OptionIDs {
				if valid[id] && !seen[id] {
					seen[id] = true
					g.OptionIDs = append(g.OptionIDs, id)
				}
			}
			p := scoreChoice(q.Type, q.Points, q.correctSet(), g.OptionIDs)
			g.Points = &p
		}
		out = append(out, g)
	}
	return out
}

func (s *Service) submitAttempt(w http.ResponseWriter, r *http.Request) {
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
	at := now()
	// Too late (the connection came back after the deadline): answers sent now
	// don't count, the ones autosaved in time do.
	if _, isExpired := a.expired(at); isExpired {
		if _, err := s.finalizeAttempt(ctx, a.ID); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		s.writeAttemptResult(w, r, a.ID, false)
		return
	}
	conflict := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		open, err := lockInProgress(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		if !open {
			conflict = true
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
		return writeSubmission(ctx, tx, a, questions, mergeAnswers(drafts, body.Answers), at)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if conflict {
		// Already handed in (a retry after a lost response, or by the
		// deadline sweep): show the result rather than an error.
		s.writeAttemptResult(w, r, a.ID, false)
		return
	}
	s.writeAttemptResult(w, r, a.ID, false)
}

// finishAttempt totals the answers, marks the attempt graded and pays its XP
// once (keyed by the attempt id, so a retry can't pay twice).
func finishAttempt(ctx context.Context, tx pgx.Tx, a *attemptRow) error {
	var score float64
	if err := tx.QueryRow(ctx,
		`SELECT coalesce(sum(points_awarded), 0)::float8 FROM exam_answers WHERE attempt_id = $1`, a.ID).Scan(&score); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE exam_attempts SET status = $2, score = $3 WHERE id = $1`,
		a.ID, statusGraded, round2(score)); err != nil {
		return err
	}
	// While the results are hidden the XP waits too (its amount would give the
	// score away); declaring the results pays it (see releaseResults).
	if !a.resultsVisible() {
		return nil
	}
	return payXP(ctx, tx, a.ID, a.ChildID, a.ExamTitle, score, a.MaxScore)
}

// payXP pays a graded attempt's XP once (keyed by the attempt id).
func payXP(ctx context.Context, tx pgx.Tx, attemptID, childID uuid.UUID, title string, score float64, maxScore int) error {
	xp := examXP(score, maxScore)
	if _, err := tx.Exec(ctx,
		`INSERT INTO xp_transactions (id, child_id, amount, reason, source_type, source_id, created_at)
		 SELECT $1, $2, $3, $4, $5, $6, $7
		 WHERE NOT EXISTS (SELECT 1 FROM xp_transactions WHERE source_type = $5 AND source_id = $6)`,
		uuid.New(), childID, xp, "İmtahan: "+title, sourceExam, attemptID, now()); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE exam_attempts SET xp_awarded = $2 WHERE id = $1`, attemptID, xp)
	return err
}

type resultQuestionDTO struct {
	questionDTO
	SelectedOptionIDs []uuid.UUID `json:"selectedOptionIds"`
	TextAnswer        string      `json:"textAnswer"`
	PointsAwarded     *float64    `json:"pointsAwarded"`
	Feedback          string      `json:"feedback"`
}

// nullableString is a field that is either left out (a nil pointer with
// omitempty) or sent as a string or an explicit null.
type nullableString struct{ v *string }

func (n nullableString) MarshalJSON() ([]byte, error) { return json.Marshal(n.v) }

type attemptResultDTO struct {
	AttemptID uuid.UUID `json:"attemptId"`
	ExamTitle string    `json:"examTitle"`
	ChildName string    `json:"childName,omitempty"`
	// School is sent only to the author (with childName); the child's own
	// view leaves both out. Null when the child gave no school.
	School      *nullableString     `json:"school,omitempty"`
	Status      string              `json:"status"`
	Score       *float64            `json:"score"`
	MaxScore    int                 `json:"maxScore"`
	XPAwarded   *int                `json:"xpAwarded"`
	StartedAt   time.Time           `json:"startedAt"`
	SubmittedAt *time.Time          `json:"submittedAt"`
	Questions   []resultQuestionDTO `json:"questions"`
	// ResultsVisible is false while the author keeps results hidden: the
	// child then sees only their own answers, no score, points or marks.
	ResultsVisible  bool `json:"resultsVisible"`
	FocusViolations int  `json:"focusViolations"`
}

// getAttempt is a submitted attempt's result, for the child's family, the
// child's own account, or the exam's author.
func (s *Service) getAttempt(w http.ResponseWriter, r *http.Request) {
	a, ok := s.loadAttempt(w, r)
	if !ok {
		return
	}
	asAuthor := false
	if isFamilySide(r) {
		if _, ok := s.ownedChild(w, r, a.ChildID); !ok {
			return
		}
	} else {
		o, ok := authorOf(w, r)
		if !ok {
			return
		}
		if o.Type != a.OwnerType || o.ID != a.OwnerID {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		asAuthor = true
	}
	if a.Status == statusInProgress {
		done, err := s.finalizeAttempt(r.Context(), a.ID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if !done {
			httpx.Error(w, http.StatusConflict, "İmtahan hələ təhvil verilməyib.")
			return
		}
	}
	s.writeAttemptResult(w, r, a.ID, asAuthor)
}

func (s *Service) writeAttemptResult(w http.ResponseWriter, r *http.Request, attemptID uuid.UUID, asAuthor bool) {
	ctx := r.Context()
	a, err := scanAttemptRow(s.pool.QueryRow(ctx, attemptRowSQL, attemptID))
	if err == nil && a == nil {
		err = errors.New("attempt vanished")
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := attemptResultDTO{AttemptID: a.ID, ExamTitle: a.ExamTitle, Status: a.Status, MaxScore: a.MaxScore,
		StartedAt: a.StartedAt, Questions: []resultQuestionDTO{}}
	var school *string
	if err := s.pool.QueryRow(ctx,
		`SELECT t.score::float8, t.xp_awarded, t.submitted_at, coalesce(ch.name, '?'), ch.school
		 FROM exam_attempts t LEFT JOIN children ch ON ch.id = t.child_id WHERE t.id = $1`, a.ID).
		Scan(&out.Score, &out.XPAwarded, &out.SubmittedAt, &out.ChildName, &school); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !asAuthor {
		out.ChildName = ""
	} else {
		out.School = &nullableString{school}
		if a.OwnerType == ownerTeacher {
			out.ChildName = firstName(out.ChildName)
		}
	}
	out.FocusViolations = a.FocusViolations
	out.ResultsVisible = asAuthor || a.resultsVisible()
	if !out.ResultsVisible {
		out.Score, out.XPAwarded = nil, nil
	}
	questions, err := loadQuestions(ctx, s.pool, a.ExamID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	rows, err := s.pool.Query(ctx,
		`SELECT question_id, option_ids, text_answer, points_awarded::float8, feedback FROM exam_answers WHERE attempt_id = $1`, a.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	type stored struct {
		options  []uuid.UUID
		text     string
		points   *float64
		feedback string
	}
	answers := map[uuid.UUID]stored{}
	for rows.Next() {
		var qid uuid.UUID
		var st stored
		if err := rows.Scan(&qid, &st.options, &st.text, &st.points, &st.feedback); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		answers[qid] = st
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for _, q := range questions {
		view := q.authorView() // submitted, so the correct options can be shown
		if !asAuthor {
			view.ModelAnswer = ""
		}
		st := answers[q.ID]
		if st.options == nil {
			st.options = []uuid.UUID{}
		}
		if !out.ResultsVisible {
			view = q.takerView() // no correct marks
			st.points, st.feedback = nil, ""
		}
		out.Questions = append(out.Questions, resultQuestionDTO{questionDTO: view, SelectedOptionIDs: st.options,
			TextAnswer: st.text, PointsAwarded: st.points, Feedback: st.feedback})
	}
	httpx.JSON(w, http.StatusOK, out)
}

// ---------------------------------------------------------------- grading

type gradingAnswerDTO struct {
	QuestionID    uuid.UUID `json:"questionId"`
	Question      string    `json:"question"`
	MaxPoints     int       `json:"maxPoints"`
	ModelAnswer   string    `json:"modelAnswer"`
	TextAnswer    string    `json:"textAnswer"`
	PointsAwarded *float64  `json:"pointsAwarded"`
}

type gradingItemDTO struct {
	AttemptID uuid.UUID `json:"attemptId"`
	ExamID    uuid.UUID `json:"examId"`
	ExamTitle string    `json:"examTitle"`
	ChildName string    `json:"childName"`
	// School is the child's school (children.school), null when not given.
	School      *string            `json:"school"`
	ClassName   *string            `json:"className"`
	SubmittedAt time.Time          `json:"submittedAt"`
	Answers     []gradingAnswerDTO `json:"answers"`
}

// gradingQueue lists the caller's attempts waiting for open answers to be
// graded, oldest first.
func (s *Service) gradingQueue(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	s.finalizeExpired(ctx, "e.owner_type = $1 AND e.owner_id = $2", o.Type, o.ID)
	rows, err := s.pool.Query(ctx,
		`SELECT t.id, e.id, e.title, coalesce(ch.name, '?'), ch.school, c.name, t.submitted_at
		 FROM exam_attempts t
		 JOIN exam_assignments a ON a.id = t.assignment_id
		 JOIN exams e ON e.id = a.exam_id
		 LEFT JOIN classes c ON c.id = a.class_id
		 LEFT JOIN children ch ON ch.id = t.child_id
		 WHERE t.status = 'pending_review' AND e.owner_type = $1 AND e.owner_id = $2
		 ORDER BY t.submitted_at`, o.Type, o.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (gradingItemDTO, error) {
		var x gradingItemDTO
		err := row.Scan(&x.AttemptID, &x.ExamID, &x.ExamTitle, &x.ChildName, &x.School, &x.ClassName, &x.SubmittedAt)
		if o.Type == ownerTeacher {
			x.ChildName = firstName(x.ChildName)
		}
		x.Answers = []gradingAnswerDTO{}
		return x, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if len(items) == 0 {
		httpx.JSON(w, http.StatusOK, []gradingItemDTO{})
		return
	}
	ids := make([]uuid.UUID, len(items))
	index := map[uuid.UUID]int{}
	for i, x := range items {
		ids[i] = x.AttemptID
		index[x.AttemptID] = i
	}
	rows, err = s.pool.Query(ctx,
		`SELECT an.attempt_id, q.id, q.text, q.points, q.model_answer, an.text_answer, an.points_awarded::float8
		 FROM exam_answers an JOIN exam_questions q ON q.id = an.question_id
		 WHERE an.attempt_id = ANY($1) AND q.type = 'open'
		 ORDER BY q.position`, ids)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var attemptID uuid.UUID
		var g gradingAnswerDTO
		if err := rows.Scan(&attemptID, &g.QuestionID, &g.Question, &g.MaxPoints, &g.ModelAnswer, &g.TextAnswer,
			&g.PointsAwarded); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if i, ok := index[attemptID]; ok {
			items[i].Answers = append(items[i].Answers, g)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

type gradeIn struct {
	QuestionID uuid.UUID `json:"questionId"`
	Points     float64   `json:"points"`
	Feedback   string    `json:"feedback"`
}

// gradeAttempt sets points (and optional feedback) on the open answers that
// are still ungraded; when none are left the attempt is finished and pays XP.
func (s *Service) gradeAttempt(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	a, ok := s.loadAttempt(w, r)
	if !ok {
		return
	}
	if a.OwnerType != o.Type || a.OwnerID != o.ID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var body struct {
		Answers []gradeIn `json:"answers"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	ctx := r.Context()
	var badRequest, conflict string
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM exam_attempts WHERE id = $1 FOR UPDATE`, a.ID).Scan(&status); err != nil {
			return err
		}
		if status != statusPendingReview {
			conflict = "Bu cəhd yoxlanılmağı gözləmir."
			return nil
		}
		// The open answers still waiting, with each question's maximum.
		rows, err := tx.Query(ctx,
			`SELECT an.question_id, q.points FROM exam_answers an JOIN exam_questions q ON q.id = an.question_id
			 WHERE an.attempt_id = $1 AND q.type = 'open' AND an.points_awarded IS NULL`, a.ID)
		if err != nil {
			return err
		}
		waiting := map[uuid.UUID]int{}
		for rows.Next() {
			var qid uuid.UUID
			var maxP int
			if err := rows.Scan(&qid, &maxP); err != nil {
				rows.Close()
				return err
			}
			waiting[qid] = maxP
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if msg := validateGrades(body.Answers, waiting); msg != "" {
			badRequest = msg
			return nil
		}
		at := now()
		b := &pgx.Batch{}
		for _, g := range body.Answers {
			b.Queue(`UPDATE exam_answers SET points_awarded = $3, feedback = $4, graded_at = $5
				WHERE attempt_id = $1 AND question_id = $2`, a.ID, g.QuestionID, round2(g.Points),
				strings.TrimSpace(g.Feedback), at)
		}
		if err := tx.SendBatch(ctx, b).Close(); err != nil {
			return err
		}
		return finishAttempt(ctx, tx, a)
	})
	switch {
	case err != nil:
		httpx.Internal(w, r, err)
	case conflict != "":
		httpx.Error(w, http.StatusConflict, conflict)
	case badRequest != "":
		httpx.Error(w, http.StatusBadRequest, badRequest)
	default:
		s.writeAttemptResult(w, r, a.ID, true)
	}
}

// validateGrades requires exactly one grade per waiting open answer, each
// between 0 and the question's points.
func validateGrades(grades []gradeIn, waiting map[uuid.UUID]int) string {
	seen := map[uuid.UUID]bool{}
	for _, g := range grades {
		maxP, ok := waiting[g.QuestionID]
		if !ok || seen[g.QuestionID] {
			return "Yalnız yoxlanılmamış açıq cavablara bir dəfə bal verin."
		}
		seen[g.QuestionID] = true
		if g.Points < 0 || g.Points > float64(maxP) {
			return "Bal 0 ilə sualın balı arasında olmalıdır."
		}
		if runes(g.Feedback) > maxTextRunes {
			return "Rəy ən çox 2000 simvol ola bilər."
		}
	}
	if len(seen) != len(waiting) {
		return "Bütün açıq cavablara bal verin."
	}
	return ""
}
