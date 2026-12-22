package family

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
	"simart/internal/platform/dates"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

// Family-created habits are capped; the admin catalog is not.
const (
	maxFamilyTasks   = 5
	maxFamilyTaskXP  = 10
	maxStreakBonusXP = 5
)

// streakBonus: +1 XP per extra consecutive day the same task was done, capped
// at 5. A first (non-consecutive) completion earns no bonus.
func streakBonus(streakDays int) int { return min(max(streakDays-1, 0), maxStreakBonusXP) }

type habitTaskDTO struct {
	ID         uuid.UUID `json:"id"`
	CategoryID uuid.UUID `json:"categoryId"`
	Title      string    `json:"title"`
	Note       *string   `json:"note"`
	XPValue    int       `json:"xpValue"`
	IsCustom   bool      `json:"isCustom"`
	// TargetCount > 1: done in parts (see habit_progress.go); AnimIcon is one
	// of animIcons or null.
	TargetCount int     `json:"targetCount"`
	AnimIcon    *string `json:"animIcon"`
	// Questions never carry correctness here (see habit_questions.go); always
	// an array, empty for a task without questions (every family task).
	Questions []habitQuestionDTO `json:"questions"`
}

type habitCategoryDTO struct {
	ID    uuid.UUID      `json:"id"`
	Key   string         `json:"key"`
	Title string         `json:"title"`
	Icon  string         `json:"icon"`
	Tasks []habitTaskDTO `json:"tasks"`
}

type habitCompletionDTO struct {
	ID        uuid.UUID  `json:"id"`
	ChildID   uuid.UUID  `json:"childId"`
	TaskID    uuid.UUID  `json:"taskId"`
	LogDate   dates.Date `json:"logDate"`
	XPAwarded *int       `json:"xpAwarded"`
}

type habitCompletionResultDTO struct {
	ID         uuid.UUID  `json:"id"`
	ChildID    uuid.UUID  `json:"childId"`
	TaskID     uuid.UUID  `json:"taskId"`
	LogDate    dates.Date `json:"logDate"`
	XPAwarded  int        `json:"xpAwarded"`
	BaseXP     int        `json:"baseXp"`
	BonusXP    int        `json:"bonusXp"`
	StreakDays int        `json:"streakDays"`
}

type streakDayDTO struct {
	Date  dates.Date `json:"date"`
	State string     `json:"state"`
}

type streakDTO struct {
	ConsecutiveDays int            `json:"consecutiveDays"`
	Week            []streakDayDTO `json:"week"`
}

// ---------------------------------------------------------------- catalog

