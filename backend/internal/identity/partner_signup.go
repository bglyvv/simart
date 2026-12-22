package identity

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/password"
)

// Partner self-signup with admin approval (2026-12-22), the same shape as
// teachers (teacher_signup.go): a partner who signs up is "pending" and can't
// log in until an admin approves ("active") or rejects ("rejected") it. The
// demo partners made before this are "active" (migration 0008's default).
// Partners have no deactivation.

const (
	maxBusinessName = 100

	msgPartnerNameInvalid   = "Biznesin adı tələb olunur (ən çox 100 simvol)."
	msgPartnerPhoneInvalid  = "Düzgün telefon nömrəsi daxil edin (7–20 rəqəm; yalnız rəqəmlər, +, boşluq, - və mötərizə)."
	msgPartnerTypeInvalid   = "Biznesin növünü seçin."
	msgPartnerEmailTaken    = "Bu e-poçtla partnyor hesabı artıq var."
	msgPartnerPending       = "Hesabınız hələ admin tərəfindən təsdiqlənməyib. Təsdiqdən sonra daxil ola biləcəksiniz."
	msgPartnerRejected      = "Partnyor hesabı üçün müraciətiniz təsdiq edilmədi. Ətraflı məlumat üçün bizimlə əlaqə saxlayın."
	msgPartnerAlreadyActive = "Bu partnyor artıq təsdiqlənib."
	msgPartnerRejectActive  = "Təsdiqlənmiş partnyoru rədd etmək olmaz."
	msgPartnerAlreadyReject = "Bu müraciət artıq rədd edilib."
)

// partnerBusinessTypes are the businessType slugs signup accepts. The
// frontend owns the Azerbaijani labels.
var partnerBusinessTypes = []string{
	"bookstore",     // kitabxana / kitab mağazası
	"cafe",          // kafe / şirniyyat
	"bank",          // bank
	"toy_store",     // oyuncaq mağazası
	"education",     // kurs / tədris mərkəzi
	"entertainment", // əyləncə mərkəzi
	"other",         // digər
}

func validBusinessType(s string) bool {
	for _, t := range partnerBusinessTypes {
		if s == t {
			return true
		}
	}
	return false
}

// normalizePhone trims the phone and collapses inner whitespace to single
// spaces. ok is false unless it has only digits, spaces, '-', '(' and ')',
// with an optional leading '+', and 7 to 20 digits.
func normalizePhone(s string) (string, bool) {
	v := strings.Join(strings.Fields(s), " ")
	digits := 0
	for i, r := range v {
		switch {
		case r >= '0' && r <= '9':
			digits++
		case r == '+' && i == 0:
		case r == ' ' || r == '-' || r == '(' || r == ')':
		default:
			return "", false
		}
	}
	if digits < 7 || digits > 20 {
		return "", false
	}
	return v, true
}

type partnerSignupBody struct {
	BusinessName string `json:"businessName"`
	Email        string `json:"email"`
	Password     string `json:"password"`
	Phone        string `json:"phone"`
	BusinessType string `json:"businessType"`
}

// validate checks the body (email already normalised) and returns the
// trimmed name and phone, or the 400 text.
func (b partnerSignupBody) validate() (name, phone, problem string) {
	name = strings.TrimSpace(b.BusinessName)
	if name == "" || len([]rune(name)) > maxBusinessName || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", "", msgPartnerNameInvalid
	}
	if !validTeacherEmail(b.Email) {
		return "", "", msgTeacherEmailInvalid
	}
	if p := teacherPasswordProblem(b.Password); p != "" {
		return "", "", p
	}
	phone, ok := normalizePhone(b.Phone)
	if !ok {
		return "", "", msgPartnerPhoneInvalid
	}
	if !validBusinessType(b.BusinessType) {
		return "", "", msgPartnerTypeInvalid
	}
	return name, phone, ""
}

// partnerLoginOutcome is teacherLoginOutcome with partner texts. A wrong
// email or password stays the bare 401 partner login always gave.
func partnerLoginOutcome(found, passwordOK bool, status string) (httpStatus int, msg string, ok bool) {
	if !found || !passwordOK {
		return http.StatusUnauthorized, "", false
	}
	switch status {
	case teacherActive:
		return http.StatusOK, "", true
	case teacherPending:
		return http.StatusForbidden, msgPartnerPending, false
	case teacherRejected:
		return http.StatusForbidden, msgPartnerRejected, false
	}
	return http.StatusUnauthorized, "", false
}

// partnerReviewProblem: the teacher rules (approve pending or rejected;
// reject only pending) with partner texts.
func partnerReviewProblem(current, target string) string {
	switch {
	case target == teacherActive && current == teacherActive:
		return msgPartnerAlreadyActive
	case target == teacherRejected && current == teacherActive:
		return msgPartnerRejectActive
	case target == teacherRejected && current == teacherRejected:
		return msgPartnerAlreadyReject
	}
	return ""
}

// ---------------------------------------------------------------- handlers

// partnerSignup creates a pending partner. No token.
func (s *Service) partnerSignup(w http.ResponseWriter, r *http.Request) {
	if !s.partnerSignupLimit.Allow(httpx.ClientIP(r)) {
		httpx.Error(w, http.StatusTooManyRequests, msgTooManyAttempts)
		return
	}
	var body partnerSignupBody
	if !httpx.Decode(w, r, &body) {
		return
	}
	body.Email = normalizeEmail(body.Email)
	name, phone, problem := body.validate()
	if problem != "" {
		httpx.Error(w, http.StatusBadRequest, problem)
		return
	}
	hash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	created, err := s.store.insertPartner(r.Context(), partnerDTO{
		PartnerID: uuid.New(), BusinessName: name, Email: body.Email, Phone: &phone,
		BusinessType: &body.BusinessType, Status: teacherPending, CreatedAt: now(),
	}, hash)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !created {
		codedError(w, http.StatusConflict, msgPartnerEmailTaken, "email_taken")
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]string{"status": teacherPending})
}

