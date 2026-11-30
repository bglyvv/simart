package family

import (
	"context"
	"errors"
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
func (s *Service) habitCategories(w http.ResponseWriter, r *http.Request) {
	familyID, ok := optionalUUID(w, r, "familyId")
	if !ok {
		return
	}
	childID, ok := optionalUUID(w, r, "childId")
	if !ok {
		return
	}
	if familyID != nil {
		if caller, ok := auth.FamilyID(r); !ok || caller != *familyID {
			httpx.Status(w, http.StatusForbidden)
			return
		}
	}
	ctx := r.Context()
	rows, err := s.pool.Query(ctx, `SELECT id, key, title, icon FROM habit_categories WHERE NOT is_deleted ORDER BY title`)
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

	rows, err = s.pool.Query(ctx,
		`SELECT t.id, t.category_id, t.title, t.note, t.xp_value, t.family_id,
		        COALESCE(array_agg(a.child_id) FILTER (WHERE a.child_id IS NOT NULL), '{}')
		 FROM habit_tasks t LEFT JOIN habit_task_assignments a ON a.task_id = t.id
		 WHERE NOT t.is_deleted AND (t.family_id IS NULL OR t.family_id = $1)
		 GROUP BY t.id`, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var t habitTaskDTO
		var taskFamily *uuid.UUID
		var assigned []uuid.UUID
		if err := rows.Scan(&t.ID, &t.CategoryID, &t.Title, &t.Note, &t.XPValue, &taskFamily, &assigned); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		t.IsCustom = taskFamily != nil
		if childID != nil && t.IsCustom && len(assigned) > 0 && !slices.Contains(assigned, *childID) {
			continue // a custom task assigned to other children only
		}
		if i, ok := index[t.CategoryID]; ok {
			cats[i].Tasks = append(cats[i].Tasks, t)
		}
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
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
		httpx.Error(w, http.StatusBadRequest, "title is required.")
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
	var in taskInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Title) == "" {
		httpx.Error(w, http.StatusBadRequest, "title is required.")
		return
	}
	if in.XPValue <= 0 {
		httpx.Error(w, http.StatusBadRequest, "xpValue must be a positive number.")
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
	t := habitTaskDTO{ID: uuid.New(), CategoryID: categoryID, Title: strings.TrimSpace(in.Title), Note: in.note(), XPValue: in.XPValue}
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO habit_tasks (id, category_id, title, note, xp_value, family_id, is_deleted) VALUES ($1,$2,$3,$4,$5,NULL,false)`,
		t.ID, t.CategoryID, t.Title, t.Note, t.XPValue); err != nil {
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
		httpx.Error(w, http.StatusBadRequest, "title is required.")
		return
	}
	if in.XPValue <= 0 {
		httpx.Error(w, http.StatusBadRequest, "xpValue must be a positive number.")
		return
	}
	if in.XPValue > maxFamilyTaskXP {
		httpx.Error(w, http.StatusBadRequest,
			fmt.Sprintf("XP value %d exceeds the maximum of %d for a family-created habit.", in.XPValue, maxFamilyTaskXP))
		return
	}
	ctx := r.Context()
	if exists, err := s.categoryExists(ctx, in.CategoryID); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if !exists {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Habit category '%s' was not found.", in.CategoryID))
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
			fmt.Sprintf("Family '%s' already has the maximum of %d custom habits.", familyID, maxFamilyTasks))
		return
	}
	if len(in.ChildIDs) == 0 {
		httpx.Error(w, http.StatusBadRequest, "At least one child must be selected.")
		return
	}
	for _, id := range in.ChildIDs {
		if _, ok := s.ownedChildID(w, r, id); !ok {
			return
		}
	}
	t := habitTaskDTO{ID: uuid.New(), CategoryID: in.CategoryID, Title: strings.TrimSpace(in.Title), Note: in.note(),
		XPValue: in.XPValue, IsCustom: true}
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

// streakDays counts consecutive days, ending on `upto`, on which the child
// completed this task.
func streakDays(ctx context.Context, q querier, childID, taskID uuid.UUID, upto dates.Date) (int, error) {
	rows, err := q.Query(ctx,
		`SELECT log_date FROM habit_completions
		 WHERE child_id = $1 AND task_id = $2 AND log_date <= $3 AND log_date >= $4`,
		childID, taskID, upto.Time, upto.AddDays(-(maxStreakBonusXP + 7)).Time)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	done := map[string]bool{}
	for rows.Next() {
		var d time.Time
		if err := rows.Scan(&d); err != nil {
			return 0, err
		}
		done[dates.Of(d).String()] = true
	}
	n := 0
	for cursor := upto; done[cursor.String()]; cursor = cursor.AddDays(-1) {
		n++
	}
	return n, rows.Err()
}

// completeHabit records a completion and pays XP (task XP + streak bonus).
// Idempotent: completing again the same day reports what was already paid.
func (s *Service) completeHabit(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	var body struct {
		TaskID  uuid.UUID  `json:"taskId"`
		LogDate dates.Date `json:"logDate"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.LogDate.IsZero() {
		body.LogDate = dates.Date{Time: time.Date(1, 1, 1, 0, 0, 0, 0, time.UTC)}
	}
	ctx := r.Context()
	var taskTitle string
	var taskXP int
	err := s.pool.QueryRow(ctx, `SELECT title, xp_value FROM habit_tasks WHERE id = $1 AND NOT is_deleted`, body.TaskID).
		Scan(&taskTitle, &taskXP)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Habit task '%s' was not found.", body.TaskID))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}

	var result habitCompletionResultDTO
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if err := lockChild(ctx, tx, c.ID); err != nil {
			return err
		}
		var existingID uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT id FROM habit_completions WHERE child_id = $1 AND task_id = $2 AND log_date = $3 LIMIT 1`,
			c.ID, body.TaskID, body.LogDate.Time).Scan(&existingID)
		switch {
		case err == nil:
			// Already done that day: report the XP already granted, recomputed
			// from the ledger exactly as .NET did.
			paid, err := xpBySource(ctx, tx, sourceHabit, []uuid.UUID{existingID})
			if err != nil {
				return err
			}
			days, err := streakDays(ctx, tx, c.ID, body.TaskID, body.LogDate)
			if err != nil {
				return err
			}
			bonus := streakBonus(days)
			total, ok := paid[existingID]
			if !ok {
				total = taskXP
			}
			result = habitCompletionResultDTO{ID: existingID, ChildID: c.ID, TaskID: body.TaskID, LogDate: body.LogDate,
				XPAwarded: total, BaseXP: total - bonus, BonusXP: bonus, StreakDays: days}
			return nil
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		}

		id := uuid.New()
		if _, err := tx.Exec(ctx,
			`INSERT INTO habit_completions (id, child_id, task_id, log_date, completed_at) VALUES ($1,$2,$3,$4,$5)`,
			id, c.ID, body.TaskID, body.LogDate.Time, now()); err != nil {
			return err
		}
		days, err := streakDays(ctx, tx, c.ID, body.TaskID, body.LogDate)
		if err != nil {
			return err
		}
		bonus := streakBonus(days)
		if err := addXP(ctx, tx, c.ID, taskXP+bonus, "Vərdiş: "+taskTitle, sourceHabit, id); err != nil {
			return err
		}
		result = habitCompletionResultDTO{ID: id, ChildID: c.ID, TaskID: body.TaskID, LogDate: body.LogDate,
			XPAwarded: taskXP + bonus, BaseXP: taskXP, BonusXP: bonus, StreakDays: days}
		return nil
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, result)
}

// uncompleteHabit removes the completion and the XP it paid. Idempotent.
func (s *Service) uncompleteHabit(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	taskID, ok := httpx.PathUUID(w, r, "taskId")
	if !ok {
		return
	}
	logDate, ok := queryDate(w, r, "logDate")
	if !ok {
		return
	}
	ctx := r.Context()
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var id uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT id FROM habit_completions WHERE child_id = $1 AND task_id = $2 AND log_date = $3 LIMIT 1`,
			c.ID, taskID, logDate.Time).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM xp_transactions WHERE source_type = $1 AND source_id = $2`, sourceHabit, id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM habit_completions WHERE id = $1`, id)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (s *Service) habitCompletions(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	logDate, ok := queryDate(w, r, "logDate")
	if !ok {
		return
	}
	ctx := r.Context()
	rows, err := s.pool.Query(ctx,
		`SELECT id, task_id FROM habit_completions WHERE child_id = $1 AND log_date = $2`, c.ID, logDate.Time)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := []habitCompletionDTO{}
	var ids []uuid.UUID
	for rows.Next() {
		d := habitCompletionDTO{ChildID: c.ID, LogDate: logDate}
		if err := rows.Scan(&d.ID, &d.TaskID); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, d)
		ids = append(ids, d.ID)
	}
	rows.Close()
	paid, err := xpBySource(ctx, s.pool, sourceHabit, ids)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for i := range out {
		if amount, ok := paid[out[i].ID]; ok {
			out[i].XPAwarded = &amount
		}
	}
	httpx.JSON(w, http.StatusOK, out)
}

// habitStreak: consecutive days with any completion (today counts once it has
// one; otherwise the streak is still alive from yesterday), and this
// Monday-to-Sunday week's state per day.
func (s *Service) habitStreak(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	today, ok := queryDate(w, r, "today")
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(), `SELECT DISTINCT log_date FROM habit_completions WHERE child_id = $1`, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	done := map[string]bool{}
	for rows.Next() {
		var d time.Time
		if err := rows.Scan(&d); err != nil {
			rows.Close()
			httpx.Internal(w, r, err)
			return
		}
		done[dates.Of(d).String()] = true
	}
	rows.Close()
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