// habitCategories is open (the admin's catalog view), but a familyId must be
// the caller's own; with it, the family's own tasks are included too, and with
// childId only the custom tasks assigned to that child (or to nobody in particular).
// A child token may pass its own current familyId; its childId is always itself.
func (s *Service) habitCategories(w http.ResponseWriter, r *http.Request) {
	familyID, ok := optionalUUID(w, r, "familyId")
	if !ok {
		return
	}
	childID, ok := optionalUUID(w, r, "childId")
	if !ok {
		return
	}
	if childToken, isChild := auth.ChildID(r); isChild {
		// A child account sees its own custom tasks: childId (if given) must
		// be itself, and familyId its current family (read now, since
		// linking moves a child between families).
		if childID != nil && *childID != childToken {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		childID = &childToken
		if familyID != nil {
			c, err := s.childByID(r.Context(), childToken)
			if err != nil {
				httpx.Internal(w, r, err)
				return
			}
			if c == nil || c.FamilyID != *familyID {
				httpx.Status(w, http.StatusForbidden)
				return
			}
		}
	} else if familyID != nil {
		if caller, ok := auth.FamilyID(r); !ok || caller != *familyID {
			httpx.Status(w, http.StatusForbidden)
			return
		}
	}
	// One round trip: categories, tasks and every catalog task's questions.
	b := &pgx.Batch{}
	b.Queue(`SELECT id, key, title, icon FROM habit_categories WHERE NOT is_deleted ORDER BY title`)
	b.Queue(`SELECT t.id, t.category_id, t.title, t.note, t.xp_value, t.target_count, t.anim_icon, t.family_id,
		        COALESCE(array_agg(a.child_id) FILTER (WHERE a.child_id IS NOT NULL), '{}')
		 FROM habit_tasks t LEFT JOIN habit_task_assignments a ON a.task_id = t.id
		 WHERE NOT t.is_deleted AND (t.family_id IS NULL OR t.family_id = $1)
		 GROUP BY t.id`, familyID)
	b.Queue(catalogQuestionsSQL)
	br := s.pool.SendBatch(r.Context(), b)
	defer br.Close()

	rows, err := br.Query()
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	cats := []habitCategoryDTO{}
	index := map[uuid.UUID]int{}
	for rows.Next() {
		c := habitCategoryDTO{Tasks: []habitTaskDTO{}}
		if err := rows.Scan(&c.ID, &c.Key, &c.Title, &c.Icon); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		index[c.ID] = len(cats)
		cats = append(cats, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}

	rows, err = br.Query()
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	var tasks []habitTaskDTO
	for rows.Next() {
		t := habitTaskDTO{Questions: []habitQuestionDTO{}}
		var taskFamily *uuid.UUID
		var assigned []uuid.UUID
		if err := rows.Scan(&t.ID, &t.CategoryID, &t.Title, &t.Note, &t.XPValue, &t.TargetCount, &t.AnimIcon, &taskFamily, &assigned); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		t.IsCustom = taskFamily != nil
		if childID != nil && t.IsCustom && len(assigned) > 0 && !slices.Contains(assigned, *childID) {
			continue // a custom task assigned to other children only
		}
		tasks = append(tasks, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Only catalog tasks have questions.
	rows, err = br.Query()
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	questions, err := scanQuestions(rows)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for _, t := range tasks {
		if qs, ok := questions[t.ID]; ok && !t.IsCustom {
			t.Questions = publicQuestions(qs)
		}
		if i, ok := index[t.CategoryID]; ok {
			cats[i].Tasks = append(cats[i].Tasks, t)
		}
	}
	httpx.JSON(w, http.StatusOK, cats)
}

func requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	if !auth.IsAdmin(r) {
		httpx.Status(w, http.StatusForbidden)
		return false
	}
	return true
}

func (s *Service) createHabitCategory(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var body struct{ Key, Title, Icon string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	switch {
	case strings.TrimSpace(body.Key) == "":
		httpx.Error(w, http.StatusBadRequest, "key is required.")
		return
	case strings.TrimSpace(body.Title) == "":
		httpx.Error(w, http.StatusBadRequest, "Vərdişin başlığı tələb olunur.")
		return
	case strings.TrimSpace(body.Icon) == "":
		httpx.Error(w, http.StatusBadRequest, "icon is required.")
		return
	}
	c := habitCategoryDTO{ID: uuid.New(), Key: strings.TrimSpace(body.Key), Title: strings.TrimSpace(body.Title),
		Icon: strings.TrimSpace(body.Icon), Tasks: []habitTaskDTO{}}
	if _, err := s.pool.Exec(r.Context(),
		`INSERT INTO habit_categories (id, key, title, icon, is_deleted) VALUES ($1, $2, $3, $4, false)`,
		c.ID, c.Key, c.Title, c.Icon); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/habits/categories/"+c.ID.String(), c)
}

type taskInput struct {
	CategoryID uuid.UUID   `json:"categoryId"`
	Title      string      `json:"title"`
	Note       *string     `json:"note"`
	XPValue    int         `json:"xpValue"`
	ChildIDs   []uuid.UUID `json:"childIds"`
}

func (in taskInput) note() *string {
	if in.Note == nil {
		return nil
	}
	n := strings.TrimSpace(*in.Note)
	return &n
}

func (s *Service) categoryExists(ctx context.Context, id uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM habit_categories WHERE id = $1 AND NOT is_deleted)`, id).Scan(&ok)
	return ok, err
}

// addCatalogTask adds a task to the shared (admin) catalog.
func (s *Service) addCatalogTask(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	categoryID, ok := httpx.PathUUID(w, r, "categoryId")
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
	if exists, err := s.categoryExists(ctx, categoryID); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if !exists {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Habit category '%s' was not found.", categoryID))
		return
	}
	t := adminTaskDTO{ID: uuid.New(), CategoryID: categoryID, Title: strings.TrimSpace(in.Title), Note: in.note(), XPValue: in.XPValue,
		TargetCount: target, AnimIcon: icon}
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO habit_tasks (id, category_id, title, note, xp_value, target_count, anim_icon, family_id, is_deleted)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,false)`,
			t.ID, t.CategoryID, t.Title, t.Note, t.XPValue, t.TargetCount, t.AnimIcon); err != nil {
			return err
		}
		var err error
		t.Questions, err = saveQuestions(ctx, tx, t.ID, in.Questions)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, fmt.Sprintf("/api/habits/categories/%s/tasks/%s", categoryID, t.ID), t)
}

// addFamilyTask: a parent's own habit for chosen children, at most 5 per
// family and 10 XP each.
func (s *Service) addFamilyTask(w http.ResponseWriter, r *http.Request) {
	familyID, ok := httpx.PathUUID(w, r, "familyId")
	if !ok {
		return
	}
	if caller, ok := auth.FamilyID(r); !ok || caller != familyID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var in taskInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Title) == "" {
		httpx.Error(w, http.StatusBadRequest, "Vərdişin başlığı tələb olunur.")
		return
	}
	if in.XPValue <= 0 {
		httpx.Error(w, http.StatusBadRequest, "XP müsbət ədəd olmalıdır.")
		return
	}
	if in.XPValue > maxFamilyTaskXP {
		httpx.Error(w, http.StatusBadRequest,
			fmt.Sprintf("Ailənin vərdişi ən çox %d XP ola bilər.", maxFamilyTaskXP))
		return
	}
	ctx := r.Context()
	if exists, err := s.categoryExists(ctx, in.CategoryID); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if !exists {
		httpx.Error(w, http.StatusNotFound, "Kateqoriya tapılmadı.")
		return
	}
	var count int
	if err := s.pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM habit_tasks WHERE family_id = $1 AND NOT is_deleted`, familyID).Scan(&count); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if count >= maxFamilyTasks {
		httpx.Error(w, http.StatusConflict,
			fmt.Sprintf("Ailə ən çox %d fərdi vərdiş yarada bilər.", maxFamilyTasks))
		return
	}
	if len(in.ChildIDs) == 0 {
		httpx.Error(w, http.StatusBadRequest, "Ən azı bir uşaq seçilməlidir.")
		return
	}
	for _, id := range in.ChildIDs {
		if _, ok := s.ownedChildID(w, r, id); !ok {
			return
		}
	}
	t := habitTaskDTO{ID: uuid.New(), CategoryID: in.CategoryID, Title: strings.TrimSpace(in.Title), Note: in.note(),
		XPValue: in.XPValue, IsCustom: true, TargetCount: 1, Questions: []habitQuestionDTO{}}
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO habit_tasks (id, category_id, title, note, xp_value, family_id, is_deleted) VALUES ($1,$2,$3,$4,$5,$6,false)`,
			t.ID, t.CategoryID, t.Title, t.Note, t.XPValue, familyID); err != nil {
			return err
		}
		for _, childID := range uniqueIDs(in.ChildIDs) {
			if _, err := tx.Exec(ctx,
				`INSERT INTO habit_task_assignments (task_id, child_id) VALUES ($1, $2)`, t.ID, childID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, fmt.Sprintf("/api/habits/categories/%s/tasks/%s", in.CategoryID, t.ID), t)
}

