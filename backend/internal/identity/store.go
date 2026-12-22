package identity

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/db"
)

// Tables this service owns: families, parents, children,
// child_profile_change_requests, password_reset_tokens, admins, partners,
// teachers, guide_progress.
// Soft-deleted rows (is_deleted) are invisible everywhere except the admin's
// "deactivated" views — the same rule EF Core's global query filters applied
// in the .NET backend.

type store struct{ pool *pgxpool.Pool }

var errNotFound = errors.New("not found")

func now() time.Time { return time.Now().UTC() }

// ---------------------------------------------------------------- parents

// createFamily creates a family with its first parent. errEmailTaken when the
// email already belongs to an active parent or child account.
func (s *store) createFamily(ctx context.Context, familyID uuid.UUID, p parent) error {
	return withCodeRetry(func(code string) error {
		return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
			if err := claimEmail(ctx, tx, p.Email); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`INSERT INTO families (id, created_at, is_deleted) VALUES ($1, $2, false)`, familyID, now()); err != nil {
				return err
			}
			_, err := tx.Exec(ctx,
				`INSERT INTO parents (id, family_id, full_name, email, password_hash, pin_hash, invite_code, is_deleted)
				 VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
				p.ID, familyID, p.FullName, p.Email, p.PasswordHash, p.PinHash, code)
			return mapUniqueViolation(err)
		})
	})
}

const parentCols = `id, family_id, full_name, email, password_hash, pin_hash, invite_code`

func scanParent(row pgx.Row) (*parent, error) {
	var p parent
	err := row.Scan(&p.ID, &p.FamilyID, &p.FullName, &p.Email, &p.PasswordHash, &p.PinHash, &p.InviteCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &p, err
}

func (s *store) parentByEmail(ctx context.Context, email string) (*parent, error) {
	return scanParent(s.pool.QueryRow(ctx,
		`SELECT `+parentCols+` FROM parents WHERE email = $1 AND NOT is_deleted LIMIT 1`, email))
}

func (s *store) parentByID(ctx context.Context, id uuid.UUID) (*parent, error) {
	return scanParent(s.pool.QueryRow(ctx,
		`SELECT `+parentCols+` FROM parents WHERE id = $1 AND NOT is_deleted`, id))
}

func (s *store) setParentPin(ctx context.Context, id uuid.UUID, hash string) error {
	_, err := s.pool.Exec(ctx, `UPDATE parents SET pin_hash = $2 WHERE id = $1 AND NOT is_deleted`, id, hash)
	return err
}

// updateParentName reports false when there's no active parent with that id.
func (s *store) updateParentName(ctx context.Context, id uuid.UUID, fullName string) (bool, error) {
	tag, err := s.pool.Exec(ctx, `UPDATE parents SET full_name = $2 WHERE id = $1 AND NOT is_deleted`, id, fullName)
	return tag.RowsAffected() > 0, err
}

// ---------------------------------------------------------------- children

const childCols = `id, family_id, name, avatar_emoji, gender, date_of_birth, city, school, pin_hash, email, password_hash, invite_code`

func scanChild(row pgx.Row) (*child, error) {
	var c child
	err := row.Scan(&c.ID, &c.FamilyID, &c.Name, &c.AvatarEmoji, &c.Gender, &c.DateOfBirth, &c.City, &c.School, &c.PinHash,
		&c.Email, &c.PasswordHash, &c.InviteCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &c, err
}

func (s *store) familyExists(ctx context.Context, id uuid.UUID) (bool, error) {
	var exists bool
	err := s.pool.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM families WHERE id = $1 AND NOT is_deleted)`, id).Scan(&exists)
	return exists, err
}

func (s *store) childByID(ctx context.Context, id uuid.UUID) (*child, error) {
	return scanChild(s.pool.QueryRow(ctx,
		`SELECT `+childCols+` FROM children WHERE id = $1 AND NOT is_deleted`, id))
}

func (s *store) childrenOfFamily(ctx context.Context, familyID uuid.UUID) ([]child, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+childCols+` FROM children WHERE family_id = $1 AND NOT is_deleted`, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []child{}
	for rows.Next() {
		c, err := scanChild(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *c)
	}
	return out, rows.Err()
}

func (s *store) setChildPin(ctx context.Context, id uuid.UUID, hash *string) error {
	_, err := s.pool.Exec(ctx, `UPDATE children SET pin_hash = $2 WHERE id = $1 AND NOT is_deleted`, id, hash)
	return err
}

// updateChildInfo reports false when there's no active child with that id.
// The school changes only when setSchool is true (school nil clears it).
func (s *store) updateChildInfo(ctx context.Context, id uuid.UUID, name, city string, setSchool bool, school *string) (bool, error) {
	tag, err := s.pool.Exec(ctx,
		`UPDATE children SET name = $2, city = $3, school = CASE WHEN $4 THEN $5 ELSE school END
		 WHERE id = $1 AND NOT is_deleted`, id, name, city, setSchool, school)
	return tag.RowsAffected() > 0, err
}

// ---------------------------------------------------------------- profile change requests

const requestDTOSelect = `SELECT r.id, r.child_id, c.name, r.new_name, r.new_avatar_emoji,
	r.school_change, c.school, r.new_school, r.status, r.requested_at
	FROM child_profile_change_requests r JOIN children c ON c.id = r.child_id AND NOT c.is_deleted`

func scanRequestDTO(row pgx.Row) (*profileChangeRequestDTO, error) {
	var d profileChangeRequestDTO
	err := row.Scan(&d.ID, &d.ChildID, &d.CurrentName, &d.NewName, &d.NewAvatarEmoji,
		&d.ChangesSchool, &d.CurrentSchool, &d.NewSchool, &d.Status, &d.RequestedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &d, err
}

func (s *store) pendingRequestForChild(ctx context.Context, childID uuid.UUID) (*profileChangeRequestDTO, error) {
	return scanRequestDTO(s.pool.QueryRow(ctx,
		requestDTOSelect+` WHERE r.child_id = $1 AND r.status = 'pending' LIMIT 1`, childID))
}

func (s *store) pendingRequestsForFamily(ctx context.Context, familyID uuid.UUID) ([]profileChangeRequestDTO, error) {
	rows, err := s.pool.Query(ctx,
		requestDTOSelect+` WHERE c.family_id = $1 AND r.status = 'pending' ORDER BY r.requested_at`, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []profileChangeRequestDTO{}
	for rows.Next() {
		d, err := scanRequestDTO(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *d)
	}
	return out, rows.Err()
}

func (s *store) insertProfileRequest(ctx context.Context, d profileChangeRequestDTO) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO child_profile_change_requests
		 (id, child_id, new_name, new_avatar_emoji, school_change, new_school, status, requested_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		d.ID, d.ChildID, d.NewName, d.NewAvatarEmoji, d.ChangesSchool, d.NewSchool, d.Status, d.RequestedAt)
	return err
}

func (s *store) profileRequestByID(ctx context.Context, id uuid.UUID) (*profileRequest, error) {
	var r profileRequest
	err := s.pool.QueryRow(ctx,
		`SELECT id, child_id, status FROM child_profile_change_requests WHERE id = $1`, id).
		Scan(&r.ID, &r.ChildID, &r.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &r, err
}

// approveProfileRequest applies the new name/avatar to the child and closes the request.
func (s *store) approveProfileRequest(ctx context.Context, id uuid.UUID) error {
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx,
			`UPDATE children c SET name = r.new_name, avatar_emoji = r.new_avatar_emoji,
			   school = CASE WHEN r.school_change THEN r.new_school ELSE c.school END
			 FROM child_profile_change_requests r
			 WHERE r.id = $1 AND c.id = r.child_id AND NOT c.is_deleted`, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errNotFound
		}
		_, err = tx.Exec(ctx,
			`UPDATE child_profile_change_requests SET status = 'approved', resolved_at = $2 WHERE id = $1`, id, now())
		return err
	})
}

