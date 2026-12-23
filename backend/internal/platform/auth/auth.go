// Package auth issues and checks the bearer tokens every service accepts.
//
// Tokens are wire-compatible with the .NET backend's JwtAuthTokenService:
// HS256 with one shared signing key, the same issuer and audience, `sub` +
// `email`, and exactly one account claim — familyId (a parent), adminId,
// partnerId, teacherId or childId (the last two added after .NET; teachers
// and child logins never existed there). Those claim types are disjoint on
// purpose: one account type's token can never pass another type's check.
//
// A child token carries no familyId: a child's family changes when it is
// linked to (or unlinked from) a parent, so services resolve the child's
// current family from the database, never from the token.
//
// Admin tokens can be revoked before they expire: see revoke.go.
package auth

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func init() {
	// .NET writes a single audience as a plain string; match it.
	jwt.MarshalSingleStringAsArray = false
}

// TokenLifetime matches the .NET backend: 7 days, no refresh flow.
const TokenLifetime = 7 * 24 * time.Hour

// Claims is the token payload.
type Claims struct {
	Email     string `json:"email,omitempty"`
	FamilyID  string `json:"familyId,omitempty"`
	AdminID   string `json:"adminId,omitempty"`
	PartnerID string `json:"partnerId,omitempty"`
	TeacherID string `json:"teacherId,omitempty"`
	ChildID   string `json:"childId,omitempty"`
	// AdminVersion is the admin's token version when the token was issued
	// (revoke.go). Absent means 0.
	AdminVersion int `json:"adminVersion,omitempty"`
	jwt.RegisteredClaims
}

// Tokens signs and verifies tokens with one symmetric key.
type Tokens struct {
	key      []byte
	issuer   string
	audience string
	now      func() time.Time
	revoked  revocations
}

// NewTokens returns a Tokens. key must be at least 32 bytes (HS256 needs a
// 256-bit key; the .NET side enforces the same minimum).
func NewTokens(key, issuer, audience string) (*Tokens, error) {
	if len(key) < 32 {
		return nil, errors.New("JWT signing key must be at least 32 bytes")
	}
	return &Tokens{key: []byte(key), issuer: issuer, audience: audience, now: time.Now}, nil
}

// IssueFamily is a parent's token: sub = parentId, familyId claim.
func (t *Tokens) IssueFamily(familyID, parentID uuid.UUID, email string) (string, error) {
	return t.issue(parentID, email, Claims{FamilyID: familyID.String()})
}

// IssueAdmin is an admin's token at token version 0: sub = adminId, adminId
// claim. A login must use IssueAdminVersion.
func (t *Tokens) IssueAdmin(adminID uuid.UUID, email string) (string, error) {
	return t.IssueAdminVersion(adminID, email, 0)
}

// IssueAdminVersion is an admin's token carrying the token version read
// together with the password it was checked against.
func (t *Tokens) IssueAdminVersion(adminID uuid.UUID, email string, version int) (string, error) {
	return t.issue(adminID, email, Claims{AdminID: adminID.String(), AdminVersion: version})
}

// IssuePartner is a partner's token: sub = partnerId, partnerId claim.
func (t *Tokens) IssuePartner(partnerID uuid.UUID, email string) (string, error) {
	return t.issue(partnerID, email, Claims{PartnerID: partnerID.String()})
}

// IssueTeacher is a teacher's token: sub = teacherId, teacherId claim.
func (t *Tokens) IssueTeacher(teacherID uuid.UUID, email string) (string, error) {
	return t.issue(teacherID, email, Claims{TeacherID: teacherID.String()})
}

// IssueChild is a child account's token: sub = childId, childId claim only
// (no familyId; see the package doc).
func (t *Tokens) IssueChild(childID uuid.UUID, email string) (string, error) {
	return t.issue(childID, email, Claims{ChildID: childID.String()})
}