func uniqueIDs(ids []uuid.UUID) []uuid.UUID {
	seen := map[uuid.UUID]bool{}
	var out []uuid.UUID
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// ---------------------------------------------------------------- completions

// writeCtx is the context for a habit write: it isn't cancelled when the
// client disconnects or reloads mid-request (a tap that reached the server is
// saved), but is bounded.
func writeCtx(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(r.Context()), 10*time.Second)
}

// completeHabit records a completion and pays XP (task XP + streak bonus);
// see planCompletion. A task done in parts (targetCount > 1) answers 409.
// Two round trips (habit_tx.go).
func (s *Service) completeHabit(w http.ResponseWriter, r *http.Request) {
	childID, caller, ok := childPath(w, r)
	if !ok {
		return
	}
	var body struct {
		TaskID  uuid.UUID     `json:"taskId"`
		LogDate dates.Date    `json:"logDate"`
		Answers []answerInput `json:"answers"`
	}
	if !decodeQuiet(w, r, &body) {
		if _, ok := s.ownedChildID(w, r, childID); ok {
			httpx.Error(w, http.StatusBadRequest, "Invalid JSON body.")
		}
		return
	}
	if body.LogDate.IsZero() {
		body.LogDate = dates.Date{Time: time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC)}
	}
	ctx, cancel := writeCtx(r)
	defer cancel()
	var st habitState
	tx, err := s.beginLocked(ctx, childID, st.queue(childID, body.TaskID, body.LogDate), st.scan)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !ownerOK(w, childID, st.childFamily, caller) {
		tx.rollback(ctx)
		return
	}
	if st.task == nil {
		tx.rollback(ctx)
		taskNotFound(w)
		return
	}
	if st.task.TargetCount > 1 {
		// Done in parts through POST .../progress, so parts can't be skipped.
		tx.rollback(ctx)
		httpx.Error(w, http.StatusConflict, "Bu vərdiş hissə-hissə tamamlanır.")
		return
	}
	result, writes, err := st.planCompletion(childID, body.LogDate, body.Answers)
	if err != nil {
		tx.rollback(ctx)
		writeWrongAnswers(w, err)
		return
	}
	if err := tx.commit(ctx, writes); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

