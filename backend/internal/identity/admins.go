package identity

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
	"simart/internal/platform/password"
)

// Admin accounts, managed by admins (2026-12-23). Every admin is a full
// admin, and there is no signup. Deactivating an admin and changing a password
// end that admin's sessions at once: see platform/auth/revoke.go.

const (
	// Wrong current passwords an admin may send in a window.
	adminPasswordTries  = 10
	adminPasswordWindow = 15 * time.Minute

	// adminWriteTimeout bounds a write that no longer follows the request's
	// own context (see adminWrite).
	adminWriteTimeout = 15 * time.Second

	// defaultSeedEmail is the seeded admin when ADMIN_SEED_EMAIL is unset.
	defaultSeedEmail = "admin@simart.az"

	// revocationRecheck: during a deploy the old process may still deactivate
	// someone after the new one loaded the versions.
	revocationRecheck = 5 * time.Minute

	msgAdminNotFound       = "Admin tapılmadı."
	msgAdminEmailTaken     = "Bu e-poçtla admin hesabı artıq var."
	msgAdminSelf           = "Öz hesabınızı deaktiv edə bilməzsiniz."
	msgAdminLast           = "Son aktiv admini deaktiv etmək olmaz."
	msgAdminUseChange      = "Öz şifrənizi «Şifrəni dəyiş» bölməsindən dəyişin."
	msgAdminWrongPassword  = "Cari şifrə yanlışdır."
	msgAdminPasswordNeeded = "Cari şifrəni daxil edin."
	msgAdminSeedPassword   = "Əsas admin hesabının şifrəsi dəyişdirilə bilməz."
	msgAdminPasswordBlank  = "Şifrə yalnız boşluqlardan ibarət ola bilməz."
)

type adminDTO struct {
	ID        uuid.UUID `json:"id"`
	FullName  string    `json:"fullName"`
	Email     string    `json:"email"`
	Active    bool      `json:"active"`
	IsSelf    bool      `json:"isSelf"`
	IsSeed    bool      `json:"isSeed"`
	CreatedAt time.Time `json:"createdAt"`

	tokenVersion int
}

// minVersion is the lowest token version accepted from this admin. A
// deactivated admin's current version is refused too, whoever deactivated the
// row (reactivating raises the version, so new logins work).
func (a adminDTO) minVersion() int {
	if a.Active {
		return a.tokenVersion
	}
	return a.tokenVersion + 1
}

// Refusals from inside an admin write.
var (
	errActorInactive     = errors.New("the acting admin's access has ended")
	errLastAdmin         = errors.New("last active admin")
	errAdminEmailTaken   = errors.New("admin email taken")
	errAdminPasswordMove = errors.New("the password changed meanwhile")
)

func adminNameProblem(name string) string {
	if name == "" || len([]rune(name)) > maxTeacherName || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return msgTeacherNameInvalid
	}
	return ""
}

// adminPasswordProblem is the teachers' rule, and not only spaces: the login
// refuses a blank password.
func adminPasswordProblem(p string) string {
	if msg := teacherPasswordProblem(p); msg != "" {
		return msg
	}
	if blank(p) {
		return msgAdminPasswordBlank
	}
	return ""
}

func invalid(w http.ResponseWriter, msg string) {
	codedError(w, http.StatusBadRequest, msg, "invalid")
}

// ---------------------------------------------------------------- handlers

// actingAdmin is the calling admin, or a 403.
func actingAdmin(w http.ResponseWriter, r *http.Request) (adminActor, bool) {
	id, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return adminActor{}, false
	}
	return adminActor{ID: id, Version: auth.AdminVersion(r)}, true
}

