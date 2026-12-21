package exam

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

type optionDTO struct {
	ID        uuid.UUID `json:"id"`
	Text      string    `json:"text"`
	IsCorrect *bool     `json:"isCorrect,omitempty"`
}

type questionDTO struct {
	ID               uuid.UUID   `json:"id"`
	Type             string      `json:"type"`
	Text             string      `json:"text"`
	Points           int         `json:"points"`
	TimeLimitSeconds *int        `json:"timeLimitSeconds,omitempty"`
	ModelAnswer      string      `json:"modelAnswer,omitempty"`
	Options          []optionDTO `json:"options"`
	DoublePoints     bool        `json:"doublePoints,omitempty"`
}

type examDTO struct {
	ID               uuid.UUID `json:"id"`
	Kind             string    `json:"kind"`
	Title            string    `json:"title"`
	Description      string    `json:"description"`
	TimeLimitMinutes *int      `json:"timeLimitMinutes"`
	Status           string    `json:"status"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
	QuestionCount    int       `json:"questionCount"`
	MaxScore         int       `json:"maxScore"`
	Locked           bool      `json:"locked"`
	AssignmentCount  int       `json:"assignmentCount"`
	// Visibility settings (see examIn) and when the results were declared.
	ShowResultsImmediately bool          `json:"showResultsImmediately"`
	ResultsReleasedAt      *time.Time    `json:"resultsReleasedAt"`
	QuizRevealEach         bool          `json:"quizRevealEach"`
	QuizRevealEnd          bool          `json:"quizRevealEnd"`
	QuizAutoAdvance        bool          `json:"quizAutoAdvance"`
	Questions              []questionDTO `json:"questions,omitempty"`
	ownerType              string
	ownerID                uuid.UUID
}

// questionFull is a question with its options' correctness (server side only).
type questionFull struct {
	ID               uuid.UUID
	Type             string
	Text             string
	Points           int
	TimeLimitSeconds *int
	ModelAnswer      string
	Options          []optionFull
	DoublePoints     bool
}

type optionFull struct {
	ID        uuid.UUID
	Text      string
	IsCorrect bool
}

func (q questionFull) correctSet() map[uuid.UUID]bool {
	m := map[uuid.UUID]bool{}
	for _, o := range q.Options {
		if o.IsCorrect {
			m[o.ID] = true
		}
	}
	return m
}

// authorView includes correct answers and model answers.
func (q questionFull) authorView() questionDTO {
	d := questionDTO{ID: q.ID, Type: q.Type, Text: q.Text, Points: q.Points,
		TimeLimitSeconds: q.TimeLimitSeconds, ModelAnswer: q.ModelAnswer, Options: []optionDTO{}, DoublePoints: q.DoublePoints}
	for _, o := range q.Options {
		ok := o.IsCorrect
		d.Options = append(d.Options, optionDTO{ID: o.ID, Text: o.Text, IsCorrect: &ok})
	}
	return d
}

// takerView never says which option is correct.
func (q questionFull) takerView() questionDTO {
	d := questionDTO{ID: q.ID, Type: q.Type, Text: q.Text, Points: q.Points, Options: []optionDTO{}}
	for _, o := range q.Options {
		d.Options = append(d.Options, optionDTO{ID: o.ID, Text: o.Text})
	}
	return d
}

const examSummaryCols = `e.id, e.kind, e.title, e.description, e.time_limit_minutes, e.status, e.created_at, e.updated_at,
	(SELECT count(*) FROM exam_questions q WHERE q.exam_id = e.id),
	(SELECT coalesce(sum(q.points), 0) FROM exam_questions q WHERE q.exam_id = e.id),
	EXISTS (SELECT 1 FROM exam_attempts t JOIN exam_assignments a ON a.id = t.assignment_id WHERE a.exam_id = e.id),
	(SELECT count(*) FROM exam_assignments a WHERE a.exam_id = e.id),
	e.owner_type, e.owner_id,
	e.show_results_immediately, e.results_released_at, e.quiz_reveal_each, e.quiz_reveal_end, e.quiz_auto_advance`

func scanExam(row pgx.Row) (examDTO, error) {
	var e examDTO
	err := row.Scan(&e.ID, &e.Kind, &e.Title, &e.Description, &e.TimeLimitMinutes, &e.Status, &e.CreatedAt,
		&e.UpdatedAt, &e.QuestionCount, &e.MaxScore, &e.Locked, &e.AssignmentCount, &e.ownerType, &e.ownerID,
		&e.ShowResultsImmediately, &e.ResultsReleasedAt, &e.QuizRevealEach, &e.QuizRevealEnd, &e.QuizAutoAdvance)
	if e.Kind == kindQuiz {
		e.Locked = false // quiz results keep only nicknames and scores; editing is always safe
	}
	return e, err
}

func (s *Service) examByID(ctx context.Context, id uuid.UUID) (*examDTO, error) {
	e, err := scanExam(s.pool.QueryRow(ctx,
		`SELECT `+examSummaryCols+` FROM exams e WHERE e.id = $1 AND NOT e.is_deleted`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &e, err
}

// ownedExam loads {examId}: 404 when missing, 403 when another author owns it.
func (s *Service) ownedExam(w http.ResponseWriter, r *http.Request) (*examDTO, owner, bool) {
	o, ok := authorOf(w, r)
	if !ok {
		return nil, o, false
	}
	id, ok := httpx.PathUUID(w, r, "examId")
	if !ok {
		return nil, o, false
	}
	e, err := s.examByID(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, o, false
	}
	if e == nil {
		httpx.Error(w, http.StatusNotFound, "İmtahan tapılmadı.")
		return nil, o, false
	}
	if e.ownerType != o.Type || e.ownerID != o.ID {
		httpx.Status(w, http.StatusForbidden)
		return nil, o, false
	}
	return e, o, true
}

func loadQuestions(ctx context.Context, q querier, examID uuid.UUID) ([]questionFull, error) {
	rows, err := q.Query(ctx,
		`SELECT id, type, text, points, time_limit_seconds, model_answer, double_points
		 FROM exam_questions WHERE exam_id = $1 ORDER BY position`, examID)
	if err != nil {
		return nil, err
	}
	questions, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (questionFull, error) {
		var x questionFull
		err := row.Scan(&x.ID, &x.Type, &x.Text, &x.Points, &x.TimeLimitSeconds, &x.ModelAnswer, &x.DoublePoints)
		return x, err
	})
	if err != nil {
		return nil, err
	}
	index := map[uuid.UUID]int{}
	for i, x := range questions {
		index[x.ID] = i
	}
	rows, err = q.Query(ctx,
		`SELECT o.id, o.question_id, o.text, o.is_correct
		 FROM exam_options o JOIN exam_questions q ON q.id = o.question_id
		 WHERE q.exam_id = $1 ORDER BY q.position, o.position`, examID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var o optionFull
		var qid uuid.UUID
		if err := rows.Scan(&o.ID, &qid, &o.Text, &o.IsCorrect); err != nil {
			return nil, err
		}
		if i, ok := index[qid]; ok {
			questions[i].Options = append(questions[i].Options, o)
		}
	}
	return questions, rows.Err()
}

// insertQuestions writes questions and options in one batch (one round trip).
func insertQuestions(ctx context.Context, tx pgx.Tx, examID uuid.UUID, questions []questionIn) error {
	b := &pgx.Batch{}
	for i, q := range questions {
		qid := uuid.New()
		b.Queue(`INSERT INTO exam_questions (id, exam_id, position, type, text, points, time_limit_seconds, model_answer, double_points)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
			qid, examID, i, q.Type, q.Text, q.Points, q.TimeLimitSeconds, q.ModelAnswer, q.DoublePoints)
		for j, o := range q.Options {
			b.Queue(`INSERT INTO exam_options (id, question_id, position, text, is_correct) VALUES ($1, $2, $3, $4, $5)`,
				uuid.New(), qid, j, o.Text, o.IsCorrect)
		}
	}
	return tx.SendBatch(ctx, b).Close()
}

