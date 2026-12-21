package identity

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/platform/db"
)

// Separate child accounts: email uniqueness across parents and children,
// invite codes, and linking/unlinking (moving people between families).

var (
	errEmailTaken    = errors.New("email already registered")
	errCodeCollision = errors.New("invite code collision")
	errNoLogin       = errors.New("child has no login")
)

// mapUniqueViolation turns a unique-index violation on an email or invite
// code index into errEmailTaken / errCodeCollision.
func mapUniqueViolation(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		switch {
		case strings.Contains(pg.ConstraintName, "email"):
			return errEmailTaken
		case strings.Contains(pg.ConstraintName, "invite_code"):
			return errCodeCollision
		}
	}
	return err
}

// withCodeRetry runs fn with a fresh invite code until it doesn't collide.
func withCodeRetry(fn func(code string) error) error {
	for range 5 {
		if err := fn(newInviteCode()); !errors.Is(err, errCodeCollision) {
			return err
		}
	}
	return errCodeCollision
}

// claimEmail serialises account creation per email (a transaction-scoped
// advisory lock, so two signups with one email can't both pass the check)
// and fails with errEmailTaken when an active parent or child has it.
// email must already be normalised (trimmed, lower-case).
func claimEmail(ctx context.Context, tx pgx.Tx, email string) error {
	if _, err := tx.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended('simart-account-email:' || $1::text, 0))`, email); err != nil {
		return err
	}
	var taken bool
	if err := tx.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM parents WHERE lower(email) = $1 AND NOT is_deleted)
		     OR EXISTS(SELECT 1 FROM children WHERE lower(email) = $1 AND NOT is_deleted)`, email).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return errEmailTaken
	}
	return nil
}

