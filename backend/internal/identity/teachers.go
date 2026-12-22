package identity

import (
	"context"
	"embed"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/password"
)

// Migrations holds the SQL migrations for the tables identity added after the
// .NET era (teachers, guide_progress). Applied at startup by migrate.Apply.
//
//go:embed migrations/*.sql
var Migrations embed.FS

// minTeacherPassword is longer than a parent's 6: a teacher reaches many
// children's results.
const minTeacherPassword = 8

// teacherDTO is one row of the admin's teacher list. CreatedAt is the signup
// (or admin-create) date. Status is "pending", "active" or "rejected" (see
// teacher_signup.go); deactivation is separate (DeletedAt).
type teacherDTO struct {
	TeacherID  uuid.UUID  `json:"teacherId"`
	FullName   string     `json:"fullName"`
	Email      string     `json:"email"`
	School     *string    `json:"school"`
	Status     string     `json:"status"`
	CreatedAt  time.Time  `json:"createdAt"`
	ReviewedAt *time.Time `json:"reviewedAt"`
	DeletedAt  *time.Time `json:"deactivatedAt,omitempty"`
}

type teacherAccountDTO struct {
	TeacherID uuid.UUID `json:"teacherId"`
	FullName  string    `json:"fullName"`
	Email     string    `json:"email"`
	Token     string    `json:"token"`
}

// ---------------------------------------------------------------- teacher login and own password

// teacherLogin: deactivated teachers fail like a wrong password. A pending or
// rejected account gets 403 with a code, but only after the password matched,
// so a wrong password never tells whether the email exists.
func (s *Service) teacherLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, "E-poçt və şifrə tələb olunur.")
		return
	}
	t, status, err := s.store.teacherLoginRow(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	verified := t != nil && password.Verify(t.PasswordHash, body.Password)
	if code, msg, ok := teacherLoginOutcome(t != nil, verified, status); !ok {
		if code == http.StatusUnauthorized {
			httpx.Error(w, code, msg)
		} else {
			codedError(w, code, msg, statusErrorCode(status))
		}
		return
	}
	token, err := s.tokens.IssueTeacher(t.ID, t.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, teacherAccountDTO{TeacherID: t.ID, FullName: t.Name, Email: t.Email, Token: token})
}

