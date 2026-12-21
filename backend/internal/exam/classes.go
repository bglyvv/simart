package exam

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

type classDTO struct {
	ID          uuid.UUID   `json:"id"`
	Name        string      `json:"name"`
	JoinCode    string      `json:"joinCode"`
	CreatedAt   time.Time   `json:"createdAt"`
	MemberCount int         `json:"memberCount"`
	Members     []memberDTO `json:"members,omitempty"`
}

type memberDTO struct {
	ChildID uuid.UUID `json:"childId"`
	Name    string    `json:"name"`
	Age     *int      `json:"age"`
	// School is the child's school as entered at signup (children.school).
	School   *string   `json:"school"`
	JoinedAt time.Time `json:"joinedAt"`
}

// childClassDTO is a class as a parent sees it (no join code).
type childClassDTO struct {
	ID          uuid.UUID `json:"id"`
	Name        string    `json:"name"`
	TeacherName string    `json:"teacherName"`
	JoinedAt    time.Time `json:"joinedAt"`
}

const maxClassNameRunes = 80

func validClassName(name string) (string, bool) {
	name = strings.TrimSpace(name)
	return name, name != "" && runes(name) <= maxClassNameRunes
}

// ownedClass loads {classId} for its teacher: 404 missing, 403 not theirs.
func (s *Service) ownedClass(w http.ResponseWriter, r *http.Request) (*classDTO, bool) {
	teacherID, ok := teacherOf(w, r)
	if !ok {
		return nil, false
	}
	id, ok := httpx.PathUUID(w, r, "classId")
	if !ok {
		return nil, false
	}
	var c classDTO
	var classTeacher uuid.UUID
	err := s.pool.QueryRow(r.Context(),
		`SELECT id, name, join_code, created_at, teacher_id,
		        (SELECT count(*) FROM class_members m WHERE m.class_id = classes.id)
		 FROM classes WHERE id = $1 AND NOT is_deleted`, id).
		Scan(&c.ID, &c.Name, &c.JoinCode, &c.CreatedAt, &classTeacher, &c.MemberCount)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "Sinif tapılmadı.")
		return nil, false
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if classTeacher != teacherID {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	return &c, true
}