// uncompleteHabit removes the completion, the XP it paid and the day's
// partial progress, in one round trip. Idempotent for a live task; an unknown
// or deleted task is 404 and nothing changes (its paid XP is kept).
func (s *Service) uncompleteHabit(w http.ResponseWriter, r *http.Request) {
	childID, caller, ok := childPath(w, r)
	if !ok {
		return
	}
	taskID, taskErr := uuid.Parse(r.PathValue("taskId"))
	rawDate := r.URL.Query().Get("logDate")
	logDate, dateErr := dates.Parse(rawDate)
	if taskErr != nil || rawDate == "" || dateErr != nil {
		// Ownership answers first, then the 404/400, as before.
		if _, ok := s.ownedChildID(w, r, childID); !ok {
			return
		}
		if _, ok := httpx.PathUUID(w, r, "taskId"); ok {
			queryDate(w, r, "logDate")
		}
		return
	}
	ctx, cancel := writeCtx(r)
	defer cancel()
	family, taskExists, err := s.uncompleteLocked(ctx, childID, caller, taskID, logDate)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !ownerOK(w, childID, family, caller) {
		return
	}
	if !taskExists {
		taskNotFound(w)
		return
	}
	httpx.NoContent(w)
}

// habitCompletions: one query, the ownership check included. Completions of a
// deleted task are left out (they stay in the table, and their XP stays paid).
func (s *Service) habitCompletions(w http.ResponseWriter, r *http.Request) {
	childID, caller, ok := childPath(w, r)
	if !ok {
		return
	}
	logDate, ok := s.ownedQueryDate(w, r, childID, "logDate")
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT c.family_id, hc.id, hc.task_id,
		        (SELECT x.amount FROM xp_transactions x WHERE x.source_type = $3 AND x.source_id = hc.id LIMIT 1)
		 FROM children c
		 LEFT JOIN habit_completions hc ON hc.child_id = c.id AND hc.log_date = $2
		      AND NOT EXISTS (SELECT 1 FROM habit_tasks t WHERE t.id = hc.task_id AND t.is_deleted)
		 WHERE c.id = $1 AND NOT c.is_deleted`, childID, logDate.Time, sourceHabit)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	var family *uuid.UUID
	out := []habitCompletionDTO{}
	for rows.Next() {
		var f uuid.UUID
		var id, taskID *uuid.UUID
		var paid *int
		if err := rows.Scan(&f, &id, &taskID, &paid); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		family = &f
		if id != nil {
			out = append(out, habitCompletionDTO{ID: *id, ChildID: childID, TaskID: *taskID, LogDate: logDate, XPAwarded: paid})
		}
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !ownerOK(w, childID, family, caller) {
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// habitStreak: consecutive days with any completion (today counts once it has
// one; otherwise the streak is still alive from yesterday), and this
// Monday-to-Sunday week's state per day. One query, ownership included.
func (s *Service) habitStreak(w http.ResponseWriter, r *http.Request) {
	childID, caller, ok := childPath(w, r)
	if !ok {
		return
	}
	today, ok := s.ownedQueryDate(w, r, childID, "today")
	if !ok {
		return
	}
	var family *uuid.UUID
	var days []time.Time
	err := s.pool.QueryRow(r.Context(),
		`SELECT c.family_id, ARRAY(SELECT DISTINCT log_date FROM habit_completions WHERE child_id = $1)
		 FROM (SELECT 1) AS one LEFT JOIN children c ON c.id = $1 AND NOT c.is_deleted`, childID).Scan(&family, &days)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !ownerOK(w, childID, family, caller) {
		return
	}
	done := map[string]bool{}
	for _, d := range days {
		done[dates.Of(d).String()] = true
	}
	httpx.JSON(w, http.StatusOK, computeStreak(today, done))
}

func computeStreak(today dates.Date, done map[string]bool) streakDTO {
	consecutive := 0
	cursor := today
	if !done[today.String()] {
		cursor = today.AddDays(-1)
	}
	for done[cursor.String()] {
		consecutive++
		cursor = cursor.AddDays(-1)
	}
	sinceMonday := (int(today.Weekday()) + 6) % 7
	monday := today.AddDays(-sinceMonday)
	week := make([]streakDayDTO, 7)
	for i := range week {
		d := monday.AddDays(i)
		state := "missed"
		switch {
		case d.Equal(today.Time):
			state = "today"
		case d.After(today.Time):
			state = "upcoming"
		case done[d.String()]:
			state = "done"
		}
		week[i] = streakDayDTO{Date: d, State: state}
	}
	return streakDTO{ConsecutiveDays: consecutive, Week: week}
}

// childXP is the authoritative XP total (the ledger sum).
func (s *Service) childXP(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	total, err := totalXP(r.Context(), s.pool, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"totalXp": total})
}
