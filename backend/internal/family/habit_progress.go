package family

import (
	"fmt"
	"net/http"

	"github.com/google/uuid"

	"simart/internal/platform/dates"
	"simart/internal/platform/httpx"
)

// Habits done in parts: a task with target_count > 1 (the water habit fills
// over 8 taps) is completed through POST .../progress, one part per tap;
// partial counts live in habit_progress per child per day. XP is paid once,
// when the count reaches the target, through the same completion write (and
// answer check) as POST .../completions.

const (
	minTargetCount = 1
	maxTargetCount = 20
)

// animIcons are the animated icons a catalog task may use; any other task has
// none and the frontend animates its category icon.
var animIcons = map[string]bool{
	"droplet": true, "tooth": true, "apple": true, "run": true,
	"backpack": true, "moon": true, "toybox": true, "screen": true,
	// learning and social (migration 0006)
	"book": true, "clock": true, "checklist": true, "magnifier": true,
	"speech": true, "question": true, "puzzle": true, "bulb": true,
	"heart": true, "hands": true, "gift": true, "ball": true,
	"palette": true, "leaf": true, "dice": true,
}

// validatePartsFields checks the admin's optional targetCount (default 1) and
// animIcon (null/"" = none). It returns the values to store, or an
// Azerbaijani message.
func validatePartsFields(target *int, icon *string) (int, *string, string) {
	n := minTargetCount
	if target != nil {
		n = *target
	}
	if n < minTargetCount || n > maxTargetCount {
		return 0, nil, fmt.Sprintf("Hissə sayı %d ilə %d arasında olmalıdır.", minTargetCount, maxTargetCount)
	}
	if icon == nil || *icon == "" {
		return n, nil, ""
	}
	if !animIcons[*icon] {
		return 0, nil, "Naməlum ikon."
	}
	return n, icon, ""
}

// progressAction is what a step does besides storing the new count.
type progressAction int

const (
	progressStore      progressAction = iota // only store the count
	progressComplete                         // write the completion + XP (idempotent)
	progressUncomplete                       // remove the completion + its XP
)

// nextProgress applies one tap (step +1 or -1). count is the stored partial
// count; a completed task counts as full whatever is stored.
func nextProgress(count, target int, completed bool, step int) (int, progressAction) {
	if completed {
		count = target
	}
	if step > 0 {
		if completed || count+1 >= target {
			return target, progressComplete
		}
		return count + 1, progressStore
	}
	next := max(min(count, target)-1, 0)
	if completed {
		return next, progressUncomplete
	}
	return next, progressStore
}

type habitProgressResultDTO struct {
	Count       int                       `json:"count"`
	TargetCount int                       `json:"targetCount"`
	Completed   bool                      `json:"completed"`
	Completion  *habitCompletionResultDTO `json:"completion,omitempty"`
}

type progressBody struct {
	TaskID  uuid.UUID     `json:"taskId"`
	LogDate dates.Date    `json:"logDate"`
	Step    int           `json:"step"`
	Answers []answerInput `json:"answers"`
}

// stepHabitProgress: POST /api/habits/children/{childId}/progress — one part
// more (step 1) or less (step -1). Two database round trips (see
// habit_tx.go): begin + the child's lock + every read, then the writes +
// commit. Parallel taps queue on the lock and are counted one after another.
func (s *Service) stepHabitProgress(w http.ResponseWriter, r *http.Request) {
	childID, caller, ok := childPath(w, r)
	if !ok {
		return
	}
	var body progressBody
	msg := ""
	switch {
	case !decodeQuiet(w, r, &body):
		msg = "Invalid JSON body."
	case body.LogDate.IsZero():
		msg = "logDate is required."
	case body.Step != 1 && body.Step != -1:
		msg = "step must be 1 or -1."
	}
	if msg != "" {
		// Ownership answers first, exactly as before.
		if _, ok := s.ownedChildID(w, r, childID); ok {
			httpx.Error(w, http.StatusBadRequest, msg)
		}
		return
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
	next, action := nextProgress(st.count, st.task.TargetCount, st.completionID != nil, body.Step)
	out := habitProgressResultDTO{Count: next, TargetCount: st.task.TargetCount}
	var writes []queuedStatement
	switch action {
	case progressComplete:
		result, w2, err := st.planCompletion(childID, body.LogDate, body.Answers)
		if err != nil {
			tx.rollback(ctx)
			writeWrongAnswers(w, err)
			return
		}
		writes = w2
		out.Completed, out.Completion = true, &result
	case progressUncomplete:
		writes = st.removeCompletion()
	}
	writes = append(writes, progressWrite(childID, st.task.ID, body.LogDate, next))
	if err := tx.commit(ctx, writes); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

type habitProgressDTO struct {
	TaskID      uuid.UUID `json:"taskId"`
	Count       int       `json:"count"`
	TargetCount int       `json:"targetCount"`
}

// habitProgress: GET /api/habits/children/{childId}/progress?date= — the
// day's tasks with count > 0; a completed task shows count = targetCount.
// (logDate is accepted too, like the completions read.) One query, the
// ownership check included.
func (s *Service) habitProgress(w http.ResponseWriter, r *http.Request) {
	childID, caller, ok := childPath(w, r)
	if !ok {
		return
	}
	name := "date"
	if r.URL.Query().Get("date") == "" && r.URL.Query().Get("logDate") != "" {
		name = "logDate"
	}
	day, ok := s.ownedQueryDate(w, r, childID, name)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT c.family_id, x.task_id, x.target_count, x.count
		 FROM children c
		 LEFT JOIN LATERAL (
		     SELECT t.id AS task_id, t.target_count,
		            CASE WHEN g.done THEN t.target_count ELSE g.cnt END AS count
		     FROM (
		         SELECT task_id, bool_or(done) AS done, max(cnt) AS cnt FROM (
		             SELECT task_id, false AS done, count AS cnt FROM habit_progress
		             WHERE child_id = $1 AND log_date = $2 AND count > 0
		             UNION ALL
		             SELECT task_id, true, 0 FROM habit_completions WHERE child_id = $1 AND log_date = $2
		         ) u GROUP BY task_id
		     ) g JOIN habit_tasks t ON t.id = g.task_id AND NOT t.is_deleted
		 ) x ON true
		 WHERE c.id = $1 AND NOT c.is_deleted
		 ORDER BY x.task_id`, childID, day.Time)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	var family *uuid.UUID
	out := []habitProgressDTO{}
	for rows.Next() {
		var f uuid.UUID
		var taskID *uuid.UUID
		var target, count *int
		if err := rows.Scan(&f, &taskID, &target, &count); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		family = &f
		if taskID != nil {
			out = append(out, habitProgressDTO{TaskID: *taskID, TargetCount: *target, Count: *count})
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
