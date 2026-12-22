package identity

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/password"
)

// Child accounts and linking (2026-12-21): a child signs up with its own
// email, password and PIN into a new parentless family, and is linked to a
// parent with an invite code (from either side). Every message here is
// Azerbaijani; the frontend shows them as they are.

const (
	msgNameRequired     = "Ad tələb olunur."
	msgEmailInvalid     = "Düzgün e-poçt ünvanı daxil edin."
	msgPasswordShort    = "Şifrə ən azı 6 simvol olmalıdır."
	msgPinInvalid       = "PIN 4 rəqəmdən ibarət olmalıdır."
	msgGenderInvalid    = "Cinsi seçin (oğlan və ya qız)."
	msgDobRequired      = "Doğum tarixini daxil edin."
	msgDobFuture        = "Doğum tarixi gələcəkdə ola bilməz."
	msgCityRequired     = "Şəhər tələb olunur."
	msgEmailTaken       = "Bu e-poçt artıq qeydiyyatdan keçib."
	msgLoginRequired    = "E-poçt və şifrə tələb olunur."
	msgTooManyAttempts  = "Çox cəhd edildi. Bir az sonra yenidən yoxlayın."
	msgCodeInvalid      = "Kod düzgün deyil. Kod 8 simvoldan ibarətdir, məsələn ABCD-2345."
	msgCodeNotFound     = "Bu kodla hesab tapılmadı."
	msgChildNeedsParent = "Uşaq hesabını yalnız valideynin kodu ilə bağlamaq olar."
	msgParentNeedsChild = "Valideyn hesabını yalnız uşağın kodu ilə bağlamaq olar."
	msgAlreadyLinked    = "Bu hesablar artıq bağlıdır."
	msgFamilyFull       = "Bu uşağın ailəsində artıq iki valideyn var."
	msgBothHaveFamilies = "Bağlamaq mümkün deyil: hər iki hesabın artıq başqa üzvləri olan ailəsi var."
	msgChildNotFound    = "Uşaq tapılmadı."
	msgUnlinkNoLogin    = "Yalnız öz hesabı olan uşağı ailədən ayırmaq olar."
	msgCurrentPinWrong  = "Hazırkı PIN yanlışdır."
	msgCurrentPinNeeded = "Hazırkı PIN tələb olunur."
	msgKindInvalid      = "kind 'parent', 'child', 'teacher' və ya 'partner' olmalıdır."
)

// codedError is {"error": …, "code": …}: a machine-readable code next to the
// Azerbaijani text, for answers the frontend branches on.
func codedError(w http.ResponseWriter, status int, message, code string) {
	httpx.JSON(w, status, map[string]string{"error": message, "code": code})
}

// ---------------------------------------------------------------- DTOs

type childAccountDTO struct {
	ChildID  uuid.UUID      `json:"childId"`
	FamilyID uuid.UUID      `json:"familyId"`
	Email    string         `json:"email"`
	Token    string         `json:"token,omitempty"`
	Child    childDTO       `json:"child"`
	Linked   bool           `json:"linked"`
	Parents  []familyParent `json:"parents"`
}

// parentMeDTO is GET /me for a parent. Token is a fresh token, always set:
// a link can move a parent to another family, and the old token names the
// old one.
type parentMeDTO struct {
	Kind     string         `json:"kind"` // "parent"
	ParentID uuid.UUID      `json:"parentId"`
	FamilyID uuid.UUID      `json:"familyId"`
	FullName string         `json:"fullName"`
	Email    string         `json:"email"`
	Token    string         `json:"token"`
	Children []childDTO     `json:"children"`
	Parents  []familyParent `json:"parents"`
}

// childMeDTO is GET /me for a child account: childAccountDTO without token.
type childMeDTO struct {
	Kind     string         `json:"kind"` // "child"
	ChildID  uuid.UUID      `json:"childId"`
	FamilyID uuid.UUID      `json:"familyId"`
	Email    string         `json:"email"`
	Child    childDTO       `json:"child"`
	Linked   bool           `json:"linked"`
	Parents  []familyParent `json:"parents"`
}