func (t *Tokens) issue(subject uuid.UUID, email string, c Claims) (string, error) {
	now := t.now()
	c.Email = email
	c.RegisteredClaims = jwt.RegisteredClaims{
		Subject:   subject.String(),
		Issuer:    t.issuer,
		Audience:  jwt.ClaimStrings{t.audience},
		ExpiresAt: jwt.NewNumericDate(now.Add(TokenLifetime)),
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(t.key)
}

// Parse verifies signature, issuer, audience and expiry (with the same 5
// minute clock skew ASP.NET allows by default), and refuses revoked admin
// tokens.
func (t *Tokens) Parse(raw string) (*Claims, error) {
	c := &Claims{}
	_, err := jwt.ParseWithClaims(raw, c, func(*jwt.Token) (any, error) { return t.key, nil },
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(t.issuer),
		jwt.WithAudience(t.audience),
		jwt.WithExpirationRequired(),
		jwt.WithLeeway(5*time.Minute),
		jwt.WithTimeFunc(t.now),
	)
	if err != nil {
		return nil, err
	}
	if c.AdminID != "" && t.revoked.has(c.AdminID, c.AdminVersion) {
		return nil, ErrRevoked
	}
	return c, nil
}

type ctxKey struct{}

// Require rejects requests without a valid bearer token: 401 with an empty
// body and a WWW-Authenticate header, as ASP.NET's RequireAuthorization() did.
// Valid claims are stored on the request context.
func (t *Tokens) Require(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw, ok := bearer(r)
		if !ok {
			w.Header().Set("WWW-Authenticate", "Bearer")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		claims, err := t.Parse(raw)
		if err != nil {
			w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, claims)))
	}
}

// Optional reads a valid bearer token into the context when there is one and
// otherwise lets the request through anonymously — an invalid token is
// treated as no token, as ASP.NET did on endpoints without RequireAuthorization.
func (t *Tokens) Optional(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if raw, ok := bearer(r); ok {
			if claims, err := t.Parse(raw); err == nil {
				r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, claims))
			}
		}
		next(w, r)
	}
}

func bearer(r *http.Request) (string, bool) {
	h := r.Header.Get("Authorization")
	if len(h) < 7 || !strings.EqualFold(h[:7], "Bearer ") {
		return "", false
	}
	tok := strings.TrimSpace(h[7:])
	return tok, tok != ""
}

// From returns the claims Require stored, or nil.
func From(r *http.Request) *Claims {
	c, _ := r.Context().Value(ctxKey{}).(*Claims)
	return c
}

// FamilyID is the caller's familyId claim, if it is a parent token.
func FamilyID(r *http.Request) (uuid.UUID, bool) {
	return claimUUID(r, func(c *Claims) string { return c.FamilyID })
}

// AdminID is the caller's adminId claim, if it is an admin token.
func AdminID(r *http.Request) (uuid.UUID, bool) {
	return claimUUID(r, func(c *Claims) string { return c.AdminID })
}

// PartnerID is the caller's partnerId claim, if it is a partner token.
func PartnerID(r *http.Request) (uuid.UUID, bool) {
	return claimUUID(r, func(c *Claims) string { return c.PartnerID })
}

// TeacherID is the caller's teacherId claim, if it is a teacher token.
func TeacherID(r *http.Request) (uuid.UUID, bool) {
	return claimUUID(r, func(c *Claims) string { return c.TeacherID })
}

// ChildID is the caller's childId claim, if it is a child account token.
func ChildID(r *http.Request) (uuid.UUID, bool) {
	return claimUUID(r, func(c *Claims) string { return c.ChildID })
}

// Subject is the token's sub (the parent id for a family token, the child id
// for a child token).
func Subject(r *http.Request) (uuid.UUID, bool) {
	return claimUUID(r, func(c *Claims) string { return c.Subject })
}

// IsAdmin reports whether the token carries an adminId claim at all — the
// check most admin endpoints in the .NET backend used.
func IsAdmin(r *http.Request) bool {
	c := From(r)
	return c != nil && c.AdminID != ""
}

func claimUUID(r *http.Request, pick func(*Claims) string) (uuid.UUID, bool) {
	c := From(r)
	if c == nil {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(pick(c))
	return id, err == nil
}
