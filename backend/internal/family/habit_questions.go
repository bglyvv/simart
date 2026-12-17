package family

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Multiple-choice questions on admin catalog habits. A habit with questions is
// completed only when every question is answered exactly right; a wrong try
// tells the child which questions are wrong, never the right answers.
const (
	maxHabitQuestions = 10
	minQuestionOpts   = 2
	maxQuestionOpts   = 6
)

// habitOptionDTO / habitQuestionDTO are what families see: no correctness.
type habitOptionDTO struct {
	ID   uuid.UUID `json:"id"`
	Text string    `json:"text"`
}

type habitQuestionDTO struct {
	ID       uuid.UUID        `json:"id"`
	Text     string           `json:"text"`
	Multiple bool             `json:"multiple"`
	Options  []habitOptionDTO `json:"options"`
}

// adminOptionDTO / adminQuestionDTO carry the answer key (admin reads only).
type adminOptionDTO struct {
	ID        uuid.UUID `json:"id"`
	Text      string    `json:"text"`
	IsCorrect bool      `json:"isCorrect"`
}

type adminQuestionDTO struct {
	ID       uuid.UUID        `json:"id"`
	Text     string           `json:"text"`
	Multiple bool             `json:"multiple"`
	Options  []adminOptionDTO `json:"options"`
}

type adminTaskDTO struct {
	ID          uuid.UUID          `json:"id"`
	CategoryID  uuid.UUID          `json:"categoryId"`
	Title       string             `json:"title"`
	Note        *string            `json:"note"`
	XPValue     int                `json:"xpValue"`
	IsCustom    bool               `json:"isCustom"`
	TargetCount int                `json:"targetCount"`
	AnimIcon    *string            `json:"animIcon"`
	Questions   []adminQuestionDTO `json:"questions"`
}

// catalogTaskInput is the admin's POST/PUT body.
type catalogTaskInput struct {
	taskInput
	TargetCount *int            `json:"targetCount"`
	AnimIcon    *string         `json:"animIcon"`
	Questions   []questionInput `json:"questions"`
}

type optionInput struct {
	Text      string `json:"text"`
	IsCorrect bool   `json:"isCorrect"`
}

type questionInput struct {
	Text    string        `json:"text"`
	Options []optionInput `json:"options"`
}

type answerInput struct {
	QuestionID uuid.UUID   `json:"questionId"`
	OptionIDs  []uuid.UUID `json:"optionIds"`
}

// validateCatalogTask checks an admin task's title, XP and questions. It
// returns an Azerbaijani message (shown as-is by the admin UI) or "".
func validateCatalogTask(title string, xp int, qs []questionInput) string {
	if strings.TrimSpace(title) == "" {
		return "Başlıq tələb olunur."
	}
	if xp <= 0 {
		return "XP müsbət ədəd olmalıdır."
	}
	if len(qs) > maxHabitQuestions {
		return fmt.Sprintf("Ən çox %d sual əlavə etmək olar.", maxHabitQuestions)
	}
	for i, q := range qs {
		n := i + 1
		if strings.TrimSpace(q.Text) == "" {
			return fmt.Sprintf("Sual %d: sualın mətni tələb olunur.", n)
		}
		if len(q.Options) < minQuestionOpts || len(q.Options) > maxQuestionOpts {
			return fmt.Sprintf("Sual %d: %d–%d variant olmalıdır.", n, minQuestionOpts, maxQuestionOpts)
		}
		correct := 0
		for _, o := range q.Options {
			if strings.TrimSpace(o.Text) == "" {
				return fmt.Sprintf("Sual %d: hər variantın mətni olmalıdır.", n)
			}
			if o.IsCorrect {
				correct++
			}
		}
		if correct == 0 {
			return fmt.Sprintf("Sual %d: ən azı bir düzgün variant seçilməlidir.", n)
		}
	}
	return ""
}