func (s *Service) listClasses(w http.ResponseWriter, r *http.Request) {
	teacherID, ok := teacherOf(w, r)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT id, name, join_code, created_at, (SELECT count(*) FROM class_members m WHERE m.class_id = classes.id)
		 FROM classes WHERE teacher_id = $1 AND NOT is_deleted ORDER BY name`, teacherID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (classDTO, error) {
		var c classDTO
		err := row.Scan(&c.ID, &c.Name, &c.JoinCode, &c.CreatedAt, &c.MemberCount)
		return c, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if list == nil {
		list = []classDTO{}
	}
	httpx.JSON(w, http.StatusOK, list)
}

// isUniqueViolation reports a duplicate key (a join-code collision).
func isUniqueViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}

// withFreshCode retries an insert/update that sets a join code until the code
// is unique (collisions are astronomically rare; 5 tries is plenty).
func withFreshCode(ctx context.Context, write func(code string) error) (string, error) {
	var err error
	for range 5 {
		code := newJoinCode()
		if err = write(code); err == nil {
			return code, nil
		}
		if !isUniqueViolation(err) {
			return "", err
		}
	}
	return "", err
}

func (s *Service) createClass(w http.ResponseWriter, r *http.Request) {
	teacherID, ok := teacherOf(w, r)
	if !ok {
		return
	}
	var body struct{ Name string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	name, valid := validClassName(body.Name)
	if !valid {
		httpx.Error(w, http.StatusBadRequest, "Sinfin adı tələb olunur (ən çox 80 simvol).")
		return
	}
	ctx := r.Context()
	c := classDTO{ID: uuid.New(), Name: name, CreatedAt: now(), Members: nil}
	code, err := withFreshCode(ctx, func(code string) error {
		_, err := s.pool.Exec(ctx,
			`INSERT INTO classes (id, teacher_id, name, join_code, created_at) VALUES ($1, $2, $3, $4, $5)`,
			c.ID, teacherID, c.Name, code, c.CreatedAt)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	c.JoinCode = code
	httpx.Created(w, "/api/classes/"+c.ID.String(), c)
}

// getClass returns the class with its roster: first name and age only.
func (s *Service) getClass(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedClass(w, r)
	if !ok {
		return
	}
	rows, err := s.pool.Query(r.Context(),
		`SELECT m.child_id, ch.name, ch.date_of_birth, ch.school, m.joined_at
		 FROM class_members m JOIN children ch ON ch.id = m.child_id AND NOT ch.is_deleted
		 WHERE m.class_id = $1 ORDER BY ch.name`, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	c.Members, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (memberDTO, error) {
		var m memberDTO
		var dob *time.Time
		err := row.Scan(&m.ChildID, &m.Name, &dob, &m.School, &m.JoinedAt)
		m.Name = firstName(m.Name)
		if dob != nil {
			a := ageOn(*dob, now())
			m.Age = &a
		}
		return m, err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if c.Members == nil {
		c.Members = []memberDTO{}
	}
	c.MemberCount = len(c.Members)
	httpx.JSON(w, http.StatusOK, c)
}

func (s *Service) renameClass(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedClass(w, r)
	if !ok {
		return
	}
	var body struct{ Name string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	name, valid := validClassName(body.Name)
	if !valid {
		httpx.Error(w, http.StatusBadRequest, "Sinfin adı tələb olunur (ən çox 80 simvol).")
		return
	}
	if _, err := s.pool.Exec(r.Context(), `UPDATE classes SET name = $2 WHERE id = $1`, c.ID, name); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	c.Name = name
	httpx.JSON(w, http.StatusOK, c)
}

// deleteClass soft-deletes the class: its assignments stop showing to children
// who haven't started them; started attempts and results stay.
func (s *Service) deleteClass(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedClass(w, r)
	if !ok {
		return
	}
	if _, err := s.pool.Exec(r.Context(),
		`UPDATE classes SET is_deleted = true, deleted_at = $2 WHERE id = $1`, c.ID, now()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// regenerateCode replaces the join code (an old code stops working; members stay).
func (s *Service) regenerateCode(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedClass(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	code, err := withFreshCode(ctx, func(code string) error {
		_, err := s.pool.Exec(ctx, `UPDATE classes SET join_code = $2 WHERE id = $1`, c.ID, code)
		return err
	})
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	c.JoinCode = code
	httpx.JSON(w, http.StatusOK, c)
}

func (s *Service) removeMember(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedClass(w, r)
	if !ok {
		return
	}
	childID, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return
	}
	tag, err := s.pool.Exec(r.Context(), `DELETE FROM class_members WHERE class_id = $1 AND child_id = $2`, c.ID, childID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "Uşaq bu sinifdə deyil.")
		return
	}
	httpx.NoContent(w)
}

// ------------------------------------------- family side (parent or child token)

func (s *Service) joinClass(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code    string    `json:"code"`
		ChildID uuid.UUID `json:"childId"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	// A child account may leave childId out: it joins for itself.
	if self, isChild := auth.ChildID(r); isChild && body.ChildID == uuid.Nil {
		body.ChildID = self
	}
	child, ok := s.ownedChild(w, r, body.ChildID)
	if !ok {
		return
	}
	ctx := r.Context()
	code := normalizeCode(body.Code)
	var classID uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT id FROM classes WHERE join_code = $1 AND NOT is_deleted`, code).Scan(&classID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "Bu kodla sinif tapılmadı.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO class_members (class_id, child_id, joined_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
		classID, child.ID, now()); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	list, err := s.classesOfChild(ctx, child.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for _, c := range list {
		if c.ID == classID {
			httpx.JSON(w, http.StatusOK, c)
			return
		}
	}
	httpx.Internal(w, r, errors.New("joined class not listed"))
}

func (s *Service) childClasses(w http.ResponseWriter, r *http.Request) {
	child, ok := s.ownedChildPath(w, r)
	if !ok {
		return
	}
	list, err := s.classesOfChild(r.Context(), child.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) classesOfChild(ctx context.Context, childID uuid.UUID) ([]childClassDTO, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT c.id, c.name, coalesce(t.full_name, ''), m.joined_at
		 FROM class_members m
		 JOIN classes c ON c.id = m.class_id AND NOT c.is_deleted
		 LEFT JOIN teachers t ON t.id = c.teacher_id
		 WHERE m.child_id = $1 ORDER BY c.name`, childID)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (childClassDTO, error) {
		var c childClassDTO
		err := row.Scan(&c.ID, &c.Name, &c.TeacherName, &c.JoinedAt)
		return c, err
	})
	if list == nil {
		list = []childClassDTO{}
	}
	return list, err
}

func (s *Service) leaveClass(w http.ResponseWriter, r *http.Request) {
	child, ok := s.ownedChildPath(w, r)
	if !ok {
		return
	}
	classID, ok := httpx.PathUUID(w, r, "classId")
	if !ok {
		return
	}
	tag, err := s.pool.Exec(r.Context(), `DELETE FROM class_members WHERE class_id = $1 AND child_id = $2`, classID, child.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "Uşaq bu sinifdə deyil.")
		return
	}
	httpx.NoContent(w)
}
