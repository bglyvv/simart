package identity

import (
	"context"
	"embed"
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

type teacherDTO struct {
	TeacherID uuid.UUID  `json:"teacherId"`
	FullName  string     `json:"fullName"`
	Email     string     `json:"email"`
	CreatedAt time.Time  `json:"createdAt"`
	DeletedAt *time.Time `json:"deactivatedAt,omitempty"`
}

type teacherAccountDTO struct {
	TeacherID uuid.UUID `json:"teacherId"`
	FullName  string    `json:"fullName"`
	Email     string    `json:"email"`
	Token     string    `json:"token"`
}

// ---------------------------------------------------------------- teacher login and own password

// teacherLogin: deactivated teachers fail like a wrong password.
func (s *Service) teacherLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, "E-poçt və şifrə tələb olunur.")
		return
	}
	t, err := s.store.teacherByEmail(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if t == nil || !password.Verify(t.PasswordHash, body.Password) {
		httpx.Error(w, http.StatusUnauthorized, "E-poçt və ya şifrə yanlışdır.")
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
	list, err := s.store.teachers(r.Context(), r.URL.Query().Get("deactivated") == "true")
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
	switch {
	case blank(body.FullName) || len([]rune(strings.TrimSpace(body.FullName))) > 100:
		httpx.Error(w, http.StatusBadRequest, "Ad Soyad tələb olunur (ən çox 100 simvol).")
		return
	case !strings.Contains(email, "@") || len(email) > 200:
		httpx.Error(w, http.StatusBadRequest, "Düzgün e-poçt daxil edin.")
		return
	}
	if msg := teacherPasswordProblem(body.Password); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	hash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	t := teacherDTO{TeacherID: uuid.New(), FullName: strings.TrimSpace(body.FullName), Email: email, CreatedAt: now()}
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

func (s *store) teacherByEmail(ctx context.Context, email string) (*account, error) {
	return scanAccount(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash FROM teachers WHERE email = $1 AND NOT is_deleted`, email))
}

func (s *store) teacherByID(ctx context.Context, id uuid.UUID) (*account, error) {
	return scanAccount(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash FROM teachers WHERE id = $1 AND NOT is_deleted`, id))
}

func (s *store) teachers(ctx context.Context, deactivated bool) ([]teacherDTO, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, full_name, email, created_at, deleted_at FROM teachers
		 WHERE is_deleted = $1 ORDER BY full_name`, deactivated)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (teacherDTO, error) {
		var t teacherDTO
		err := row.Scan(&t.TeacherID, &t.FullName, &t.Email, &t.CreatedAt, &t.DeletedAt)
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
		`INSERT INTO teachers (id, full_name, email, password_hash, created_at)
		 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING`,
		t.TeacherID, t.FullName, t.Email, hash, t.CreatedAt)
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