func (s *store) rejectProfileRequest(ctx context.Context, id uuid.UUID) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE child_profile_change_requests SET status = 'rejected', resolved_at = $2 WHERE id = $1`, id, now())
	return err
}

// ---------------------------------------------------------------- password reset

// resetOwner names the account a reset token is for: exactly one field is set.
type resetOwner struct {
	ParentID, ChildID, TeacherID, PartnerID *uuid.UUID
}

// kind is the reset link's kind parameter: "" for parents and children.
func (o resetOwner) kind() string {
	switch {
	case o.TeacherID != nil:
		return resetKindTeacher
	case o.PartnerID != nil:
		return resetKindPartner
	}
	return ""
}

func (o resetOwner) empty() bool {
	return o.ParentID == nil && o.ChildID == nil && o.TeacherID == nil && o.PartnerID == nil
}

// insertResetToken stores a token for a parent, a child account or a teacher.
func (s *store) insertResetToken(ctx context.Context, o resetOwner, tokenHash string, expiresAt time.Time) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO password_reset_tokens (id, parent_id, child_id, teacher_id, partner_id, token_hash, expires_at, used_at, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8)`,
		uuid.New(), o.ParentID, o.ChildID, o.TeacherID, o.PartnerID, tokenHash, expiresAt, now())
	return err
}