// partnerLogin: a wrong email/password is a bare 401 (no body), as in .NET.
// The password is checked before the status, then pending/rejected get 403
// with a code, as for teachers.
func (s *Service) partnerLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, "Email and password are required.")
		return
	}
	p, status, err := s.store.partnerLoginRow(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	verified := p != nil && password.Verify(p.PasswordHash, body.Password)
	if code, msg, ok := partnerLoginOutcome(p != nil, verified, status); !ok {
		if code == http.StatusUnauthorized {
			httpx.Status(w, code)
		} else {
			codedError(w, code, msg, statusErrorCode(status))
		}
		return
	}
	token, err := s.tokens.IssuePartner(p.ID, p.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, partnerAccountDTO{PartnerID: p.ID, Name: p.Name, Email: p.Email, Token: token})
}

func (s *Service) adminPartners(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	status := r.URL.Query().Get("status")
	if status != "" && !validTeacherStatus(status) {
		httpx.Error(w, http.StatusBadRequest, "status 'pending', 'active' və ya 'rejected' olmalıdır.")
		return
	}
	list, err := s.store.partners(r.Context(), status)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) adminApprovePartner(w http.ResponseWriter, r *http.Request) {
	s.reviewPartner(w, r, teacherActive)
}

func (s *Service) adminRejectPartner(w http.ResponseWriter, r *http.Request) {
	s.reviewPartner(w, r, teacherRejected)
}

func (s *Service) reviewPartner(w http.ResponseWriter, r *http.Request, target string) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	id, ok := httpx.PathUUID(w, r, "partnerId")
	if !ok {
		return
	}
	found, problem, err := s.store.setPartnerStatus(r.Context(), id, target, adminID)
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

// ---------------------------------------------------------------- store

// partnerDTO is one row of the admin's partner list. Phone and BusinessType
// are null for partners made before signup existed.
type partnerDTO struct {
	PartnerID    uuid.UUID  `json:"partnerId"`
	BusinessName string     `json:"businessName"`
	Email        string     `json:"email"`
	Phone        *string    `json:"phone"`
	BusinessType *string    `json:"businessType"`
	Status       string     `json:"status"`
	CreatedAt    time.Time  `json:"createdAt"`
	ReviewedAt   *time.Time `json:"reviewedAt"`
}

func (s *store) partners(ctx context.Context, status string) ([]partnerDTO, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, name, email, phone, business_type, status, created_at, reviewed_at FROM partners
		 WHERE ($1 = '' OR status = $1) ORDER BY name`, status)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (partnerDTO, error) {
		var p partnerDTO
		err := row.Scan(&p.PartnerID, &p.BusinessName, &p.Email, &p.Phone, &p.BusinessType, &p.Status, &p.CreatedAt, &p.ReviewedAt)
		return p, err
	})
	if list == nil {
		list = []partnerDTO{}
	}
	return list, err
}

// insertPartner reports false when a partner already has the email (any
// case). partners has no unique index on email, so the check runs under an
// advisory lock on the lower-cased email: of two signups with one email,
// exactly one inserts.
func (s *store) insertPartner(ctx context.Context, p partnerDTO, hash string) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended('simart-partner-email:' || $1::text, 0))`, p.Email); err != nil {
		return false, err
	}
	var taken bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM partners WHERE lower(email) = $1)`, p.Email).Scan(&taken); err != nil {
		return false, err
	}
	if taken {
		return false, nil
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO partners (id, name, email, password_hash, created_at, status, phone, business_type)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		p.PartnerID, p.BusinessName, p.Email, hash, p.CreatedAt, p.Status, p.Phone, p.BusinessType); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// partnerLoginRow finds a partner by email, case-insensitively, with its status.
func (s *store) partnerLoginRow(ctx context.Context, email string) (*account, string, error) {
	var a account
	var status string
	err := s.pool.QueryRow(ctx,
		`SELECT id, name, email, password_hash, status FROM partners
		 WHERE lower(email) = $1 ORDER BY created_at LIMIT 1`, email).
		Scan(&a.ID, &a.Name, &a.Email, &a.PasswordHash, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", nil
	}
	if err != nil {
		return nil, "", err
	}
	return &a, status, nil
}

// partnerForReset finds a partner of any status by email (forgot-password).
func (s *store) partnerForReset(ctx context.Context, email string) (*account, error) {
	return scanAccount(s.pool.QueryRow(ctx,
		`SELECT id, name, email, password_hash FROM partners
		 WHERE lower(email) = $1 ORDER BY created_at LIMIT 1`, email))
}

// setPartnerStatus moves a partner to target under a row lock.
func (s *store) setPartnerStatus(ctx context.Context, id uuid.UUID, target string, by uuid.UUID) (found bool, problem string, err error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var current string
	err = tx.QueryRow(ctx, `SELECT status FROM partners WHERE id = $1 FOR UPDATE`, id).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, "", nil
	}
	if err != nil {
		return false, "", err
	}
	if p := partnerReviewProblem(current, target); p != "" {
		return true, p, nil
	}
	if _, err := tx.Exec(ctx,
		`UPDATE partners SET status = $2, reviewed_at = $3, reviewed_by = $4 WHERE id = $1`,
		id, target, time.Now().UTC(), by); err != nil {
		return false, "", err
	}
	return true, "", tx.Commit(ctx)
}