// wrongQuestionIDs applies the pass rule: a question passes only when the set
// of selected options equals its set of correct options. A missing answer, an
// extra or unknown option, or a missed correct option makes it wrong. Repeated
// entries for one question are merged. Returned in question order, never nil.
func wrongQuestionIDs(questions []adminQuestionDTO, answers []answerInput) []uuid.UUID {
	selected := map[uuid.UUID]map[uuid.UUID]bool{}
	for _, a := range answers {
		set := selected[a.QuestionID]
		if set == nil {
			set = map[uuid.UUID]bool{}
			selected[a.QuestionID] = set
		}
		for _, id := range a.OptionIDs {
			set[id] = true
		}
	}
	wrong := []uuid.UUID{}
	for _, q := range questions {
		picked := selected[q.ID]
		correct := map[uuid.UUID]bool{}
		for _, o := range q.Options {
			if o.IsCorrect {
				correct[o.ID] = true
			}
		}
		ok := len(picked) == len(correct)
		for id := range picked {
			if !correct[id] {
				ok = false
				break
			}
		}
		if !ok {
			wrong = append(wrong, q.ID)
		}
	}
	return wrong
}

func publicQuestions(qs []adminQuestionDTO) []habitQuestionDTO {
	out := make([]habitQuestionDTO, 0, len(qs))
	for _, q := range qs {
		p := habitQuestionDTO{ID: q.ID, Text: q.Text, Multiple: q.Multiple, Options: make([]habitOptionDTO, 0, len(q.Options))}
		for _, o := range q.Options {
			p.Options = append(p.Options, habitOptionDTO{ID: o.ID, Text: o.Text})
		}
		out = append(out, p)
	}
	return out
}

// questionsSQL reads the questions (with the answer key) of the tasks in $1,
// ordered by position; catalogQuestionsSQL those of every live catalog task.
const (
	questionsSQL = `SELECT q.task_id, q.id, q.text, o.id, o.text, o.is_correct
		 FROM habit_task_questions q
		 JOIN habit_task_question_options o ON o.question_id = q.id
		 WHERE q.task_id = ANY($1)
		 ORDER BY q.task_id, q.position, o.position`
	catalogQuestionsSQL = `SELECT q.task_id, q.id, q.text, o.id, o.text, o.is_correct
		 FROM habit_task_questions q
		 JOIN habit_task_question_options o ON o.question_id = q.id
		 WHERE q.task_id IN (SELECT id FROM habit_tasks WHERE family_id IS NULL AND NOT is_deleted)
		 ORDER BY q.task_id, q.position, o.position`
)

// loadQuestions reads the questions of many tasks in one query. Tasks without
// questions are absent from the map.
func loadQuestions(ctx context.Context, q querier, taskIDs []uuid.UUID) (map[uuid.UUID][]adminQuestionDTO, error) {
	if len(taskIDs) == 0 {
		return map[uuid.UUID][]adminQuestionDTO{}, nil
	}
	rows, err := q.Query(ctx, questionsSQL, taskIDs)
	if err != nil {
		return nil, err
	}
	return scanQuestions(rows)
}

