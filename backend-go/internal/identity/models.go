package identity

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// Date is a calendar date serialised as "2006-01-02" — what .NET's DateOnly
// looks like on the wire.
type Date struct{ time.Time }

const dateLayout = "2006-01-02"

func (d Date) MarshalJSON() ([]byte, error) { return json.Marshal(d.Format(dateLayout)) }

func (d *Date) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	t, err := time.Parse(dateLayout, s)
	if err != nil {
		return fmt.Errorf("invalid date %q", s)
	}
	d.Time = t
	return nil
}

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
	HasPin      bool      `json:"hasPin"`
}

type profileChangeRequestDTO struct {
	ID             uuid.UUID `json:"id"`
	ChildID        uuid.UUID `json:"childId"`
	CurrentName    string    `json:"currentName"`
	NewName        string    `json:"newName"`
	NewAvatarEmoji string    `json:"newAvatarEmoji"`
	Status         string    `json:"status"`
	RequestedAt    time.Time `json:"requestedAt"`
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
}

// ---- rows ----

type parent struct {
	ID           uuid.UUID
	FamilyID     uuid.UUID
	FullName     string
	Email        string
	PasswordHash string
	PinHash      string
}

type child struct {
	ID          uuid.UUID
	FamilyID    uuid.UUID
	Name        string
	AvatarEmoji string
	Gender      string
	DateOfBirth time.Time
	City        string
	PinHash     *string
}

func (c child) dto() childDTO {
	return childDTO{
		ChildID: c.ID, FamilyID: c.FamilyID, Name: c.Name, AvatarEmoji: c.AvatarEmoji,
		Gender: c.Gender, DateOfBirth: Date{c.DateOfBirth}, City: c.City, HasPin: c.PinHash != nil,
	}
}

type profileRequest struct {
	ID      uuid.UUID
	ChildID uuid.UUID
	Status  string
}

type resetToken struct {
	ID        uuid.UUID
	ParentID  uuid.UUID
	ExpiresAt time.Time
	UsedAt    *time.Time
}

type account struct {
	ID           uuid.UUID
	Name         string
	Email        string
	PasswordHash string
}