func (s *Service) teacherChangePassword(w http.ResponseWriter, r *http.Request) {
	teacherID, ok := auth.TeacherID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var body struct{ CurrentPassword, NewPassword string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if msg := teacherPasswordProblem(body.NewPassword); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	t, err := s.store.teacherByID(ctx, teacherID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if t == nil {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	if !password.Verify(t.PasswordHash, body.CurrentPassword) {
		httpx.Error(w, http.StatusBadRequest, "Cari şifrə yanlışdır.")
		return
	}
	if err := s.setTeacherPassword(ctx, teacherID, body.NewPassword); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------- admin: teacher accounts

func (s *Service) adminTeachers(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	q := r.URL.Query()
	status := q.Get("status")
	if status != "" && !validTeacherStatus(status) {
		httpx.Error(w, http.StatusBadRequest, "status 'pending', 'active' və ya 'rejected' olmalıdır.")
		return
	}
	list, err := s.store.teachers(r.Context(), q.Get("deactivated") == "true", status)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) adminCreateTeacher(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var body struct{ FullName, Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	email := normalizeEmail(body.Email)
	if msg := teacherAccountProblem(body.FullName, email, body.Password); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	hash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Admin-created teachers are active at once.
	t := teacherDTO{TeacherID: uuid.New(), FullName: strings.TrimSpace(body.FullName), Email: email,
		Status: teacherActive, CreatedAt: now()}
	created, err := s.store.insertTeacher(r.Context(), t, hash)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !created {
		httpx.Error(w, http.StatusConflict, "Bu e-poçtla müəllim artıq var.")
		return
	}
	httpx.Created(w, "/api/admin/teachers/"+t.TeacherID.String(), t)
}

func (s *Service) adminDeactivateTeacher(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	id, ok := httpx.PathUUID(w, r, "teacherId")
	if !ok {
		return
	}
	s.teacherStatusResult(w, r, func(ctx context.Context) (bool, error) {
		return s.store.setTeacherDeleted(ctx, id, true, &adminID)
	})
}

func (s *Service) adminReactivateTeacher(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "teacherId")
	if !ok {
		return
	}
	s.teacherStatusResult(w, r, func(ctx context.Context) (bool, error) {
		return s.store.setTeacherDeleted(ctx, id, false, nil)
	})
}

func (s *Service) teacherStatusResult(w http.ResponseWriter, r *http.Request, change func(context.Context) (bool, error)) {
	changed, err := change(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !changed {
		httpx.Status(w, http.StatusNotFound)
		return
	}
	httpx.NoContent(w)
}

func (s *Service) adminResetTeacherPassword(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "teacherId")
	if !ok {
		return
	}
	var body struct{ Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if msg := teacherPasswordProblem(body.Password); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	t, err := s.store.teacherByID(ctx, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if t == nil {
		httpx.Status(w, http.StatusNotFound)
		return
	}
	if err := s.setTeacherPassword(ctx, id, body.Password); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func teacherPasswordProblem(p string) string {
	if len([]rune(p)) < minTeacherPassword {
		return "Şifrə ən azı 8 simvol olmalıdır."
	}
	return ""
}

func (s *Service) setTeacherPassword(ctx context.Context, id uuid.UUID, plain string) error {
	hash, err := password.Hash(plain)
	if err != nil {
		return err
	}
	_, err = s.store.pool.Exec(ctx, `UPDATE teachers SET password_hash = $2 WHERE id = $1`, id, hash)
	return err
}

// ---------------------------------------------------------------- store

func (s *store) teacherByID(ctx context.Context, id uuid.UUID) (*account, error) {
	return scanAccount(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash FROM teachers WHERE id = $1 AND NOT is_deleted`, id))
}

// teacherLoginRow is the active-or-not row for login, with its status.
// Deactivated teachers aren't found (they fail like a wrong password).
// teacherForReset finds a non-deactivated teacher of any status by email,
// case-insensitively (forgot-password).
func (s *store) teacherForReset(ctx context.Context, email string) (*account, error) {
	return scanAccount(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash FROM teachers
		 WHERE lower(email) = $1 AND NOT is_deleted ORDER BY created_at LIMIT 1`, email))
}

func (s *store) teacherLoginRow(ctx context.Context, email string) (*account, string, error) {
	var a account
	var status string
	err := s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash, status FROM teachers WHERE email = $1 AND NOT is_deleted`, email).
		Scan(&a.ID, &a.Name, &a.Email, &a.PasswordHash, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", nil
	}
	if err != nil {
		return nil, "", err
	}
	return &a, status, nil
}

// teachers lists active (not deactivated) or deactivated teachers, of every
// status unless status is set.
func (s *store) teachers(ctx context.Context, deactivated bool, status string) ([]teacherDTO, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, full_name, email, school, status, created_at, reviewed_at, deleted_at FROM teachers
		 WHERE is_deleted = $1 AND ($2 = '' OR status = $2) ORDER BY full_name`, deactivated, status)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (teacherDTO, error) {
		var t teacherDTO
		err := row.Scan(&t.TeacherID, &t.FullName, &t.Email, &t.School, &t.Status, &t.CreatedAt, &t.ReviewedAt, &t.DeletedAt)
		return t, err
	})
	if list == nil {
		list = []teacherDTO{}
	}
	return list, err
}

// insertTeacher reports false when the email is already taken.
func (s *store) insertTeacher(ctx context.Context, t teacherDTO, hash string) (bool, error) {
	tag, err := s.pool.Exec(ctx,
		`INSERT INTO teachers (id, full_name, email, password_hash, created_at, status, school)
		 VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (email) DO NOTHING`,
		t.TeacherID, t.FullName, t.Email, hash, t.CreatedAt, t.Status, t.School)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// setTeacherDeleted reports false when there is no teacher in the opposite
// state (unknown id, or already deactivated / already active).
func (s *store) setTeacherDeleted(ctx context.Context, id uuid.UUID, deleted bool, by *uuid.UUID) (bool, error) {
	var deletedAt *time.Time
	if deleted {
		t := now()
		deletedAt = &t
	}
	tag, err := s.pool.Exec(ctx,
		`UPDATE teachers SET is_deleted = $2, deleted_at = $3, deleted_by = $4
		 WHERE id = $1 AND is_deleted = NOT $2`, id, deleted, deletedAt, by)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}
