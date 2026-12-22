package identity

import (
	"context"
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

// Teacher self-signup with admin approval (2026-12-22). A teacher who signs up
// starts "pending" and can't log in until an admin approves ("active"); the
// admin may also reject ("rejected"). Admin-created teachers are active at
// once. Deactivation (teachers.is_deleted) is a separate switch on top of the
// status: a deactivated teacher fails login like a wrong password, whatever
// the status, and reactivating restores the status it had.

const (
	teacherPending  = "pending"
	teacherActive   = "active"
	teacherRejected = "rejected"

	maxTeacherName   = 100
	maxTeacherEmail  = 200
	maxTeacherSchool = 200

	msgTeacherNameInvalid   = "Ad Soyad tələb olunur (ən çox 100 simvol)."
	msgTeacherEmailInvalid  = "Düzgün e-poçt daxil edin."
	msgTeacherSchoolTooLong = "Məktəbin adı ən çox 200 simvol ola bilər."
	msgTeacherEmailTaken    = "Bu e-poçtla müəllim hesabı artıq var."
	msgTeacherLoginWrong    = "E-poçt və ya şifrə yanlışdır."
	msgTeacherPending       = "Hesabınız hələ admin tərəfindən təsdiqlənməyib. Təsdiqdən sonra daxil ola biləcəksiniz."
	msgTeacherRejected      = "Müəllim hesabı üçün müraciətiniz təsdiq edilmədi. Ətraflı məlumat üçün bizimlə əlaqə saxlayın."
	msgTeacherAlreadyActive = "Bu müəllim artıq təsdiqlənib."
	msgTeacherRejectActive  = "Təsdiqlənmiş müəllimi rədd etmək olmaz. Hesabı deaktiv edin."
	msgTeacherAlreadyReject = "Bu müraciət artıq rədd edilib."
)

func validTeacherStatus(s string) bool {
	return s == teacherPending || s == teacherActive || s == teacherRejected
}

// teacherAccountProblem checks the fields shared by admin-create and signup.
// email must already be normalised. "" when they're fine.
func teacherAccountProblem(fullName, email, plainPassword string) string {
	switch {
	case blank(fullName) || len([]rune(strings.TrimSpace(fullName))) > maxTeacherName:
		return msgTeacherNameInvalid
	case !validTeacherEmail(email):
		return msgTeacherEmailInvalid
	}
	return teacherPasswordProblem(plainPassword)
}

// validTeacherEmail: one "@" with something on both sides, no spaces, a dot
// in the domain, at most 200 characters.
func validTeacherEmail(email string) bool {
	if email == "" || len(email) > maxTeacherEmail || strings.ContainsAny(email, " \t\r\n") {
		return false
	}
	local, domain, ok := strings.Cut(email, "@")
	return ok && local != "" && domain != "" && !strings.Contains(domain, "@") &&
		strings.Contains(domain, ".") && !strings.HasPrefix(domain, ".") && !strings.HasSuffix(domain, ".")
}

// normalizeTeacherSchool trims the optional school; nil when empty. ok is
// false when it's too long.
func normalizeTeacherSchool(s *string) (*string, bool) {
	if s == nil {
		return nil, true
	}
	v := strings.TrimSpace(*s)
	if v == "" {
		return nil, true
	}
	if len([]rune(v)) > maxTeacherSchool {
		return nil, false
	}
	return &v, true
}

// teacherLoginOutcome decides a login from what was found. The password is
// checked before the status, so an unknown email and a wrong password (for
// any status) both give the same 401. ok means "issue a token".
func teacherLoginOutcome(found, passwordOK bool, status string) (httpStatus int, msg string, ok bool) {
	if !found || !passwordOK {
		return http.StatusUnauthorized, msgTeacherLoginWrong, false
	}
	switch status {
	case teacherActive:
		return http.StatusOK, "", true
	case teacherPending:
		return http.StatusForbidden, msgTeacherPending, false
	case teacherRejected:
		return http.StatusForbidden, msgTeacherRejected, false
	}
	return http.StatusUnauthorized, msgTeacherLoginWrong, false
}

// statusErrorCode is the "code" of a 403 login answer.
func statusErrorCode(status string) string {
	if status == teacherPending {
		return "pending_approval"
	}
	return status // "rejected"
}

// teacherReviewProblem: may an admin move a teacher from current to target
// (approve → active, reject → rejected)? "" when allowed, else the 409 text.
// Approve works on pending and rejected (an admin can change their mind);
// reject only on pending (an approved teacher is deactivated instead).
func teacherReviewProblem(current, target string) string {
	switch {
	case target == teacherActive && current == teacherActive:
		return msgTeacherAlreadyActive
	case target == teacherRejected && current == teacherActive:
		return msgTeacherRejectActive
	case target == teacherRejected && current == teacherRejected:
		return msgTeacherAlreadyReject
	}
	return ""
}

// ---------------------------------------------------------------- handlers

type teacherSignupBody struct {
	FullName string  `json:"fullName"`
	Email    string  `json:"email"`
	Password string  `json:"password"`
	School   *string `json:"school"`
}

// teacherSignup creates a pending teacher. No token: the account can log in
// only after an admin approves it.
func (s *Service) teacherSignup(w http.ResponseWriter, r *http.Request) {
	if !s.teacherSignupLimit.Allow(httpx.ClientIP(r)) {
		httpx.Error(w, http.StatusTooManyRequests, msgTooManyAttempts)
		return
	}
	var body teacherSignupBody
	if !httpx.Decode(w, r, &body) {
		return
	}
	email := normalizeEmail(body.Email)
	if msg := teacherAccountProblem(body.FullName, email, body.Password); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	school, ok := normalizeTeacherSchool(body.School)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, msgTeacherSchoolTooLong)
		return
	}
	hash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	t := teacherDTO{TeacherID: uuid.New(), FullName: strings.TrimSpace(body.FullName), Email: email,
		School: school, Status: teacherPending, CreatedAt: now()}
	// The unique index on teachers.email (emails are stored lower-case) makes
	// this race-free: of two signups with one email, exactly one inserts.
	created, err := s.store.insertTeacher(r.Context(), t, hash)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !created {
		codedError(w, http.StatusConflict, msgTeacherEmailTaken, "email_taken")
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]string{"status": teacherPending})
}

