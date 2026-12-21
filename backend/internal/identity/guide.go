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
// Parent-only: a child account's token gets 403.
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

// guideCaller checks {familyId} against the caller: a parent token for that
// family (self = the parent), or a child account whose current family it is
// (self = the child, and selfIsChild).
func (s *Service) guideCaller(w http.ResponseWriter, r *http.Request) (familyID, self uuid.UUID, selfIsChild, ok bool) {
	childID, isChild := auth.ChildID(r)
	if !isChild {
		familyID, ok = ownFamilyPath(w, r)
		if !ok {
			return
		}
		self, ok = auth.Subject(r)
		if !ok {
			httpx.Status(w, http.StatusForbidden)
		}
		return
	}
	familyID, ok = httpx.PathUUID(w, r, "familyId")
	if !ok {
		return
	}
	c, err := s.store.childByID(r.Context(), childID)
	if err != nil {
		httpx.Internal(w, r, err)
		return familyID, self, true, false
	}
	if c == nil || c.FamilyID != familyID {
		httpx.Status(w, http.StatusForbidden)
		return familyID, self, true, false
	}
	return familyID, childID, true, true
}

func (s *Service) getGuide(w http.ResponseWriter, r *http.Request) {
	familyID, self, selfIsChild, ok := s.guideCaller(w, r)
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
	parentID := self
	if selfIsChild {
		parentID = uuid.Nil
	}
	state, err := s.store.guideState(ctx, familyID, parentID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if selfIsChild {
		// A child sees its own entry only.
		own := []childGuideEntryDTO{}
		for _, c := range state.Children {
			if c.ChildID == self {
				own = append(own, c)
			}
		}
		state.Children = own
	}
	httpx.JSON(w, http.StatusOK, state)
}

func (s *Service) putGuide(w http.ResponseWriter, r *http.Request) {
	familyID, self, selfIsChild, ok := s.guideCaller(w, r)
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
	if selfIsChild && (body.Subject != "child" || childID != self) {
		httpx.Status(w, http.StatusForbidden) // a child writes its own entry only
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
		// The calling parent's own entry (a family can have two parents).
		p, err := s.store.parentByID(ctx, self)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if p == nil || p.FamilyID != familyID {
			httpx.Error(w, http.StatusNotFound, fmt.Sprintf("No parent was found for family '%s'.", familyID))
			return
		}
		subjectID = p.ID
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

// guideState lists the entry of the given parent (uuid.Nil: none) and of the
// family's active children; deactivated (soft-deleted) people are left out.
func (s *store) guideState(ctx context.Context, familyID, parentID uuid.UUID) (guideStateDTO, error) {
	out := guideStateDTO{Children: []childGuideEntryDTO{}}

	var p guideEntryDTO
	err := s.pool.QueryRow(ctx,
		`SELECT g.version, g.status, g.updated_at
		 FROM guide_progress g
		 JOIN parents p ON p.id = g.subject_id
		 WHERE g.subject = 'parent' AND g.subject_id = $2 AND p.family_id = $1 AND NOT p.is_deleted`,
		familyID, parentID).Scan(&p.Version, &p.Status, &p.UpdatedAt)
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
