package identity

import (
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/dates"
)

// Date is the shared calendar-date type (.NET DateOnly on the wire).
type Date = dates.Date

// ---- response bodies (same field names as the .NET DTOs, camelCase) ----

type familyAccountDTO struct {
	FamilyID uuid.UUID `json:"familyId"`
	ParentID uuid.UUID `json:"parentId"`
	FullName string    `json:"fullName"`
	Email    string    `json:"email"`
	Token    string    `json:"token"`
}

type childDTO struct {
	ChildID     uuid.UUID `json:"childId"`
	FamilyID    uuid.UUID `json:"familyId"`
	Name        string    `json:"name"`
	AvatarEmoji string    `json:"avatarEmoji"`
	Gender      string    `json:"gender"`
	DateOfBirth Date      `json:"dateOfBirth"`
	City        string    `json:"city"`
	School      *string   `json:"school"` // null when not given
	HasPin      bool      `json:"hasPin"`
	// HasLogin: the child has its own account (email + password). Email is
	// null for a child created the old way, by a parent.
	HasLogin bool    `json:"hasLogin"`
	Email    *string `json:"email"`
}

type profileChangeRequestDTO struct {
	ID             uuid.UUID `json:"id"`
	ChildID        uuid.UUID `json:"childId"`
	CurrentName    string    `json:"currentName"`
	NewName        string    `json:"newName"`
	NewAvatarEmoji string    `json:"newAvatarEmoji"`
	// ChangesSchool: the request changes the school. NewSchool is the new
	// value then (null = clear it); it is null when ChangesSchool is false.
	ChangesSchool bool      `json:"changesSchool"`
	CurrentSchool *string   `json:"currentSchool"`
	NewSchool     *string   `json:"newSchool"`
	Status        string    `json:"status"`
	RequestedAt   time.Time `json:"requestedAt"`
}

type adminAccountDTO struct {
	AdminID  uuid.UUID `json:"adminId"`
	FullName string    `json:"fullName"`
	Email    string    `json:"email"`
	Token    string    `json:"token"`
}

type partnerAccountDTO struct {
	PartnerID uuid.UUID `json:"partnerId"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	Token     string    `json:"token"`
}

type familySummaryDTO struct {
	FamilyID      uuid.UUID          `json:"familyId"`
	CreatedAt     time.Time          `json:"createdAt"`
	Parents       []parentSummaryDTO `json:"parents"`
	Children      []childSummaryDTO  `json:"children"`
	DeactivatedAt *time.Time         `json:"deactivatedAt"`
}

type parentSummaryDTO struct {
	ParentID uuid.UUID `json:"parentId"`
	FullName string    `json:"fullName"`
	Email    string    `json:"email"`
}

type childSummaryDTO struct {
	ChildID     uuid.UUID `json:"childId"`
	Name        string    `json:"name"`
	Gender      string    `json:"gender"`
	DateOfBirth Date      `json:"dateOfBirth"`
	City        string    `json:"city"`
	School      *string   `json:"school"`
	Email       *string   `json:"email"`
	HasLogin    bool      `json:"hasLogin"`
}

// ---- rows ----

type parent struct {
	ID           uuid.UUID
	FamilyID     uuid.UUID
	FullName     string
	Email        string
	PasswordHash string
	PinHash      *string // nil: no PIN (signup no longer asks for one)
	InviteCode   *string
}

type child struct {
	ID          uuid.UUID
	FamilyID    uuid.UUID
	Name        string
	AvatarEmoji string
	Gender      string
	DateOfBirth time.Time
	City        string
	School      *string
	PinHash     *string
	// Set only for a child with its own login.
	Email        *string
	PasswordHash *string
	InviteCode   *string
}

func (c child) hasLogin() bool { return c.PasswordHash != nil && c.Email != nil }

func (c child) dto() childDTO {
	return childDTO{
		ChildID: c.ID, FamilyID: c.FamilyID, Name: c.Name, AvatarEmoji: c.AvatarEmoji,
		Gender: c.Gender, DateOfBirth: Date{Time: c.DateOfBirth}, City: c.City, School: c.School, HasPin: c.PinHash != nil,
		HasLogin: c.hasLogin(), Email: c.Email,
	}
}

type profileRequest struct {
	ID      uuid.UUID
	ChildID uuid.UUID
	Status  string
}

type resetToken struct {
	ID        uuid.UUID
	ParentID  *uuid.UUID // exactly one of ParentID, ChildID, TeacherID and PartnerID is set
	ChildID   *uuid.UUID
	TeacherID *uuid.UUID
	PartnerID *uuid.UUID
	ExpiresAt time.Time
	UsedAt    *time.Time
}

type account struct {
	ID           uuid.UUID
	Name         string
	Email        string
	PasswordHash string
}