// ---------------------------------------------------------------- handlers

func (s *Service) listExams(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	kind := r.URL.Query().Get("kind")
	rows, err := s.pool.Query(r.Context(),
		`SELECT `+examSummaryCols+` FROM exams e
		 WHERE NOT e.is_deleted AND e.owner_type = $1 AND e.owner_id = $2 AND ($3 = '' OR e.kind = $3)
		 ORDER BY e.updated_at DESC`, o.Type, o.ID, kind)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (examDTO, error) { return scanExam(row) })
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []examDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) createExam(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	var in examIn
	if !httpx.Decode(w, r, &in) {
		return
	}
	in.normalize()
	if msg := in.validate(); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	id, t := uuid.New(), now()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO exams (id, kind, owner_type, owner_id, title, description, time_limit_minutes, status, created_at, updated_at,
			                    show_results_immediately, quiz_reveal_each, quiz_reveal_end, quiz_auto_advance)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $8, $9, $10, $11, $12)`,
			id, in.Kind, o.Type, o.ID, in.Title, in.Description, in.TimeLimitMinutes, t,
			boolOr(in.ShowResultsImmediately, true), boolOr(in.QuizRevealEach, true), boolOr(in.QuizRevealEnd, true),
			boolOr(in.QuizAutoAdvance, false)); err != nil {
			return err
		}
		return insertQuestions(ctx, tx, id, in.Questions)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.writeExamDetail(w, r, id, http.StatusCreated)
}

func (s *Service) getExam(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	s.writeExamDetail(w, r, e.ID, http.StatusOK)
}

func (s *Service) writeExamDetail(w http.ResponseWriter, r *http.Request, id uuid.UUID, status int) {
	ctx := r.Context()
	e, err := s.examByID(ctx, id)
	if err == nil && e == nil {
		err = errors.New("exam vanished")
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	questions, err := loadQuestions(ctx, s.pool, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	e.Questions = []questionDTO{}
	for _, q := range questions {
		e.Questions = append(e.Questions, q.authorView())
	}
	if status == http.StatusCreated {
		httpx.Created(w, "/api/exams/"+id.String(), e)
		return
	}
	httpx.JSON(w, status, e)
}

// updateExam replaces the exam. Once anyone has started it (locked), only the
// title and description change: the questions stay as they were answered.
func (s *Service) updateExam(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	var in examIn
	if !httpx.Decode(w, r, &in) {
		return
	}
	in.Kind = e.Kind // the kind never changes
	in.normalize()
	ctx := r.Context()
	if e.Locked {
		if in.Title == "" || runes(in.Title) > maxTitleRunes {
			httpx.Error(w, http.StatusBadRequest, "Başlıq tələb olunur (ən çox 150 simvol).")
			return
		}
		if runes(in.Description) > maxTextRunes {
			httpx.Error(w, http.StatusBadRequest, "Təsvir ən çox 2000 simvol ola bilər.")
			return
		}
		if _, err := s.pool.Exec(ctx,
			`UPDATE exams SET title = $2, description = $3, updated_at = $4,
			        show_results_immediately = $5, quiz_reveal_each = $6, quiz_reveal_end = $7, quiz_auto_advance = $8 WHERE id = $1`,
			e.ID, in.Title, in.Description, now(), boolOr(in.ShowResultsImmediately, e.ShowResultsImmediately),
			boolOr(in.QuizRevealEach, e.QuizRevealEach), boolOr(in.QuizRevealEnd, e.QuizRevealEnd),
			boolOr(in.QuizAutoAdvance, e.QuizAutoAdvance)); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		s.writeExamDetail(w, r, e.ID, http.StatusOK)
		return
	}
	if msg := in.validate(); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE exams SET title = $2, description = $3, time_limit_minutes = $4, updated_at = $5,
			        show_results_immediately = $6, quiz_reveal_each = $7, quiz_reveal_end = $8, quiz_auto_advance = $9 WHERE id = $1`,
			e.ID, in.Title, in.Description, in.TimeLimitMinutes, now(), boolOr(in.ShowResultsImmediately, e.ShowResultsImmediately),
			boolOr(in.QuizRevealEach, e.QuizRevealEach), boolOr(in.QuizRevealEnd, e.QuizRevealEnd),
			boolOr(in.QuizAutoAdvance, e.QuizAutoAdvance)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM exam_questions WHERE exam_id = $1`, e.ID); err != nil {
			return err
		}
		return insertQuestions(ctx, tx, e.ID, in.Questions)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.writeExamDetail(w, r, e.ID, http.StatusOK)
}

func (s *Service) deleteExam(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	if _, err := s.pool.Exec(r.Context(),
		`UPDATE exams SET is_deleted = true, deleted_at = $2 WHERE id = $1`, e.ID, now()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (s *Service) publishExam(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	if _, err := s.pool.Exec(r.Context(),
		`UPDATE exams SET status = 'published', updated_at = $2 WHERE id = $1`, e.ID, now()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.writeExamDetail(w, r, e.ID, http.StatusOK)
}

// copyExam makes an editable draft copy (the way to change a locked exam).
func (s *Service) copyExam(w http.ResponseWriter, r *http.Request) {
	e, o, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	questions, err := loadQuestions(ctx, s.pool, e.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	in := make([]questionIn, 0, len(questions))
	for _, q := range questions {
		qi := questionIn{Type: q.Type, Text: q.Text, Points: q.Points, TimeLimitSeconds: q.TimeLimitSeconds,
			ModelAnswer: q.ModelAnswer, DoublePoints: q.DoublePoints}
		for _, opt := range q.Options {
			qi.Options = append(qi.Options, optionIn{Text: opt.Text, IsCorrect: opt.IsCorrect})
		}
		in = append(in, qi)
	}
	title := e.Title + " (kopya)"
	if runes(title) > maxTitleRunes {
		title = string([]rune(title)[:maxTitleRunes])
	}
	id, t := uuid.New(), now()
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO exams (id, kind, owner_type, owner_id, title, description, time_limit_minutes, status, created_at, updated_at,
			                    show_results_immediately, quiz_reveal_each, quiz_reveal_end, quiz_auto_advance)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $8, $9, $10, $11, $12)`,
			id, e.Kind, o.Type, o.ID, title, e.Description, e.TimeLimitMinutes, t,
			e.ShowResultsImmediately, e.QuizRevealEach, e.QuizRevealEnd, e.QuizAutoAdvance); err != nil {
			return err
		}
		return insertQuestions(ctx, tx, id, in)
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.writeExamDetail(w, r, id, http.StatusCreated)
}