// scanQuestions reads the rows of questionsSQL / catalogQuestionsSQL and
// closes them.
func scanQuestions(rows pgx.Rows) (map[uuid.UUID][]adminQuestionDTO, error) {
	defer rows.Close()
	out := map[uuid.UUID][]adminQuestionDTO{}
	for rows.Next() {
		var taskID, qID uuid.UUID
		var qText string
		var o adminOptionDTO
		if err := rows.Scan(&taskID, &qID, &qText, &o.ID, &o.Text, &o.IsCorrect); err != nil {
			return nil, err
		}
		list := out[taskID]
		if len(list) == 0 || list[len(list)-1].ID != qID {
			list = append(list, adminQuestionDTO{ID: qID, Text: qText, Options: []adminOptionDTO{}})
		}
		last := &list[len(list)-1]
		last.Options = append(last.Options, o)
		out[taskID] = list
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for taskID, list := range out {
		for i := range list {
			list[i].Multiple = correctCount(list[i].Options) > 1
		}
		out[taskID] = list
	}
	return out, nil
}

func correctCount(opts []adminOptionDTO) int {
	n := 0
	for _, o := range opts {
		if o.IsCorrect {
			n++
		}
	}
	return n
}

// saveQuestions replaces a task's questions wholesale, in two inserts
// (Neon is far away, so no statement per row).
func saveQuestions(ctx context.Context, tx pgx.Tx, taskID uuid.UUID, qs []questionInput) ([]adminQuestionDTO, error) {
	if _, err := tx.Exec(ctx, `DELETE FROM habit_task_questions WHERE task_id = $1`, taskID); err != nil {
		return nil, err
	}
	out := make([]adminQuestionDTO, 0, len(qs))
	if len(qs) == 0 {
		return out, nil
	}
	var qIDs []uuid.UUID
	var qPos []int32
	var qText []string
	var oIDs, oQIDs []uuid.UUID
	var oPos []int32
	var oText []string
	var oCorrect []bool
	for i, q := range qs {
		dto := adminQuestionDTO{ID: uuid.New(), Text: strings.TrimSpace(q.Text), Options: make([]adminOptionDTO, 0, len(q.Options))}
		qIDs, qPos, qText = append(qIDs, dto.ID), append(qPos, int32(i)), append(qText, dto.Text)
		for j, o := range q.Options {
			od := adminOptionDTO{ID: uuid.New(), Text: strings.TrimSpace(o.Text), IsCorrect: o.IsCorrect}
			dto.Options = append(dto.Options, od)
			oIDs, oQIDs, oPos = append(oIDs, od.ID), append(oQIDs, dto.ID), append(oPos, int32(j))
			oText, oCorrect = append(oText, od.Text), append(oCorrect, od.IsCorrect)
		}
		dto.Multiple = correctCount(dto.Options) > 1
		out = append(out, dto)
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO habit_task_questions (id, task_id, position, text)
		 SELECT u.id, $2, u.pos, u.text FROM unnest($1::uuid[], $3::int[], $4::text[]) AS u(id, pos, text)`,
		qIDs, taskID, qPos, qText); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO habit_task_question_options (id, question_id, position, text, is_correct)
		 SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::int[], $4::text[], $5::bool[])`,
		oIDs, oQIDs, oPos, oText, oCorrect); err != nil {
		return nil, err
	}
	return out, nil
}

// catalogTask reads an admin catalog task (not deleted, family_id NULL) with
// its questions; nil when there is none.
func catalogTask(ctx context.Context, q querier, id uuid.UUID) (*adminTaskDTO, error) {
	t := adminTaskDTO{ID: id}
	err := q.QueryRow(ctx,
		`SELECT category_id, title, note, xp_value, target_count, anim_icon FROM habit_tasks
		 WHERE id = $1 AND family_id IS NULL AND NOT is_deleted`, id).
		Scan(&t.CategoryID, &t.Title, &t.Note, &t.XPValue, &t.TargetCount, &t.AnimIcon)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	qs, err := loadQuestions(ctx, q, []uuid.UUID{id})
	if err != nil {
		return nil, err
	}
	t.Questions = qs[id]
	if t.Questions == nil {
		t.Questions = []adminQuestionDTO{}
	}
	return &t, nil
}

// getCatalogTask: GET /api/habits/tasks/{taskId}, admin only, with the answer key.
func (s *Service) getCatalogTask(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "taskId")
	if !ok {
		return
	}
	t, err := catalogTask(r.Context(), s.pool, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if t == nil {
		httpx.Status(w, http.StatusNotFound)
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}

// updateCatalogTask: PUT /api/habits/tasks/{taskId}, admin only. Replaces the
// title, note, XP and every question.
func (s *Service) updateCatalogTask(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "taskId")
	if !ok {
		return
	}
	var in catalogTaskInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if msg := validateCatalogTask(in.Title, in.XPValue, in.Questions); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	target, icon, msg := validatePartsFields(in.TargetCount, in.AnimIcon)
	if msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	var out *adminTaskDTO
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		t := adminTaskDTO{ID: id, Title: strings.TrimSpace(in.Title), Note: in.note(), XPValue: in.XPValue,
			TargetCount: target, AnimIcon: icon}
		err := tx.QueryRow(ctx,
			`UPDATE habit_tasks SET title = $2, note = $3, xp_value = $4, target_count = $5, anim_icon = $6
			 WHERE id = $1 AND family_id IS NULL AND NOT is_deleted
			 RETURNING category_id`, id, t.Title, t.Note, t.XPValue, t.TargetCount, t.AnimIcon).Scan(&t.CategoryID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if t.Questions, err = saveQuestions(ctx, tx, id, in.Questions); err != nil {
			return err
		}
		out = &t
		return nil
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if out == nil {
		httpx.Status(w, http.StatusNotFound)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}