// adminTarget is the calling admin and the {adminId} in the path.
func adminTarget(w http.ResponseWriter, r *http.Request) (actor adminActor, id uuid.UUID, ok bool) {
	if actor, ok = actingAdmin(w, r); !ok {
		return actor, id, false
	}
	id, err := uuid.Parse(r.PathValue("adminId"))
	if err != nil {
		codedError(w, http.StatusNotFound, msgAdminNotFound, "not_found")
		return actor, id, false
	}
	return actor, id, true
}

func (s *Service) adminFail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, errActorInactive): // as auth.Require answers a revoked token
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		httpx.Status(w, http.StatusUnauthorized)
	case errors.Is(err, errNotFound):
		codedError(w, http.StatusNotFound, msgAdminNotFound, "not_found")
	case errors.Is(err, errLastAdmin):
		codedError(w, http.StatusConflict, msgAdminLast, "last_admin")
	case errors.Is(err, errAdminEmailTaken):
		codedError(w, http.StatusConflict, msgAdminEmailTaken, "email_taken")
	case errors.Is(err, errAdminPasswordMove):
		codedError(w, http.StatusBadRequest, msgAdminWrongPassword, "wrong_password")
	default:
		httpx.Internal(w, r, err)
	}
}

// adminView is the account as the calling admin sees it.
func (s *Service) adminView(a adminDTO, actor adminActor) adminDTO {
	a.IsSelf = a.ID == actor.ID
	a.IsSeed = s.isSeedEmail(a.Email)
	return a
}

func (s *Service) isSeedEmail(email string) bool { return normalizeEmail(email) == s.seedEmail }

// seedPasswordRefused answers a password change for the seeded admin, whose
// password can't be changed in the app by anyone.
func (s *Service) seedPasswordRefused(w http.ResponseWriter, r *http.Request, id uuid.UUID) bool {
	email, err := s.store.adminEmail(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return true
	}
	if !s.isSeedEmail(email) {
		return false
	}
	codedError(w, http.StatusConflict, msgAdminSeedPassword, "seed_admin_password")
	return true
}

func (s *Service) adminAdmins(w http.ResponseWriter, r *http.Request) {
	actor, ok := actingAdmin(w, r)
	if !ok {
		return
	}
	list, err := s.store.admins(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	for i := range list {
		list[i] = s.adminView(list[i], actor)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"admins": list})
}

