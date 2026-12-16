package identity

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// The robot guide tour's "already seen" state, stored per person on the
// account (the family's parent and each child) in guide_progress. The
// frontend shows the tour again when the stored version is missing or lower
// than the tour's current version.

const maxGuideVersion = 1000

type guideEntryDTO struct {
	Version   int       `json:"version"`
	Status    string    `json:"status"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type childGuideEntryDTO struct {
	ChildID   uuid.UUID `json:"childId"`
	Version   int       `json:"version"`
	Status    string    `json:"status"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type guideStateDTO struct {
	Parent   *guideEntryDTO       `json:"parent"`
	Children []childGuideEntryDTO `json:"children"`
}

type guideUpdate struct {
	Subject string  `json:"subject"`
	ChildID *string `json:"childId"`
	Version int     `json:"version"`
	Status  string  `json:"status"`
}

// validate checks a PUT body without touching the database. It returns the
// parsed child id for subject "child" (uuid.Nil for "parent").
func (u guideUpdate) validate() (uuid.UUID, string) {
	var childID uuid.UUID
	switch u.Subject {
	case "parent":
	case "child":
		if u.ChildID == nil || *u.ChildID == "" {
			return uuid.Nil, "childId is required when subject is 'child'."
		}
		id, err := uuid.Parse(*u.ChildID)
		if err != nil {
			return uuid.Nil, "childId must be a GUID."
		}
		childID = id
	default:
		return uuid.Nil, "subject must be 'parent' or 'child'."
	}
	if u.Version < 1 || u.Version > maxGuideVersion {
		return uuid.Nil, fmt.Sprintf("version must be between 1 and %d.", maxGuideVersion)
	}
	if u.Status != "completed" && u.Status != "skipped" {
		return uuid.Nil, "status must be 'completed' or 'skipped'."
	}
	return childID, ""
}

// ownFamilyPath reads {familyId} and checks the caller's family token is for
// it (404 for a malformed id, 403 for another family or a non-family token).
func ownFamilyPath(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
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

func familyNotFound(w http.ResponseWriter, familyID uuid.UUID) {
	httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Family '%s' was not found.", familyID))
}

func (s *Service) getGuide(w http.ResponseWriter, r *http.Request) {
	familyID, ok := ownFamilyPath(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	exists, err := s.store.familyExists(ctx, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !exists {
		familyNotFound(w, familyID)
		return
	}
	state, err := s.store.guideState(ctx, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, state)
}

func (s *Service) putGuide(w http.ResponseWriter, r *http.Request) {
	familyID, ok := ownFamilyPath(w, r)
	if !ok {
		return
	}
	var body guideUpdate
	if !httpx.Decode(w, r, &body) {
		return
	}
	childID, msg := body.validate()
	if msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	exists, err := s.store.familyExists(ctx, familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !exists {
		familyNotFound(w, familyID)
		return
	}

	subjectID := childID
	if body.Subject == "parent" {
		id, err := s.store.parentIDOfFamily(ctx, familyID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if id == uuid.Nil {
			httpx.Error(w, http.StatusNotFound, fmt.Sprintf("No parent was found for family '%s'.", familyID))
			return
		}
		subjectID = id
	} else {
		c, err := s.store.childByID(ctx, childID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if c == nil || c.FamilyID != familyID {
			httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", childID))
			return
		}
	}
	if err := s.store.upsertGuide(ctx, body.Subject, subjectID, familyID, body.Version, body.Status); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------- store

// parentIDOfFamily is the family's active parent, or uuid.Nil.
func (s *store) parentIDOfFamily(ctx context.Context, familyID uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	err := s.pool.QueryRow(ctx,
		`SELECT id FROM parents WHERE family_id = $1 AND NOT is_deleted ORDER BY id LIMIT 1`, familyID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, nil
	}
	return id, err
}

func (s *store) upsertGuide(ctx context.Context, subject string, subjectID, familyID uuid.UUID, version int, status string) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO guide_progress (subject, subject_id, family_id, version, status, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (subject, subject_id) DO UPDATE
		 SET family_id = EXCLUDED.family_id, version = EXCLUDED.version,
		     status = EXCLUDED.status, updated_at = EXCLUDED.updated_at`,
		subject, subjectID, familyID, version, status, now())
	return err
}

// guideState lists the entries of the family's active parent and active
// children only; deactivated (soft-deleted) people are left out.
func (s *store) guideState(ctx context.Context, familyID uuid.UUID) (guideStateDTO, error) {
	out := guideStateDTO{Children: []childGuideEntryDTO{}}

	var p guideEntryDTO
	err := s.pool.QueryRow(ctx,
		`SELECT g.version, g.status, g.updated_at
		 FROM guide_progress g
		 JOIN parents p ON p.id = g.subject_id
		 WHERE g.subject = 'parent' AND p.family_id = $1 AND NOT p.is_deleted
		 ORDER BY g.updated_at DESC LIMIT 1`, familyID).Scan(&p.Version, &p.Status, &p.UpdatedAt)
	switch {
	case err == nil:
		out.Parent = &p
	case !errors.Is(err, pgx.ErrNoRows):
		return out, err
	}

	rows, err := s.pool.Query(ctx,
		`SELECT g.subject_id, g.version, g.status, g.updated_at
		 FROM guide_progress g
		 JOIN children c ON c.id = g.subject_id
		 WHERE g.subject = 'child' AND c.family_id = $1 AND NOT c.is_deleted
		 ORDER BY g.subject_id`, familyID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var c childGuideEntryDTO
		if err := rows.Scan(&c.ChildID, &c.Version, &c.Status, &c.UpdatedAt); err != nil {
			return out, err
		}
		out.Children = append(out.Children, c)
	}
	return out, rows.Err()
}