func (s *Service) childAccount(r *http.Request, c *child) (childAccountDTO, error) {
	parents, err := s.store.parentsOfFamily(r.Context(), c.FamilyID)
	if err != nil {
		return childAccountDTO{}, err
	}
	email := ""
	if c.Email != nil {
		email = *c.Email
	}
	return childAccountDTO{ChildID: c.ID, FamilyID: c.FamilyID, Email: email, Child: c.dto(),
		Linked: len(parents) > 0, Parents: parents}, nil
}

// ---------------------------------------------------------------- signup / login

type childSignupBody struct {
	Name        string  `json:"name"`
	Email       string  `json:"email"`
	Password    string  `json:"password"`
	Pin         string  `json:"pin"`         // optional: missing or "" = no PIN; otherwise 4 digits
	AvatarEmoji string  `json:"avatarEmoji"` // optional: empty, missing or null = no avatar, stored as ""
	Gender      string  `json:"gender"`
	DateOfBirth Date    `json:"dateOfBirth"`
	City        string  `json:"city"`
	School      *string `json:"school"` // optional
}

// validate returns the first problem, or "".
func (b childSignupBody) validate(today time.Time) string {
	switch {
	case blank(b.Name):
		return msgNameRequired
	case blank(b.Email) || !strings.Contains(b.Email, "@"):
		return msgEmailInvalid
	case len([]rune(b.Password)) < 6 || blank(b.Password):
		return msgPasswordShort
	case !validOptionalPin(b.Pin):
		return msgPinInvalid
	case b.Gender != "boy" && b.Gender != "girl":
		return msgGenderInvalid
	case b.DateOfBirth.Time.IsZero():
		return msgDobRequired
	case b.DateOfBirth.Time.After(today):
		return msgDobFuture
	case blank(b.City):
		return msgCityRequired
	}
	if _, msg := normalizeSchool(b.School); msg != "" {
		return msg
	}
	return ""
}