func (s *Service) adminCreateAdmin(w http.ResponseWriter, r *http.Request) {
	actor, ok := actingAdmin(w, r)
	if !ok {
		return
	}
	var body struct{ FullName, Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	a := adminDTO{ID: uuid.New(), FullName: strings.TrimSpace(body.FullName),
		Email: normalizeEmail(body.Email), Active: true, CreatedAt: now()}
	if msg := adminNameProblem(a.FullName); msg != "" {
		invalid(w, msg)
		return
	}
	if !validTeacherEmail(a.Email) {
		invalid(w, msgTeacherEmailInvalid)
		return
	}
	if msg := adminPasswordProblem(body.Password); msg != "" {
		invalid(w, msg)
		return
	}
	hash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	err = s.adminWrite(r, actor, func(ctx context.Context, tx pgx.Tx) error {
		return insertAdmin(ctx, tx, a, hash)
	})
	if err != nil {
		s.adminFail(w, r, err)
		return
	}
	httpx.Created(w, "/api/admin/admins/"+a.ID.String(), s.adminView(a, actor))
}

func (s *Service) adminRenameAdmin(w http.ResponseWriter, r *http.Request) {
	actor, id, ok := adminTarget(w, r)
	if !ok {
		return
	}
	var body struct{ FullName string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	name := strings.TrimSpace(body.FullName)
	if msg := adminNameProblem(name); msg != "" {
		invalid(w, msg)
		return
	}
	var a adminDTO
	err := s.adminWrite(r, actor, func(ctx context.Context, tx pgx.Tx) (err error) {
		a, err = scanAdmin(tx.QueryRow(ctx,
			`UPDATE admins SET full_name = $2 WHERE id = $1 RETURNING `+adminCols, id, name))
		return err
	})
	if err != nil {
		s.adminFail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, s.adminView(a, actor))
}

func (s *Service) adminDeactivateAdmin(w http.ResponseWriter, r *http.Request) {
	actor, id, ok := adminTarget(w, r)
	if !ok {
		return
	}
	if id == actor.ID {
		codedError(w, http.StatusConflict, msgAdminSelf, "cannot_deactivate_self")
		return
	}
	s.changeAdminAccess(w, r, actor, func(ctx context.Context, tx pgx.Tx) (adminDTO, error) {
		return deactivateAdmin(ctx, tx, id, actor.ID)
	})
}

func (s *Service) adminReactivateAdmin(w http.ResponseWriter, r *http.Request) {
	actor, id, ok := adminTarget(w, r)
	if !ok {
		return
	}
	s.changeAdminAccess(w, r, actor, func(ctx context.Context, tx pgx.Tx) (adminDTO, error) {
		return scanAdmin(tx.QueryRow(ctx,
			`UPDATE admins SET is_deleted = false, deleted_at = NULL, deleted_by = NULL, token_version = token_version + 1
			 WHERE id = $1 AND is_deleted RETURNING `+adminCols, id))
	})
}

// adminResetAdminPassword sets another admin's password (a deactivated one's
// too, before reactivating it).
func (s *Service) adminResetAdminPassword(w http.ResponseWriter, r *http.Request) {
	actor, id, ok := adminTarget(w, r)
	if !ok {
		return
	}
	if s.seedPasswordRefused(w, r, id) {
		return
	}
	if id == actor.ID {
		codedError(w, http.StatusConflict, msgAdminUseChange, "use_change_password")
		return
	}
	var body struct{ Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if msg := adminPasswordProblem(body.Password); msg != "" {
		invalid(w, msg)
		return
	}
	hash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.changeAdminAccess(w, r, actor, func(ctx context.Context, tx pgx.Tx) (adminDTO, error) {
		return scanAdmin(tx.QueryRow(ctx,
			`UPDATE admins SET password_hash = $2, token_version = token_version + 1
			 WHERE id = $1 RETURNING `+adminCols, id, hash))
	})
}

// changeAdminAccess runs a write that raises an admin's token version, revokes
// the older tokens and answers 204.
func (s *Service) changeAdminAccess(w http.ResponseWriter, r *http.Request, actor adminActor,
	change func(context.Context, pgx.Tx) (adminDTO, error)) {
	if _, err := s.revokingWrite(r, actor, change); err != nil {
		s.adminFail(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// adminChangeOwnPassword ends the admin's other sessions; the answer has a
// token for this one. A wrong current password is a 400, never a 401, which
// the panel would take for an ended session.
func (s *Service) adminChangeOwnPassword(w http.ResponseWriter, r *http.Request) {
	actor, ok := actingAdmin(w, r)
	if !ok {
		return
	}
	if s.seedPasswordRefused(w, r, actor.ID) {
		return
	}
	var body struct{ CurrentPassword, NewPassword string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.CurrentPassword == "" {
		invalid(w, msgAdminPasswordNeeded)
		return
	}
	if msg := adminPasswordProblem(body.NewPassword); msg != "" {
		invalid(w, msg)
		return
	}
	// Counted before the check, so parallel guesses can't slip through; taken
	// back when the password was right.
	key := actor.ID.String()
	if !s.adminPasswordLimit.Allow(key) {
		codedError(w, http.StatusTooManyRequests, msgTooManyAttempts, "rate_limited")
		return
	}
	a, err := s.store.adminForPasswordChange(r.Context(), actor.ID)
	if err != nil {
		s.adminPasswordLimit.Refund(key)
		httpx.Internal(w, r, err)
		return
	}
	if a == nil {
		s.adminFail(w, r, errActorInactive)
		return
	}
	if !password.Verify(a.PasswordHash, body.CurrentPassword) {
		codedError(w, http.StatusBadRequest, msgAdminWrongPassword, "wrong_password")
		return
	}
	s.adminPasswordLimit.Refund(key)
	hash, err := password.Hash(body.NewPassword)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	updated, err := s.revokingWrite(r, actor, func(ctx context.Context, tx pgx.Tx) (adminDTO, error) {
		// Only while the password is still the one just checked.
		d, err := scanAdmin(tx.QueryRow(ctx,
			`UPDATE admins SET password_hash = $2, token_version = token_version + 1
			 WHERE id = $1 AND password_hash = $3 RETURNING `+adminCols, actor.ID, hash, a.PasswordHash))
		if errors.Is(err, errNotFound) {
			err = errAdminPasswordMove
		}
		return d, err
	})
	if err != nil {
		s.adminFail(w, r, err)
		return
	}
	token, err := s.tokens.IssueAdminVersion(updated.ID, updated.Email, updated.tokenVersion)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"token": token})
}

// ---------------------------------------------------------------- writes and revocation

// adminActor is the calling admin as their token states it.
type adminActor struct {
	ID      uuid.UUID
	Version int
}

// adminWrite runs fn in a transaction with every other admin-account write
// locked out, after checking that the caller is still an active admin with a
// current token: a request that passed the token check just before its admin
// was deactivated must not create an account. It outlives the request, so a
// closed tab can't leave a committed change without its revocation.
func (s *Service) adminWrite(r *http.Request, actor adminActor, fn func(context.Context, pgx.Tx) error) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), adminWriteTimeout)
	defer cancel()
	return db.InTx(ctx, s.store.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`SELECT pg_advisory_xact_lock(hashtextextended('simart-admin-accounts', 0))`); err != nil {
			return err
		}
		var active bool
		err := tx.QueryRow(ctx, `SELECT NOT is_deleted AND token_version <= $2 FROM admins WHERE id = $1`,
			actor.ID, actor.Version).Scan(&active)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		err = fn(ctx, tx)
		// Of two admins deactivating each other, the second hears last_admin;
		// anything else an ended session tried is rolled back as a 401.
		if !active && !errors.Is(err, errLastAdmin) {
			return errActorInactive
		}
		return err
	})
}

