package family

import (
	"net/http"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// familyTaskDTO is one of a family's own (parent-created) habits, as listed
// for the parent in Settings.
type familyTaskDTO struct {
	ID            uuid.UUID   `json:"id"`
	CategoryID    uuid.UUID   `json:"categoryId"`
	CategoryTitle string      `json:"categoryTitle"`
	Title         string      `json:"title"`
	Note          *string     `json:"note"`
	XPValue       int         `json:"xpValue"`
	ChildIDs      []uuid.UUID `json:"childIds"`
}

// parentOfFamily: the caller is a parent (family token) of familyID. A child
// token or another family's parent gets an empty 403.
func parentOfFamily(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	familyID, ok := httpx.PathUUID(w, r, "familyId")
	if !ok {
		return uuid.Nil, false
	}
	if caller, ok := auth.FamilyID(r); !ok || caller != familyID {
		httpx.Status(w, http.StatusForbidden)
		return uuid.Nil, false
	}
	return familyID, true
}

// familyTasks lists the family's non-deleted custom habits (parent only),
// sorted by category title, then task title.
func (s *Service) familyTasks(w http.ResponseWriter, r *http.Request) {
	familyID, ok := parentOfFamily(w, r)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT t.id, t.category_id, c.title, t.title, t.note, t.xp_value,
		        COALESCE(array_agg(a.child_id) FILTER (WHERE a.child_id IS NOT NULL), '{}')
		 FROM habit_tasks t
		 JOIN habit_categories c ON c.id = t.category_id
		 LEFT JOIN habit_task_assignments a ON a.task_id = t.id
		 WHERE t.family_id = $1 AND NOT t.is_deleted
		 GROUP BY t.id, c.title
		 ORDER BY c.title, t.title, t.id`, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	defer rows.Close()
	out := []familyTaskDTO{}
	for rows.Next() {
		var t familyTaskDTO
		if err := rows.Scan(&t.ID, &t.CategoryID, &t.CategoryTitle, &t.Title, &t.Note, &t.XPValue, &t.ChildIDs); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// deleteFamilyTask soft-deletes one of the family's own habits (parent only).
// Past completions, progress and XP stay; the task disappears from the
// categories, completions and progress reads, and its slot in the
// 5-per-family limit is freed. A catalog task, another family's task or an
// already-deleted one is 404. deleted_by stays NULL: it is a foreign key to
// admins (from the .NET schema), so a parent's id can't go there.
func (s *Service) deleteFamilyTask(w http.ResponseWriter, r *http.Request) {
	familyID, ok := parentOfFamily(w, r)
	if !ok {
		return
	}
	taskID, ok := httpx.PathUUID(w, r, "taskId")
	if !ok {
		return
	}
	tag, err := s.pool.Exec(r.Context(),
		`UPDATE habit_tasks SET is_deleted = true, deleted_at = now()
		 WHERE id = $1 AND family_id = $2 AND NOT is_deleted`, taskID, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "Vərdiş tapılmadı.")
		return
	}
	httpx.NoContent(w)
}