// codeTaken checks the code against both tables (each table's own unique
// index covers its side; this covers the other).
func codeTaken(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, code string) error {
	var taken bool
	if err := q.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM parents WHERE invite_code = $1)
		     OR EXISTS(SELECT 1 FROM children WHERE invite_code = $1)`, code).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return errCodeCollision
	}
	return nil
}

// createChildAccount creates a new parentless family with the child in it.
func (s *store) createChildAccount(ctx context.Context, c child) error {
	return withCodeRetry(func(code string) error {
		return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
			if err := claimEmail(ctx, tx, *c.Email); err != nil {
				return err
			}
			if err := codeTaken(ctx, tx, code); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`INSERT INTO families (id, created_at, is_deleted) VALUES ($1, $2, false)`, c.FamilyID, now()); err != nil {
				return err
			}
			_, err := tx.Exec(ctx,
				`INSERT INTO children (id, family_id, name, avatar_emoji, gender, date_of_birth, city, school, pin_hash,
				                       email, password_hash, invite_code, is_deleted)
				 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, false)`,
				c.ID, c.FamilyID, c.Name, c.AvatarEmoji, c.Gender, c.DateOfBirth, c.City, c.School, c.PinHash,
				c.Email, c.PasswordHash, code)
			return mapUniqueViolation(err)
		})
	})
}

// childAccountByEmail is an active child with its own login.
func (s *store) childAccountByEmail(ctx context.Context, email string) (*child, error) {
	return scanChild(s.pool.QueryRow(ctx,
		`SELECT `+childCols+` FROM children
		 WHERE lower(email) = $1 AND password_hash IS NOT NULL AND NOT is_deleted LIMIT 1`, email))
}

type familyParent struct {
	ParentID uuid.UUID `json:"parentId"`
	FullName string    `json:"fullName"`
}

// parentsOfFamily lists the family's active parents (oldest id first).
func (s *store) parentsOfFamily(ctx context.Context, familyID uuid.UUID) ([]familyParent, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, full_name FROM parents WHERE family_id = $1 AND NOT is_deleted ORDER BY id`, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []familyParent{}
	for rows.Next() {
		var p familyParent
		if err := rows.Scan(&p.ParentID, &p.FullName); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *store) familyHasParent(ctx context.Context, familyID uuid.UUID) (bool, error) {
	var has bool
	err := s.pool.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM parents WHERE family_id = $1 AND NOT is_deleted)`, familyID).Scan(&has)
	return has, err
}

// ---------------------------------------------------------------- invite codes

// inviteTable is "parents" or "children" — never user input.
func inviteTable(kind string) string {
	if kind == "parent" {
		return "parents"
	}
	return "children"
}

// ensureInviteCode returns the account's code, creating one if it has none
// (parents from before invite codes). "" when the account doesn't exist.
func (s *store) ensureInviteCode(ctx context.Context, kind string, id uuid.UUID) (string, error) {
	table := inviteTable(kind)
	var current *string
	err := s.pool.QueryRow(ctx,
		`SELECT invite_code FROM `+table+` WHERE id = $1 AND NOT is_deleted`, id).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if current != nil {
		return *current, nil
	}
	return s.setInviteCode(ctx, kind, id, true)
}

// setInviteCode writes a new code. onlyIfMissing keeps a code another
// request set in the meantime (and returns that one).
func (s *store) setInviteCode(ctx context.Context, kind string, id uuid.UUID, onlyIfMissing bool) (string, error) {
	table := inviteTable(kind)
	cond := ``
	if onlyIfMissing {
		cond = ` AND invite_code IS NULL`
	}
	var out string
	err := withCodeRetry(func(code string) error {
		if err := codeTaken(ctx, s.pool, code); err != nil {
			return err
		}
		tag, err := s.pool.Exec(ctx,
			`UPDATE `+table+` SET invite_code = $2 WHERE id = $1 AND NOT is_deleted`+cond, id, code)
		if err != nil {
			return mapUniqueViolation(err)
		}
		if tag.RowsAffected() > 0 {
			out = code
		}
		return nil
	})
	if err != nil || out != "" || !onlyIfMissing {
		return out, err
	}
	// Lost the race to another request: read the code it set.
	var current *string
	err = s.pool.QueryRow(ctx, `SELECT invite_code FROM `+table+` WHERE id = $1`, id).Scan(&current)
	if err != nil || current == nil {
		return "", err
	}
	return *current, nil
}

type inviteOwner struct {
	Kind     string // "parent" | "child"
	ID       uuid.UUID
	FamilyID uuid.UUID
	Name     string
}

// inviteOwnerByCode finds the active account with this (normalised) code.
func (s *store) inviteOwnerByCode(ctx context.Context, code string) (*inviteOwner, error) {
	var o inviteOwner
	err := s.pool.QueryRow(ctx,
		`SELECT 'parent', id, family_id, full_name FROM parents WHERE invite_code = $1 AND NOT is_deleted
		 UNION ALL
		 SELECT 'child', id, family_id, name FROM children
		 WHERE invite_code = $1 AND password_hash IS NOT NULL AND NOT is_deleted
		 LIMIT 1`, code).Scan(&o.Kind, &o.ID, &o.FamilyID, &o.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &o, err
}

// ---------------------------------------------------------------- linking

type linkPlan int

const (
	planMoveChild        linkPlan = iota + 1 // the child joins the parent's family
	planMoveParent                           // the parent joins the child's family as its 2nd parent
	planAlreadyLinked                        // same family already
	planFamilyFull                           // the child's family already has 2 parents
	planBothHaveFamilies                     // both sides have families with other members
)

// decideLink applies the user's rules. fc* describe the child's family
// (fcOtherChildren excludes the child itself), fp* the parent's family
// (fpParents includes the parent itself).
func decideLink(sameFamily bool, fcParents, fcOtherChildren, fpParents, fpChildren int) linkPlan {
	switch {
	case sameFamily:
		return planAlreadyLinked
	case fcParents == 0:
		return planMoveChild
	case fcParents >= 2:
		return planFamilyFull
	case fcParents == 1 && fpParents == 1 && fpChildren == 0:
		return planMoveParent
	default:
		return planBothHaveFamilies
	}
}

type linkConflict struct{ plan linkPlan }

func (e linkConflict) Error() string { return "link refused" }

// link joins a child account and a parent into one family, in one
// transaction. Locks: both families (ordered by id), then the parent row,
// then the child row — the same family-before-members order deactivateFamily
// uses — so two links at once can't both see room for a 2nd parent.
// Returns errNotFound when either account is gone, linkConflict when refused.
func (s *store) link(ctx context.Context, childID, parentID uuid.UUID) (linkPlan, error) {
	for range 3 {
		var fc, fp uuid.UUID
		if err := s.pool.QueryRow(ctx,
			`SELECT family_id FROM children WHERE id = $1 AND password_hash IS NOT NULL AND NOT is_deleted`, childID).Scan(&fc); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return 0, errNotFound
			}
			return 0, err
		}
		if err := s.pool.QueryRow(ctx,
			`SELECT family_id FROM parents WHERE id = $1 AND NOT is_deleted`, parentID).Scan(&fp); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return 0, errNotFound
			}
			return 0, err
		}
		if fc == fp {
			return planAlreadyLinked, linkConflict{planAlreadyLinked}
		}

		var plan linkPlan
		moved := false // false: a family changed under us, retry
		err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx,
				`SELECT id FROM families WHERE id = ANY($1) AND NOT is_deleted ORDER BY id FOR UPDATE`, []uuid.UUID{fc, fp})
			if err != nil {
				return err
			}
			locked := 0
			for rows.Next() {
				locked++
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
			if locked != 2 {
				return nil // a family was retired or deactivated meanwhile: retry reads
			}
			var pNow, cNow uuid.UUID
			if err := tx.QueryRow(ctx,
				`SELECT family_id FROM parents WHERE id = $1 AND NOT is_deleted FOR UPDATE`, parentID).Scan(&pNow); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errNotFound
				}
				return err
			}
			if err := tx.QueryRow(ctx,
				`SELECT family_id FROM children WHERE id = $1 AND NOT is_deleted FOR UPDATE`, childID).Scan(&cNow); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errNotFound
				}
				return err
			}
			if pNow != fp || cNow != fc {
				return nil
			}
			moved = true

			var fcParents, fcOtherChildren, fpParents, fpChildren int
			if err := tx.QueryRow(ctx,
				`SELECT (SELECT count(*) FROM parents  WHERE family_id = $1 AND NOT is_deleted),
				        (SELECT count(*) FROM children WHERE family_id = $1 AND NOT is_deleted AND id <> $3),
				        (SELECT count(*) FROM parents  WHERE family_id = $2 AND NOT is_deleted),
				        (SELECT count(*) FROM children WHERE family_id = $2 AND NOT is_deleted)`,
				fc, fp, childID).Scan(&fcParents, &fcOtherChildren, &fpParents, &fpChildren); err != nil {
				return err
			}
			plan = decideLink(false, fcParents, fcOtherChildren, fpParents, fpChildren)
			at := now()
			switch plan {
			case planMoveChild:
				if err := moveChild(ctx, tx, childID, fp); err != nil {
					return err
				}
				if fcOtherChildren == 0 {
					return retireFamily(ctx, tx, fc, fp, at)
				}
				return nil
			case planMoveParent:
				if _, err := tx.Exec(ctx, `UPDATE parents SET family_id = $2 WHERE id = $1`, parentID, fc); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx,
					`UPDATE guide_progress SET family_id = $2 WHERE subject = 'parent' AND subject_id = $1`, parentID, fc); err != nil {
					return err
				}
				return retireFamily(ctx, tx, fp, fc, at)
			default:
				return linkConflict{plan}
			}
		})
		if err != nil {
			return plan, err
		}
		if moved {
			return plan, nil
		}
	}
	return 0, errors.New("link: families kept changing")
}

// moveChild moves a child and its family-keyed rows into another family.
// Everything else about a child (habits, XP, games, exams, chats, …) is keyed
// by child_id and follows it automatically.
func moveChild(ctx context.Context, tx pgx.Tx, childID, toFamily uuid.UUID) error {
	if _, err := tx.Exec(ctx, `UPDATE children SET family_id = $2 WHERE id = $1`, childID, toFamily); err != nil {
		return err
	}
	_, err := tx.Exec(ctx,
		`UPDATE guide_progress SET family_id = $2 WHERE subject = 'child' AND subject_id = $1`, childID, toFamily)
	return err
}

// retireFamily soft-deletes a family a link emptied, marked so it never
// shows in the admin's "deactivated" list and can't be reactivated. Its
// parent-created custom habits (family service) stay behind with it.
func retireFamily(ctx context.Context, tx pgx.Tx, familyID, mergedInto uuid.UUID, at time.Time) error {
	_, err := tx.Exec(ctx,
		`UPDATE families SET is_deleted = true, deleted_at = $2, deleted_by = NULL, retired_at = $2, merged_into = $3
		 WHERE id = $1`, familyID, at, mergedInto)
	return err
}

// unlink moves a child with its own login out of familyID into a new
// parentless family. errNotFound when the child isn't an active member,
// errNoLogin when it has no login of its own.
func (s *store) unlink(ctx context.Context, familyID, childID uuid.UUID) error {
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var fid uuid.UUID
		if err := tx.QueryRow(ctx,
			`SELECT id FROM families WHERE id = $1 AND NOT is_deleted FOR UPDATE`, familyID).Scan(&fid); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errNotFound
			}
			return err
		}
		var hasLogin bool
		if err := tx.QueryRow(ctx,
			`SELECT password_hash IS NOT NULL FROM children WHERE id = $1 AND family_id = $2 AND NOT is_deleted FOR UPDATE`,
			childID, familyID).Scan(&hasLogin); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return errNotFound
			}
			return err
		}
		if !hasLogin {
			return errNoLogin
		}
		newFamily := uuid.New()
		if _, err := tx.Exec(ctx,
			`INSERT INTO families (id, created_at, is_deleted) VALUES ($1, $2, false)`, newFamily, now()); err != nil {
			return err
		}
		return moveChild(ctx, tx, childID, newFamily)
	})
}

// applyProfileChangeNow is the profile change of a child with no parent to
// approve it: applied at once and recorded as approved. Any older pending
// request (from before an unlink) is closed as rejected.
func (s *store) applyProfileChangeNow(ctx context.Context, d profileChangeRequestDTO) error {
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE child_profile_change_requests SET status = 'rejected', resolved_at = $2
			 WHERE child_id = $1 AND status = 'pending'`, d.ChildID, d.RequestedAt); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO child_profile_change_requests
			 (id, child_id, new_name, new_avatar_emoji, school_change, new_school, status, requested_at, resolved_at)
			 VALUES ($1, $2, $3, $4, $5, $6, 'approved', $7, $7)`,
			d.ID, d.ChildID, d.NewName, d.NewAvatarEmoji, d.ChangesSchool, d.NewSchool, d.RequestedAt); err != nil {
			return err
		}
		_, err := tx.Exec(ctx,
			`UPDATE children SET name = $2, avatar_emoji = $3, school = CASE WHEN $4 THEN $5 ELSE school END
			 WHERE id = $1 AND NOT is_deleted`,
			d.ChildID, d.NewName, d.NewAvatarEmoji, d.ChangesSchool, d.NewSchool)
		return err
	})
}