// revokingWrite is adminWrite for a change that raises an admin's token
// version. The older tokens are refused as soon as it returns.
func (s *Service) revokingWrite(r *http.Request, actor adminActor,
	change func(context.Context, pgx.Tx) (adminDTO, error)) (adminDTO, error) {
	var a adminDTO
	err := s.adminWrite(r, actor, func(ctx context.Context, tx pgx.Tx) (err error) {
		a, err = change(ctx, tx)
		return err
	})
	switch {
	case err == nil:
		s.tokens.RevokeAdminBefore(a.ID, a.minVersion())
	case errors.Is(err, errActorInactive), errors.Is(err, errNotFound), errors.Is(err, errLastAdmin),
		errors.Is(err, errAdminPasswordMove):
	default:
		// The connection may have broken after the commit: read what is true.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), adminWriteTimeout)
		defer cancel()
		if loadErr := s.loadAdminRevocations(ctx); loadErr != nil {
			slog.ErrorContext(ctx, "reload admin token versions", "err", loadErr)
		}
	}
	return a, err
}

func (s *Service) loadAdminRevocations(ctx context.Context) error {
	list, err := s.store.admins(ctx)
	if err != nil {
		return err
	}
	for _, a := range list {
		s.tokens.RevokeAdminBefore(a.ID, a.minVersion())
	}
	return nil
}

