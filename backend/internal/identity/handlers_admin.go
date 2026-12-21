package identity

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/password"
)

// ---------------------------------------------------------------- admin & partner login

func (s *Service) adminLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, "Email and password are required.")
		return
	}
	a, err := s.store.adminByEmail(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if a == nil || !password.Verify(a.PasswordHash, body.Password) {
		httpx.Error(w, http.StatusUnauthorized, "Incorrect email or password.")
		return
	}
	token, err := s.tokens.IssueAdmin(a.ID, a.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, adminAccountDTO{AdminID: a.ID, FullName: a.Name, Email: a.Email, Token: token})
}

// partnerLogin: a wrong email/password is a bare 401 (no body), as in .NET.
func (s *Service) partnerLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, "Email and password are required.")
		return
	}
	p, err := s.store.partnerByEmail(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if p == nil || !password.Verify(p.PasswordHash, body.Password) {
		httpx.Status(w, http.StatusUnauthorized)
		return
	}
	token, err := s.tokens.IssuePartner(p.ID, p.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, partnerAccountDTO{PartnerID: p.ID, Name: p.Name, Email: p.Email, Token: token})
}

// ---------------------------------------------------------------- admin account directory

func requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	if !auth.IsAdmin(r) {
		httpx.Status(w, http.StatusForbidden)
		return false
	}
	return true
}

func (s *Service) adminFamilies(w http.ResponseWriter, r *http.Request) {
	s.listFamilies(w, r, false)
}

func (s *Service) adminDeactivatedFamilies(w http.ResponseWriter, r *http.Request) {
	s.listFamilies(w, r, true)
}

func (s *Service) listFamilies(w http.ResponseWriter, r *http.Request, deactivated bool) {
	if !requireAdmin(w, r) {
		return
	}
	list, err := s.store.families(r.Context(), deactivated)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

// adminDeactivateFamily soft-deletes the family with its parents and
// children. Their logins then fail exactly like a wrong password would.
func (s *Service) adminDeactivateFamily(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	familyID, ok := httpx.PathUUID(w, r, "familyId")
	if !ok {
		return
	}
	found, err := s.store.deactivateFamily(r.Context(), familyID, adminID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Family '%s' was not found.", familyID))
		return
	}
	httpx.NoContent(w)
}

func (s *Service) adminReactivateFamily(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	familyID, ok := httpx.PathUUID(w, r, "familyId")
	if !ok {
		return
	}
	found, err := s.store.reactivateFamily(r.Context(), familyID)
	if errors.Is(err, errEmailTaken) {
		httpx.Error(w, http.StatusConflict,
			"Ailəni bərpa etmək olmur: üzvlərindən birinin e-poçtu artıq başqa hesabda istifadə olunur.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Family '%s' was not found.", familyID))
		return
	}
	httpx.NoContent(w)
}

func (s *Service) adminUpdateParent(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	parentID, ok := httpx.PathUUID(w, r, "parentId")
	if !ok {
		return
	}
	var body struct{ FullName string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	name := strings.TrimSpace(body.FullName)
	if name == "" {
		httpx.Error(w, http.StatusBadRequest, "Full name is required.")
		return
	}
	updated, err := s.store.updateParentName(r.Context(), parentID, name)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !updated {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Parent '%s' was not found.", parentID))
		return
	}
	httpx.NoContent(w)
}

func (s *Service) adminUpdateChild(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	childID, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return
	}
	// school is optional: only a present key changes it (null or "" clears it).
	var body struct {
		Name   string         `json:"name"`
		City   string         `json:"city"`
		School optionalSchool `json:"school"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	name, city := strings.TrimSpace(body.Name), strings.TrimSpace(body.City)
	if name == "" || city == "" {
		httpx.Error(w, http.StatusBadRequest, "Name and city are required.")
		return
	}
	school, msg := normalizeSchool(body.School.Value)
	if msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	updated, err := s.store.updateChildInfo(r.Context(), childID, name, city, body.School.Set, school)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !updated {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", childID))
		return
	}
	httpx.NoContent(w)
}

// SeedAdmin creates the admin account if none has that email. Optional: the
// shared database already has it from the .NET backend; this matters only for
// a fresh database. The password comes from the environment, never the code.
func (s *Service) SeedAdmin(ctx context.Context, fullName, email, plainPassword string) (bool, error) {
	hash, err := password.Hash(plainPassword)
	if err != nil {
		return false, err
	}
	return s.store.seedAdmin(ctx, fullName, normalizeEmail(email), hash)
}