func (s *store) resetTokenByHash(ctx context.Context, tokenHash string) (*resetToken, error) {
	var t resetToken
	err := s.pool.QueryRow(ctx,
		`SELECT id, parent_id, child_id, teacher_id, partner_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = $1 LIMIT 1`, tokenHash).
		Scan(&t.ID, &t.ParentID, &t.ChildID, &t.TeacherID, &t.PartnerID, &t.ExpiresAt, &t.UsedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &t, err
}

// resetPassword sets the new hash and marks the token used, together. If the
// account has since been deactivated nothing changes (as in .NET).
func (s *store) resetPassword(ctx context.Context, t resetToken, newHash string) error {
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var tag pgconn.CommandTag
		var err error
		switch {
		case t.TeacherID != nil:
			// Any status: the reset only sets the password; login still
			// checks pending/rejected.
			tag, err = tx.Exec(ctx,
				`UPDATE teachers SET password_hash = $2 WHERE id = $1 AND NOT is_deleted`, *t.TeacherID, newHash)
		case t.PartnerID != nil:
			// Any status, as for teachers; partners have no deactivation.
			tag, err = tx.Exec(ctx, `UPDATE partners SET password_hash = $2 WHERE id = $1`, *t.PartnerID, newHash)
		case t.ChildID != nil:
			tag, err = tx.Exec(ctx,
				`UPDATE children SET password_hash = $2 WHERE id = $1 AND password_hash IS NOT NULL AND NOT is_deleted`,
				*t.ChildID, newHash)
		default:
			tag, err = tx.Exec(ctx,
				`UPDATE parents SET password_hash = $2 WHERE id = $1 AND NOT is_deleted`, t.ParentID, newHash)
		}
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE password_reset_tokens SET used_at = $2 WHERE id = $1`, t.ID, now())
		return err
	})
}

// ---------------------------------------------------------------- admins & partners

func scanAccount(row pgx.Row) (*account, error) {
	var a account
	err := row.Scan(&a.ID, &a.Name, &a.Email, &a.PasswordHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &a, err
}

func (s *store) adminByEmail(ctx context.Context, email string) (*account, error) {
	return scanAccount(s.pool.QueryRow(ctx,
		`SELECT id, full_name, email, password_hash FROM admins WHERE email = $1 AND NOT is_deleted LIMIT 1`, email))
}

// seedAdmin inserts the admin account only when no admin has that email yet —
// never overwrites one (a password changed by hand sticks).
func (s *store) seedAdmin(ctx context.Context, fullName, email, passwordHash string) (bool, error) {
	tag, err := s.pool.Exec(ctx,
		`INSERT INTO admins (id, full_name, email, password_hash, created_at, is_deleted)
		 SELECT $1, $2, $3, $4, $5, false
		 WHERE NOT EXISTS (SELECT 1 FROM admins WHERE email = $3)`,
		uuid.New(), fullName, email, passwordHash, now())
	return tag.RowsAffected() > 0, err
}

// ---------------------------------------------------------------- admin account directory

type familyRow struct {
	ID        uuid.UUID
	CreatedAt time.Time
	DeletedAt *time.Time
}

// families lists active families (newest first) with their active members,
// or — deactivated=true — deactivated families (most recently deactivated
// first) with all their members.
func (s *store) families(ctx context.Context, deactivated bool) ([]familySummaryDTO, error) {
	query := `SELECT id, created_at, deleted_at FROM families WHERE NOT is_deleted ORDER BY created_at DESC`
	memberFilter := ` AND NOT is_deleted`
	if deactivated {
		// Families retired by a link were emptied, not deactivated: left out.
		query = `SELECT id, created_at, deleted_at FROM families WHERE is_deleted AND retired_at IS NULL ORDER BY deleted_at DESC`
		memberFilter = ``
	}
	rows, err := s.pool.Query(ctx, query)
	if err != nil {
		return nil, err
	}
	var fams []familyRow
	for rows.Next() {
		var f familyRow
		if err := rows.Scan(&f.ID, &f.CreatedAt, &f.DeletedAt); err != nil {
			rows.Close()
			return nil, err
		}
		fams = append(fams, f)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]familySummaryDTO, 0, len(fams))
	if len(fams) == 0 {
		return out, nil
	}
	ids := make([]uuid.UUID, len(fams))
	index := make(map[uuid.UUID]int, len(fams))
	for i, f := range fams {
		ids[i] = f.ID
		index[f.ID] = i
		dto := familySummaryDTO{FamilyID: f.ID, CreatedAt: f.CreatedAt, Parents: []parentSummaryDTO{}, Children: []childSummaryDTO{}}
		if deactivated {
			dto.DeactivatedAt = f.DeletedAt
		}
		out = append(out, dto)
	}

	prow, err := s.pool.Query(ctx,
		`SELECT family_id, id, full_name, email FROM parents WHERE family_id = ANY($1)`+memberFilter, ids)
	if err != nil {
		return nil, err
	}
	for prow.Next() {
		var fid uuid.UUID
		var p parentSummaryDTO
		if err := prow.Scan(&fid, &p.ParentID, &p.FullName, &p.Email); err != nil {
			prow.Close()
			return nil, err
		}
		out[index[fid]].Parents = append(out[index[fid]].Parents, p)
	}
	prow.Close()
	if err := prow.Err(); err != nil {
		return nil, err
	}

	crow, err := s.pool.Query(ctx,
		`SELECT family_id, id, name, gender, date_of_birth, city, school, email, password_hash IS NOT NULL
		 FROM children WHERE family_id = ANY($1)`+memberFilter, ids)
	if err != nil {
		return nil, err
	}
	defer crow.Close()
	for crow.Next() {
		var fid uuid.UUID
		var c childSummaryDTO
		var dob time.Time
		if err := crow.Scan(&fid, &c.ChildID, &c.Name, &c.Gender, &dob, &c.City, &c.School, &c.Email, &c.HasLogin); err != nil {
			return nil, err
		}
		c.DateOfBirth = Date{Time: dob}
		out[index[fid]].Children = append(out[index[fid]].Children, c)
	}
	return out, crow.Err()
}

// deactivateFamily soft-deletes the family and all its active members with
// one shared timestamp, so reactivateFamily can tell them apart from members
// deactivated separately. Reports false when there's no active family.
func (s *store) deactivateFamily(ctx context.Context, familyID, adminID uuid.UUID) (bool, error) {
	found := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		at := now()
		tag, err := tx.Exec(ctx,
			`UPDATE families SET is_deleted = true, deleted_at = $2, deleted_by = $3 WHERE id = $1 AND NOT is_deleted`,
			familyID, at, adminID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		found = true
		for _, table := range []string{"parents", "children"} {
			if _, err := tx.Exec(ctx,
				`UPDATE `+table+` SET is_deleted = true, deleted_at = $2, deleted_by = $3 WHERE family_id = $1 AND NOT is_deleted`,
				familyID, at, adminID); err != nil {
				return err
			}
		}
		return nil
	})
	return found, err
}

// reactivateFamily undoes deactivateFamily, restoring only the members that
// were deactivated in the same cascade. Reports false when the family isn't
// deactivated (a family retired by a link can't be reactivated).
// errEmailTaken when a member's email has meanwhile been registered again.
func (s *store) reactivateFamily(ctx context.Context, familyID uuid.UUID) (bool, error) {
	found := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var deletedAt *time.Time
		var deletedBy *uuid.UUID
		err := tx.QueryRow(ctx,
			`SELECT deleted_at, deleted_by FROM families WHERE id = $1 AND is_deleted AND retired_at IS NULL FOR UPDATE`, familyID).
			Scan(&deletedAt, &deletedBy)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		found = true
		if _, err := tx.Exec(ctx,
			`UPDATE families SET is_deleted = false, deleted_at = NULL, deleted_by = NULL WHERE id = $1`, familyID); err != nil {
			return err
		}
		for _, table := range []string{"parents", "children"} {
			if _, err := tx.Exec(ctx,
				`UPDATE `+table+` SET is_deleted = false, deleted_at = NULL, deleted_by = NULL
				 WHERE family_id = $1 AND is_deleted
				   AND deleted_at IS NOT DISTINCT FROM $2 AND deleted_by IS NOT DISTINCT FROM $3`,
				familyID, deletedAt, deletedBy); err != nil {
				return mapUniqueViolation(err)
			}
		}
		return nil
	})
	return found, err
}