func (s *Service) adminApproveTeacher(w http.ResponseWriter, r *http.Request) {
	s.reviewTeacher(w, r, teacherActive)
}

func (s *Service) adminRejectTeacher(w http.ResponseWriter, r *http.Request) {
	s.reviewTeacher(w, r, teacherRejected)
}

func (s *Service) reviewTeacher(w http.ResponseWriter, r *http.Request, target string) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	id, ok := httpx.PathUUID(w, r, "teacherId")
	if !ok {
		return
	}
	found, problem, err := s.store.setTeacherStatus(r.Context(), id, target, adminID)
	switch {
	case err != nil:
		httpx.Internal(w, r, err)
	case !found:
		httpx.Status(w, http.StatusNotFound)
	case problem != "":
		httpx.Error(w, http.StatusConflict, problem)
	default:
		httpx.NoContent(w)
	}
}

// setTeacherStatus moves a non-deactivated teacher to target under a row
// lock. found is false for an unknown or deactivated teacher; problem is the
// 409 text when the move isn't allowed from the current status.
func (s *store) setTeacherStatus(ctx context.Context, id uuid.UUID, target string, by uuid.UUID) (found bool, problem string, err error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var current string
	err = tx.QueryRow(ctx, `SELECT status FROM teachers WHERE id = $1 AND NOT is_deleted FOR UPDATE`, id).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, "", nil
	}
	if err != nil {
		return false, "", err
	}
	if p := teacherReviewProblem(current, target); p != "" {
		return true, p, nil
	}
	if _, err := tx.Exec(ctx,
		`UPDATE teachers SET status = $2, reviewed_at = $3, reviewed_by = $4 WHERE id = $1`,
		id, target, time.Now().UTC(), by); err != nil {
		return false, "", err
	}
	return true, "", tx.Commit(ctx)
}