// WatchAdminRevocations loads which admin tokens are revoked. Call it before
// serving. It loads them once more a few minutes later, for a change the
// previous process made while this one was starting; after that nothing here
// queries the database on its own, so it can sleep.
func (s *Service) WatchAdminRevocations(ctx context.Context) error {
	if err := s.loadAdminRevocations(ctx); err != nil {
		return err
	}
	time.AfterFunc(revocationRecheck, func() {
		ctx, cancel := context.WithTimeout(ctx, adminWriteTimeout)
		defer cancel()
		if err := s.loadAdminRevocations(ctx); err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("recheck admin token versions", "err", err)
		}
	})
	return nil
}

// ---------------------------------------------------------------- store

const adminCols = `id, full_name, email, NOT is_deleted, created_at, token_version`

func scanAdmin(row pgx.Row) (adminDTO, error) {
	var a adminDTO
	err := row.Scan(&a.ID, &a.FullName, &a.Email, &a.Active, &a.CreatedAt, &a.tokenVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		err = errNotFound
	}
	return a, err
}

func (s *store) admins(ctx context.Context) ([]adminDTO, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+adminCols+` FROM admins ORDER BY is_deleted, lower(full_name), id`)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (adminDTO, error) { return scanAdmin(row) })
	if list == nil {
		list = []adminDTO{}
	}
	return list, err
}

// adminEmail is "" for an unknown id; a deactivated admin's counts.
func (s *store) adminEmail(ctx context.Context, id uuid.UUID) (email string, err error) {
	err = s.pool.QueryRow(ctx, `SELECT email FROM admins WHERE id = $1`, id).Scan(&email)
	if errors.Is(err, pgx.ErrNoRows) {
		err = nil
	}
	return email, err
}

// adminLoginRow is what a password check needs. TokenVersion comes from the same read as PasswordHash, so
// a token never outlives the password it was issued for.
type adminLoginRow struct {
	account
	TokenVersion int
}

func scanAdminLogin(row pgx.Row) (*adminLoginRow, error) {
	var a adminLoginRow
	err := row.Scan(&a.ID, &a.Name, &a.Email, &a.PasswordHash, &a.TokenVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &a, err
}

// adminForLogin finds an active admin by email in any case (an exact match
// first, should two old rows differ only by case).
func (s *store) adminForLogin(ctx context.Context, email string) (*adminLoginRow, error) {
	return scanAdminLogin(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash, token_version FROM admins
		 WHERE lower(email) = $1 AND NOT is_deleted ORDER BY email <> $1, created_at LIMIT 1`, email))
}

func (s *store) adminForPasswordChange(ctx context.Context, id uuid.UUID) (*adminLoginRow, error) {
	return scanAdminLogin(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash, token_version FROM admins WHERE id = $1 AND NOT is_deleted`, id))
}

func insertAdmin(ctx context.Context, tx pgx.Tx, a adminDTO, hash string) error {
	tag, err := tx.Exec(ctx,
		`INSERT INTO admins (id, full_name, email, password_hash, created_at, is_deleted)
		 SELECT $1, $2, $3, $4, $5, false
		 WHERE NOT EXISTS (SELECT 1 FROM admins WHERE lower(email) = $3)`,
		a.ID, a.FullName, a.Email, hash, a.CreatedAt)
	if err == nil && tag.RowsAffected() == 0 {
		err = errAdminEmailTaken
	}
	return err
}

// deactivateAdmin runs under adminWrite's lock, so two deactivations can't
// both see the other's target as the admin who stays.
func deactivateAdmin(ctx context.Context, tx pgx.Tx, id, by uuid.UUID) (adminDTO, error) {
	a, err := scanAdmin(tx.QueryRow(ctx,
		`UPDATE admins SET is_deleted = true, deleted_at = $2, deleted_by = $3, token_version = token_version + 1
		 WHERE id = $1 AND NOT is_deleted RETURNING `+adminCols, id, now(), by))
	if err != nil {
		return a, err
	}
	var left bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM admins WHERE NOT is_deleted)`).Scan(&left); err != nil {
		return a, err
	}
	if !left {
		return a, errLastAdmin // rolls the update back
	}
	return a, nil
}