// ---------------------------------------------------------------- assignments

type assignmentDTO struct {
	ID             uuid.UUID  `json:"id"`
	ClassID        *uuid.UUID `json:"classId"`
	ClassName      *string    `json:"className"`
	MinAge         *int       `json:"minAge"`
	MaxAge         *int       `json:"maxAge"`
	StartsAt       *time.Time `json:"startsAt"`
	DueAt          *time.Time `json:"dueAt"`
	CreatedAt      time.Time  `json:"createdAt"`
	StartedCount   int        `json:"startedCount"`
	SubmittedCount int        `json:"submittedCount"`
}

func (s *Service) listAssignments(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT a.id, a.class_id, c.name, a.min_age, a.max_age, a.starts_at, a.due_at, a.created_at,
		        (SELECT count(*) FROM exam_attempts t WHERE t.assignment_id = a.id),
		        (SELECT count(*) FROM exam_attempts t WHERE t.assignment_id = a.id AND t.submitted_at IS NOT NULL)
		 FROM exam_assignments a LEFT JOIN classes c ON c.id = a.class_id
		 WHERE a.exam_id = $1 ORDER BY a.created_at`, e.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (assignmentDTO, error) {
		var a assignmentDTO
		err := row.Scan(&a.ID, &a.ClassID, &a.ClassName, &a.MinAge, &a.MaxAge, &a.StartsAt, &a.DueAt, &a.CreatedAt,
			&a.StartedCount, &a.SubmittedCount)
		return a, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []assignmentDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

type assignmentIn struct {
	ClassID *uuid.UUID `json:"classId"`
	MinAge  *int       `json:"minAge"`
	MaxAge  *int       `json:"maxAge"`
	// StartsAt: the exam can't be opened before this (null = right away).
	StartsAt *time.Time `json:"startsAt"`
	DueAt    *time.Time `json:"dueAt"`
}

// validateAssignment checks the parts that don't need the database.
func (a assignmentIn) validate(ownerType string, at time.Time) string {
	if ownerType == ownerTeacher && a.ClassID == nil {
		return "Sinif seçin."
	}
	if ownerType == ownerAdmin && a.ClassID != nil {
		return "Admin imtahanı bütün uşaqlara təyin olunur (sinif seçilmir)."
	}
	if ownerType == ownerTeacher && (a.MinAge != nil || a.MaxAge != nil) {
		return "Yaş aralığı yalnız admin imtahanları üçündür."
	}
	for _, v := range []*int{a.MinAge, a.MaxAge} {
		if v != nil && (*v < 3 || *v > 18) {
			return "Yaş 3–18 arasında olmalıdır."
		}
	}
	if a.MinAge != nil && a.MaxAge != nil && *a.MinAge > *a.MaxAge {
		return "Minimum yaş maksimumdan böyük ola bilməz."
	}
	if a.StartsAt != nil && !a.StartsAt.After(at) {
		return "Başlama vaxtı gələcəkdə olmalıdır."
	}
	if a.DueAt != nil && !a.DueAt.After(at) {
		return "Son tarix gələcəkdə olmalıdır."
	}
	if a.StartsAt != nil && a.DueAt != nil && !a.DueAt.After(*a.StartsAt) {
		return "Son tarix başlama vaxtından sonra olmalıdır."
	}
	return ""
}

func (s *Service) createAssignment(w http.ResponseWriter, r *http.Request) {
	e, o, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	var in assignmentIn
	if !httpx.Decode(w, r, &in) {
		return
	}
	if e.Kind != kindExam {
		httpx.Error(w, http.StatusBadRequest, "Viktorina təyin olunmur, canlı keçirilir.")
		return
	}
	if e.Status != "published" {
		httpx.Error(w, http.StatusConflict, "Əvvəlcə imtahanı dərc edin.")
		return
	}
	if msg := in.validate(o.Type, now()); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	if in.ClassID != nil {
		var classOwner uuid.UUID
		err := s.pool.QueryRow(ctx, `SELECT teacher_id FROM classes WHERE id = $1 AND NOT is_deleted`, *in.ClassID).Scan(&classOwner)
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "Sinif tapılmadı.")
			return
		}
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if classOwner != o.ID {
			httpx.Status(w, http.StatusForbidden)
			return
		}
	}
	a := assignmentDTO{ID: uuid.New(), ClassID: in.ClassID, MinAge: in.MinAge, MaxAge: in.MaxAge,
		StartsAt: in.StartsAt, DueAt: in.DueAt, CreatedAt: now()}
	tag, err := s.pool.Exec(ctx,
		`INSERT INTO exam_assignments (id, exam_id, class_id, min_age, max_age, due_at, created_at, starts_at)
		 SELECT $1, $2, $3, $4, $5, $6, $7, $8
		 WHERE NOT EXISTS (SELECT 1 FROM exam_assignments WHERE exam_id = $2 AND class_id IS NOT DISTINCT FROM $3)`,
		a.ID, e.ID, a.ClassID, a.MinAge, a.MaxAge, a.DueAt, a.CreatedAt, a.StartsAt)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusConflict, "Bu imtahan artıq təyin olunub.")
		return
	}
	httpx.Created(w, "/api/exam-assignments/"+a.ID.String(), a)
}

func (s *Service) deleteAssignment(w http.ResponseWriter, r *http.Request) {
	o, ok := authorOf(w, r)
	if !ok {
		return
	}
	id, ok := httpx.PathUUID(w, r, "assignmentId")
	if !ok {
		return
	}
	ctx := r.Context()
	var ownerType string
	var ownerID uuid.UUID
	var attempts int
	err := s.pool.QueryRow(ctx,
		`SELECT e.owner_type, e.owner_id, (SELECT count(*) FROM exam_attempts t WHERE t.assignment_id = a.id)
		 FROM exam_assignments a JOIN exams e ON e.id = a.exam_id WHERE a.id = $1`, id).Scan(&ownerType, &ownerID, &attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "Təyinat tapılmadı.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if ownerType != o.Type || ownerID != o.ID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	if attempts > 0 {
		httpx.Error(w, http.StatusConflict, "Artıq başlanmış təyinatı silmək olmaz.")
		return
	}
	if _, err := s.pool.Exec(ctx, `DELETE FROM exam_assignments WHERE id = $1`, id); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------- results

type resultRowDTO struct {
	AttemptID uuid.UUID `json:"attemptId"`
	ChildName string    `json:"childName"`
	// School is the child's school (children.school), null when not given.
	School      *string    `json:"school"`
	ClassName   *string    `json:"className"`
	Status      string     `json:"status"`
	Score       *float64   `json:"score"`
	MaxScore    int        `json:"maxScore"`
	XPAwarded   *int       `json:"xpAwarded"`
	StartedAt   time.Time  `json:"startedAt"`
	SubmittedAt *time.Time `json:"submittedAt"`
	// FocusViolations: times the child left the full-screen exam panel.
	FocusViolations int `json:"focusViolations"`
}

func (s *Service) examResults(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	s.finalizeExpired(r.Context(), "a.exam_id = $1", e.ID)
	rows, err := s.pool.Query(r.Context(),
		`SELECT t.id, coalesce(ch.name, '?'), ch.school, c.name, t.status, t.score::float8, t.max_score, t.xp_awarded,
		        t.started_at, t.submitted_at, t.focus_violations
		 FROM exam_attempts t
		 JOIN exam_assignments a ON a.id = t.assignment_id
		 LEFT JOIN classes c ON c.id = a.class_id
		 LEFT JOIN children ch ON ch.id = t.child_id
		 WHERE a.exam_id = $1
		 ORDER BY t.submitted_at DESC NULLS LAST, t.started_at DESC`, e.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (resultRowDTO, error) {
		var x resultRowDTO
		err := row.Scan(&x.AttemptID, &x.ChildName, &x.School, &x.ClassName, &x.Status, &x.Score, &x.MaxScore, &x.XPAwarded,
			&x.StartedAt, &x.SubmittedAt, &x.FocusViolations)
		if e.ownerType == ownerTeacher {
			x.ChildName = firstName(x.ChildName)
		}
		return x, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []resultRowDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

// firstName shows only a child's first name to teachers.
func firstName(full string) string {
	if f := strings.Fields(full); len(f) > 0 {
		return f[0]
	}
	return full
}

// releaseResults declares an exam's results: children now see scores, points
// and correct answers, and the XP held back meanwhile is paid. Attempts graded
// later show (and pay) at once. Repeating it is harmless.
func (s *Service) releaseResults(w http.ResponseWriter, r *http.Request) {
	e, _, ok := s.ownedExam(w, r)
	if !ok {
		return
	}
	if e.Kind != kindExam {
		httpx.Error(w, http.StatusBadRequest, "Viktorinanın nəticələri canlı oyunda elan olunur.")
		return
	}
	ctx := r.Context()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE exams SET results_released_at = coalesce(results_released_at, $2), updated_at = $2 WHERE id = $1`,
			e.ID, now()); err != nil {
			return err
		}
		rows, err := tx.Query(ctx,
			`SELECT t.id, t.child_id, t.score::float8, t.max_score
			 FROM exam_attempts t JOIN exam_assignments a ON a.id = t.assignment_id
			 WHERE a.exam_id = $1 AND t.status = 'graded' AND t.xp_awarded IS NULL
			 FOR UPDATE OF t`, e.ID)
		if err != nil {
			return err
		}
		type unpaid struct {
			id, child uuid.UUID
			score     float64
			max       int
		}
		list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (unpaid, error) {
			var u unpaid
			err := row.Scan(&u.id, &u.child, &u.score, &u.max)
			return u, err
		})
		if err != nil {
			return err
		}
		for _, u := range list {
			if err := payXP(ctx, tx, u.id, u.child, e.Title, u.score, u.max); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.writeExamDetail(w, r, e.ID, http.StatusOK)
}
