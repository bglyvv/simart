package identity

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/password"
)

var fourDigits = regexp.MustCompile(`^[0-9]{4}$`)

// validOptionalPin: signup's PIN is optional since the family gate was
// removed (2026-12-22). "" means no PIN; anything else must be 4 digits.
func validOptionalPin(pin string) bool { return pin == "" || fourDigits.MatchString(pin) }

// optionalPinHash hashes a signup PIN, or returns nil for "" (no PIN).
func optionalPinHash(pin string) (*string, error) {
	if pin == "" {
		return nil, nil
	}
	h, err := password.Hash(pin)
	if err != nil {
		return nil, err
	}
	return &h, nil
}

const resetTokenLifetime = time.Hour

func normalizeEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func blank(s string) bool { return strings.TrimSpace(s) == "" }

// ---------------------------------------------------------------- signup / login

func (s *Service) signup(w http.ResponseWriter, r *http.Request) {
	var body struct{ FullName, Email, Password, Pin string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	switch {
	case blank(body.FullName):
		httpx.Error(w, http.StatusBadRequest, "fullName is required.")
		return
	case blank(body.Email) || !strings.Contains(body.Email, "@"):
		httpx.Error(w, http.StatusBadRequest, "A valid email is required.")
		return
	case blank(body.Password) || len([]rune(body.Password)) < 6:
		httpx.Error(w, http.StatusBadRequest, "Password must be at least 6 characters.")
		return
	case !validOptionalPin(body.Pin):
		httpx.Error(w, http.StatusBadRequest, msgPinInvalid)
		return
	}

	ctx := r.Context()
	email := normalizeEmail(body.Email)
	passwordHash, err := password.Hash(body.Password)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	pinHash, err := optionalPinHash(body.Pin)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	familyID := uuid.New()
	p := parent{ID: uuid.New(), FamilyID: familyID, FullName: strings.TrimSpace(body.FullName), Email: email,
		PasswordHash: passwordHash, PinHash: pinHash}
	// The email must be free among parents AND child accounts; checked under
	// a per-email lock inside the transaction, so two signups can't race.
	err = s.store.createFamily(ctx, familyID, p)
	if errors.Is(err, errEmailTaken) {
		// English on purpose: the frontend maps "already registered".
		httpx.Error(w, http.StatusConflict, fmt.Sprintf("Email '%s' is already registered.", email))
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Auto-login: signup returns a usable token straight away.
	token, err := s.tokens.IssueFamily(familyID, p.ID, p.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/identity/families/"+familyID.String(),
		familyAccountDTO{FamilyID: familyID, ParentID: p.ID, FullName: p.FullName, Email: p.Email, Token: token})
}

func (s *Service) login(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, "Email and password are required.")
		return
	}
	p, err := s.store.parentByEmail(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Same message for "no such email" and "wrong password": no account enumeration.
	if p == nil || !password.Verify(p.PasswordHash, body.Password) {
		httpx.Error(w, http.StatusUnauthorized, "Incorrect email or password.")
		return
	}
	token, err := s.tokens.IssueFamily(p.FamilyID, p.ID, p.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK,
		familyAccountDTO{FamilyID: p.FamilyID, ParentID: p.ID, FullName: p.FullName, Email: p.Email, Token: token})
}

// ---------------------------------------------------------------- password reset

// forgotPassword always answers 204, whether or not the email has an
// account, so it can't be used to find out which emails are registered.
// kind "teacher" resets a teacher's password (any status but not deactivated:
// the status check stays at login), "partner" a partner's (any status); any
// other kind a parent's or a child account's, whichever has the email (see
// familyAccountForReset). Every kind shares one rate limit: 20 per client IP and 5 per email
// an hour, then 429.
func (s *Service) forgotPassword(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Kind string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if body.Kind != "" && body.Kind != resetKindParent && body.Kind != resetKindChild &&
		body.Kind != resetKindTeacher && body.Kind != resetKindPartner {
		httpx.Error(w, http.StatusBadRequest, msgKindInvalid)
		return
	}
	if blank(body.Email) || !strings.Contains(body.Email, "@") {
		httpx.Error(w, http.StatusBadRequest, "A valid email is required.")
		return
	}
	ctx := r.Context()
	email := normalizeEmail(body.Email)
	// Counted whether or not the email has an account, so a 429 tells nothing.
	if !s.forgotLimitIP.Allow(httpx.ClientIP(r)) || !s.forgotLimitEmail.Allow(email) {
		httpx.Error(w, http.StatusTooManyRequests, msgTooManyAttempts)
		return
	}
	var owner resetOwner
	var toEmail, name string
	switch body.Kind {
	case resetKindTeacher:
		t, err := s.store.teacherForReset(ctx, email)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if t != nil {
			owner.TeacherID, toEmail, name = &t.ID, t.Email, t.Name
		}
	case resetKindPartner:
		p, err := s.store.partnerForReset(ctx, email)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if p != nil {
			owner.PartnerID, toEmail, name = &p.ID, p.Email, p.Name
		}
	default:
		p, c, err := familyAccountForReset(body.Kind,
			func() (*parent, error) { return s.store.parentByEmail(ctx, email) },
			func() (*child, error) { return s.store.childAccountByEmail(ctx, email) })
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		switch {
		case p != nil:
			owner.ParentID, toEmail, name = &p.ID, p.Email, p.FullName
		case c != nil:
			owner.ChildID, toEmail, name = &c.ID, *c.Email, c.Name
		}
	}
	if owner.empty() {
		httpx.NoContent(w)
		return
	}
	raw, err := newResetToken()
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if err := s.store.insertResetToken(ctx, owner, hashResetToken(raw), now().Add(resetTokenLifetime)); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if err := s.mailer.send(ctx, toEmail, name, raw, owner.kind()); err != nil {
		httpx.Internal(w, r, fmt.Errorf("send reset email: %w", err))
		return
	}
	httpx.NoContent(w)
}

// familyAccountForReset finds the parent or child account behind an email. An
// email is unique across the two, so a wrong pick of kind still finds the
// account: the picked kind is looked up first, then the other. An unknown
// email costs both lookups for either kind. At most one result is set.
func familyAccountForReset(kind string, findParent func() (*parent, error), findChild func() (*child, error)) (p *parent, c *child, err error) {
	if kind == resetKindChild {
		if c, err = findChild(); err == nil && c == nil {
			p, err = findParent()
		}
		return p, c, err
	}
	if p, err = findParent(); err == nil && p == nil {
		c, err = findChild()
	}
	return p, c, err
}

const (
	resetKindParent  = "parent"
	resetKindChild   = "child"
	resetKindTeacher = "teacher"
	resetKindPartner = "partner"
)

// resetPasswordProblem is the new-password rule for a reset: a teacher's or
// partner's token needs the 8-character rule (Azerbaijani text); anything
// else, including an unknown token, keeps the family rule and its old text,
// so parent and child resets answer exactly as before.
func resetPasswordProblem(t *resetToken, newPassword string) string {
	if t != nil && (t.TeacherID != nil || t.PartnerID != nil) {
		return teacherPasswordProblem(newPassword)
	}
	if blank(newPassword) || len([]rune(newPassword)) < 6 {
		return "Password must be at least 6 characters."
	}
	return ""
}

func (s *Service) resetPassword(w http.ResponseWriter, r *http.Request) {
	var body struct{ Token, NewPassword string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Token) {
		httpx.Error(w, http.StatusBadRequest, "token is required.")
		return
	}
	ctx := r.Context()
	t, err := s.store.resetTokenByHash(ctx, hashResetToken(body.Token))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if msg := resetPasswordProblem(t, body.NewPassword); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	// One message for unknown, used and expired tokens alike.
	if t == nil || t.UsedAt != nil || t.ExpiresAt.Before(now()) {
		httpx.Error(w, http.StatusBadRequest, "This reset link is invalid or has expired.")
		return
	}
	hash, err := password.Hash(body.NewPassword)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if err := s.store.resetPassword(ctx, *t, hash); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// newResetToken is 256 random bits, URL-safe base64. Only its hash is stored.
func newResetToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// hashResetToken matches .NET's Convert.ToHexString(SHA256(utf8)) — uppercase
// hex — so tokens issued by either backend look up the same row.
func hashResetToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return strings.ToUpper(hex.EncodeToString(sum[:]))
}

// ---------------------------------------------------------------- children

func (s *Service) getChildren(w http.ResponseWriter, r *http.Request) {
	familyID, ok := httpx.PathUUID(w, r, "familyId")
	if !ok {
		return
	}
	if caller, ok := auth.FamilyID(r); !ok || caller != familyID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	children, err := s.store.childrenOfFamily(r.Context(), familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	out := make([]childDTO, len(children))
	for i, c := range children {
		out[i] = c.dto()
	}
	httpx.JSON(w, http.StatusOK, out)
}

// ownedChild loads an active child and checks it belongs to the caller's
// family, writing 403/404 the way the .NET handlers did. A child account's
// token passes for its own child id only.
func (s *Service) ownedChild(w http.ResponseWriter, r *http.Request) (*child, bool) {
	if self, ok := auth.ChildID(r); ok {
		childID, ok := httpx.PathUUID(w, r, "childId")
		if !ok {
			return nil, false
		}
		if childID != self {
			httpx.Status(w, http.StatusForbidden)
			return nil, false
		}
		c, err := s.store.childByID(r.Context(), childID)
		if err != nil {
			httpx.Internal(w, r, err)
			return nil, false
		}
		if c == nil {
			httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", childID))
			return nil, false
		}
		return c, true
	}
	familyID, ok := auth.FamilyID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	childID, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return nil, false
	}
	c, err := s.store.childByID(r.Context(), childID)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if c == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", childID))
		return nil, false
	}
	if c.FamilyID != familyID {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	return c, true
}

// ---------------------------------------------------------------- PINs

// verifyPin checks the caller's own parent PIN (parent tokens only: a child
// account's token never opens parent pages). A wrong PIN is a normal
// 200 {"valid": false}, not an error. A parent with no PIN is open (always
// valid), the same rule as a child.
func (s *Service) verifyPin(w http.ResponseWriter, r *http.Request) {
	parentID, ok := auth.Subject(r)
	if _, isParent := auth.FamilyID(r); !ok || !isParent {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var body struct{ Pin string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	p, err := s.store.parentByID(r.Context(), parentID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"valid": p != nil && (p.PinHash == nil || password.Verify(*p.PinHash, body.Pin))})
}

func (s *Service) changePin(w http.ResponseWriter, r *http.Request) {
	parentID, ok := auth.Subject(r)
	if _, isParent := auth.FamilyID(r); !ok || !isParent {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	var body struct{ CurrentPin, NewPin string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if !fourDigits.MatchString(body.NewPin) {
		httpx.Error(w, http.StatusBadRequest, msgPinInvalid)
		return
	}
	ctx := r.Context()
	p, err := s.store.parentByID(ctx, parentID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if p == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Parent '%s' was not found.", parentID))
		return
	}
	// A parent with no PIN sets one without a currentPin.
	if p.PinHash != nil {
		if blank(body.CurrentPin) {
			httpx.Error(w, http.StatusBadRequest, msgCurrentPinNeeded)
			return
		}
		if !password.Verify(*p.PinHash, body.CurrentPin) {
			httpx.Error(w, http.StatusBadRequest, msgCurrentPinWrong)
			return
		}
	}
	hash, err := password.Hash(body.NewPin)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if err := s.store.setParentPin(ctx, parentID, hash); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// verifyChildPin: a child with no PIN is open (always valid).
func (s *Service) verifyChildPin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Pin string }
	c, ok := s.ownedChild(w, r)
	if !ok || !httpx.Decode(w, r, &body) {
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"valid": c.PinHash == nil || password.Verify(*c.PinHash, body.Pin)})
}

// setChildPin: newPin null clears the PIN (parents only). A child account
// changing its own PIN must send its currentPin, and can't clear it.
func (s *Service) setChildPin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		NewPin     *string `json:"newPin"`
		CurrentPin string  `json:"currentPin"`
	}
	c, ok := s.ownedChild(w, r)
	if !ok || !httpx.Decode(w, r, &body) {
		return
	}
	if _, isChild := auth.ChildID(r); isChild {
		if body.NewPin == nil {
			httpx.Error(w, http.StatusBadRequest, msgPinInvalid)
			return
		}
		if c.PinHash != nil && !password.Verify(*c.PinHash, body.CurrentPin) {
			httpx.Error(w, http.StatusBadRequest, msgCurrentPinWrong)
			return
		}
	}
	var hash *string
	if body.NewPin != nil {
		if !fourDigits.MatchString(*body.NewPin) {
			httpx.Error(w, http.StatusBadRequest, msgPinInvalid)
			return
		}
		h, err := password.Hash(*body.NewPin)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		hash = &h
	}
	if err := s.store.setChildPin(r.Context(), c.ID, hash); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------- profile-change requests

func (s *Service) requestProfileChange(w http.ResponseWriter, r *http.Request) {
	var body profileChangeBody
	c, ok := s.ownedChild(w, r)
	if !ok || !httpx.Decode(w, r, &body) {
		return
	}
	newName, newAvatar, newSchool, msg := body.normalize()
	if msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
	changesSchool := body.NewSchool.Set
	ctx := r.Context()
	hasParent, err := s.store.familyHasParent(ctx, c.FamilyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !hasParent {
		// An unlinked child has no parent to approve: applied at once.
		d := profileChangeRequestDTO{ID: uuid.New(), ChildID: c.ID, CurrentName: c.Name, NewName: newName,
			NewAvatarEmoji: newAvatar, ChangesSchool: changesSchool, CurrentSchool: c.School, NewSchool: newSchool,
			Status: "approved", RequestedAt: now()}
		if err := s.store.applyProfileChangeNow(ctx, d); err != nil {
			httpx.Internal(w, r, err)
			return
		}
		httpx.Created(w, "/api/identity/profile-change-requests/"+d.ID.String(), d)
		return
	}
	pending, err := s.store.pendingRequestForChild(ctx, c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if pending != nil {
		httpx.Error(w, http.StatusConflict, "A profile change request is already pending for this child.")
		return
	}
	d := profileChangeRequestDTO{ID: uuid.New(), ChildID: c.ID, CurrentName: c.Name, NewName: newName,
		NewAvatarEmoji: newAvatar, ChangesSchool: changesSchool, CurrentSchool: c.School, NewSchool: newSchool,
		Status: "pending", RequestedAt: now()}
	if err := s.store.insertProfileRequest(ctx, d); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/identity/profile-change-requests/"+d.ID.String(), d)
}

// profileChangeBody: the name is required; newAvatarEmoji may be empty,
// missing or null, which removes the avatar ("" is stored). newSchool is
// optional, and only a present key changes the school (null or "" clears it).
type profileChangeBody struct {
	NewName        string         `json:"newName"`
	NewAvatarEmoji string         `json:"newAvatarEmoji"`
	NewSchool      optionalSchool `json:"newSchool"`
}

func (b profileChangeBody) normalize() (name, avatar string, school *string, msg string) {
	name, avatar = strings.TrimSpace(b.NewName), strings.TrimSpace(b.NewAvatarEmoji)
	if name == "" {
		return "", "", nil, msgNameRequired
	}
	if b.NewSchool.Set {
		if school, msg = normalizeSchool(b.NewSchool.Value); msg != "" {
			return "", "", nil, msg
		}
	}
	return name, avatar, school, ""
}

// pendingProfileChangeForChild: 204 when nothing is pending.
func (s *Service) pendingProfileChangeForChild(w http.ResponseWriter, r *http.Request) {
	c, ok := s.ownedChild(w, r)
	if !ok {
		return
	}
	pending, err := s.store.pendingRequestForChild(r.Context(), c.ID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if pending == nil {
		httpx.NoContent(w)
		return
	}
	httpx.JSON(w, http.StatusOK, pending)
}

func (s *Service) pendingProfileChangesForFamily(w http.ResponseWriter, r *http.Request) {
	familyID, ok := httpx.PathUUID(w, r, "familyId")
	if !ok {
		return
	}
	if caller, ok := auth.FamilyID(r); !ok || caller != familyID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	list, err := s.store.pendingRequestsForFamily(r.Context(), familyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) approveProfileChange(w http.ResponseWriter, r *http.Request) {
	s.resolveProfileChange(w, r, true)
}

func (s *Service) rejectProfileChange(w http.ResponseWriter, r *http.Request) {
	s.resolveProfileChange(w, r, false)
}

func (s *Service) resolveProfileChange(w http.ResponseWriter, r *http.Request, approve bool) {
	familyID, ok := auth.FamilyID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	requestID, ok := httpx.PathUUID(w, r, "requestId")
	if !ok {
		return
	}
	ctx := r.Context()
	req, err := s.store.profileRequestByID(ctx, requestID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if req == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Profile change request '%s' was not found.", requestID))
		return
	}
	c, err := s.store.childByID(ctx, req.ChildID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if c == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Child '%s' was not found.", req.ChildID))
		return
	}
	if c.FamilyID != familyID {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	if req.Status != "pending" {
		httpx.Error(w, http.StatusConflict, fmt.Sprintf("Profile change request '%s' has already been resolved.", requestID))
		return
	}
	if approve {
		err = s.store.approveProfileRequest(ctx, requestID)
	} else {
		err = s.store.rejectProfileRequest(ctx, requestID)
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	slog.InfoContext(ctx, "profile change request resolved", "request_id", requestID, "approved", approve)
	httpx.NoContent(w)
}