func (s *Service) childSignup(w http.ResponseWriter, r *http.Request) {
	var body childSignupBody
	if !httpx.Decode(w, r, &body) {
		return
	}
	if msg := body.validate(now()); msg != "" {
		httpx.Error(w, http.StatusBadRequest, msg)
		return
	}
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
	email := normalizeEmail(body.Email)
	school, _ := normalizeSchool(body.School)
	c := child{ID: uuid.New(), FamilyID: uuid.New(), Name: strings.TrimSpace(body.Name),
		AvatarEmoji: strings.TrimSpace(body.AvatarEmoji), Gender: body.Gender, DateOfBirth: body.DateOfBirth.Time,
		City: strings.TrimSpace(body.City), School: school, PinHash: pinHash, Email: &email, PasswordHash: &passwordHash}
	err = s.store.createChildAccount(r.Context(), c)
	if errors.Is(err, errEmailTaken) {
		httpx.Error(w, http.StatusConflict, msgEmailTaken)
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	s.writeChildAccount(w, r, c.ID, http.StatusCreated)
}

func (s *Service) childLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{ Email, Password string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	if blank(body.Email) || blank(body.Password) {
		httpx.Error(w, http.StatusBadRequest, msgLoginRequired)
		return
	}
	c, err := s.store.childAccountByEmail(r.Context(), normalizeEmail(body.Email))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	// Same text and status as the parent login: no account enumeration, and a
	// deactivated account looks like a wrong password.
	if c == nil || !password.Verify(*c.PasswordHash, body.Password) {
		httpx.Error(w, http.StatusUnauthorized, "Incorrect email or password.")
		return
	}
	s.writeChildAccount(w, r, c.ID, http.StatusOK)
}

// writeChildAccount reads the child back and writes childAccountDTO with a token.
func (s *Service) writeChildAccount(w http.ResponseWriter, r *http.Request, childID uuid.UUID, status int) {
	c, err := s.store.childByID(r.Context(), childID)
	if err != nil || c == nil || c.Email == nil {
		httpx.Internal(w, r, errors.Join(err, errors.New("child account vanished")))
		return
	}
	dto, err := s.childAccount(r, c)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if dto.Token, err = s.tokens.IssueChild(c.ID, *c.Email); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if status == http.StatusCreated {
		httpx.Created(w, "/api/identity/children/"+c.ID.String(), dto)
		return
	}
	httpx.JSON(w, status, dto)
}

// ---------------------------------------------------------------- /me

// caller is a parent (FamilyID claim) or a child account (ChildID claim).
type caller struct {
	parentID uuid.UUID
	childID  uuid.UUID
}

func (c caller) isChild() bool { return c.childID != uuid.Nil }

func callerOf(r *http.Request) (caller, bool) {
	if id, ok := auth.ChildID(r); ok {
		return caller{childID: id}, true
	}
	if _, ok := auth.FamilyID(r); ok {
		if id, ok := auth.Subject(r); ok {
			return caller{parentID: id}, true
		}
	}
	return caller{}, false
}

func (s *Service) me(w http.ResponseWriter, r *http.Request) {
	who, ok := callerOf(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	s.writeMe(w, r, who, http.StatusOK)
}

// writeMe writes the caller's current account state. 401 when the account is
// gone (deactivated): the session is over.
func (s *Service) writeMe(w http.ResponseWriter, r *http.Request, who caller, status int) {
	ctx := r.Context()
	if who.isChild() {
		c, err := s.store.childByID(ctx, who.childID)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		if c == nil || !c.hasLogin() {
			httpx.Status(w, http.StatusUnauthorized)
			return
		}
		acc, err := s.childAccount(r, c)
		if err != nil {
			httpx.Internal(w, r, err)
			return
		}
		httpx.JSON(w, status, childMeDTO{Kind: "child", ChildID: c.ID, FamilyID: c.FamilyID, Email: acc.Email,
			Child: acc.Child, Linked: acc.Linked, Parents: acc.Parents})
		return
	}

	p, err := s.store.parentByID(ctx, who.parentID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if p == nil {
		httpx.Status(w, http.StatusUnauthorized)
		return
	}
	children, err := s.store.childrenOfFamily(ctx, p.FamilyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	parents, err := s.store.parentsOfFamily(ctx, p.FamilyID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	token, err := s.tokens.IssueFamily(p.FamilyID, p.ID, p.Email)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	kids := make([]childDTO, len(children))
	for i, c := range children {
		kids[i] = c.dto()
	}
	httpx.JSON(w, status, parentMeDTO{Kind: "parent", ParentID: p.ID, FamilyID: p.FamilyID, FullName: p.FullName,
		Email: p.Email, Token: token, Children: kids, Parents: parents})
}

// ---------------------------------------------------------------- invite codes

func (s *Service) getInvite(w http.ResponseWriter, r *http.Request) {
	s.invite(w, r, false)
}

func (s *Service) regenerateInvite(w http.ResponseWriter, r *http.Request) {
	s.invite(w, r, true)
}

func (s *Service) invite(w http.ResponseWriter, r *http.Request, regenerate bool) {
	who, ok := callerOf(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	kind, id := "parent", who.parentID
	if who.isChild() {
		kind, id = "child", who.childID
	}
	var code string
	var err error
	if regenerate {
		code, err = s.store.setInviteCode(r.Context(), kind, id, false)
	} else {
		code, err = s.store.ensureInviteCode(r.Context(), kind, id)
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if code == "" {
		httpx.Status(w, http.StatusUnauthorized) // the account is gone
		return
	}
	httpx.JSON(w, http.StatusOK, s.inviteDTO(code))
}

// allowCodeAttempt rate-limits the preview and link endpoints per account
// and per client IP, so codes can't be guessed by brute force.
func (s *Service) allowCodeAttempt(w http.ResponseWriter, r *http.Request) bool {
	sub, _ := auth.Subject(r)
	if !s.codeLimitAccount.Allow(sub.String()) || !s.codeLimitIP.Allow(httpx.ClientIP(r)) {
		httpx.Error(w, http.StatusTooManyRequests, msgTooManyAttempts)
		return false
	}
	return true
}

// previewInvite: who does this code belong to? {kind, name}.
func (s *Service) previewInvite(w http.ResponseWriter, r *http.Request) {
	if _, ok := callerOf(r); !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	if !s.allowCodeAttempt(w, r) {
		return
	}
	code := normalizeInviteCode(r.PathValue("code"))
	if code == "" {
		httpx.Error(w, http.StatusBadRequest, msgCodeInvalid)
		return
	}
	o, err := s.store.inviteOwnerByCode(r.Context(), code)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if o == nil {
		httpx.Error(w, http.StatusNotFound, msgCodeNotFound)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"kind": o.Kind, "name": o.Name})
}

// link: a child with a parent's code, or a parent with a child's code.
func (s *Service) link(w http.ResponseWriter, r *http.Request) {
	who, ok := callerOf(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	if !s.allowCodeAttempt(w, r) {
		return
	}
	var body struct{ Code string }
	if !httpx.Decode(w, r, &body) {
		return
	}
	code := normalizeInviteCode(body.Code)
	if code == "" {
		httpx.Error(w, http.StatusBadRequest, msgCodeInvalid)
		return
	}
	ctx := r.Context()
	o, err := s.store.inviteOwnerByCode(ctx, code)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if o == nil {
		httpx.Error(w, http.StatusNotFound, msgCodeNotFound)
		return
	}
	var childID, parentID uuid.UUID
	switch {
	case who.isChild() && o.Kind == "parent":
		childID, parentID = who.childID, o.ID
	case !who.isChild() && o.Kind == "child":
		childID, parentID = o.ID, who.parentID
	case who.isChild():
		codedError(w, http.StatusBadRequest, msgChildNeedsParent, "wrong_code_kind")
		return
	default:
		codedError(w, http.StatusBadRequest, msgParentNeedsChild, "wrong_code_kind")
		return
	}

	_, err = s.store.link(ctx, childID, parentID)
	var conflict linkConflict
	switch {
	case errors.As(err, &conflict):
		switch conflict.plan {
		case planAlreadyLinked:
			codedError(w, http.StatusConflict, msgAlreadyLinked, "already_linked")
		case planFamilyFull:
			codedError(w, http.StatusConflict, msgFamilyFull, "family_full")
		default:
			codedError(w, http.StatusConflict, msgBothHaveFamilies, "both_have_families")
		}
		return
	case errors.Is(err, errNotFound):
		// One of the two accounts was deactivated meanwhile.
		httpx.Error(w, http.StatusNotFound, msgCodeNotFound)
		return
	case err != nil:
		httpx.Internal(w, r, err)
		return
	}
	s.writeMe(w, r, who, http.StatusOK)
}

// unlink: a parent moves a child with its own login out of the family. The
// child gets a new parentless family and keeps all its data.
func (s *Service) unlink(w http.ResponseWriter, r *http.Request) {
	familyID, ok := ownFamilyPath(w, r)
	if !ok {
		return
	}
	childID, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return
	}
	err := s.store.unlink(r.Context(), familyID, childID)
	switch {
	case errors.Is(err, errNotFound):
		httpx.Error(w, http.StatusNotFound, msgChildNotFound)
		return
	case errors.Is(err, errNoLogin):
		codedError(w, http.StatusConflict, msgUnlinkNoLogin, "no_login")
		return
	case err != nil:
		httpx.Internal(w, r, err)
		return
	}
	who, _ := callerOf(r)
	s.writeMe(w, r, who, http.StatusOK)
}
