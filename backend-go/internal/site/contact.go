package site

import (
	"net/mail"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

var contactTopics = []string{"general", "partnership", "support", "feedback"}

type contactMessageDTO struct {
	ID           uuid.UUID  `json:"id"`
	FullName     string     `json:"fullName"`
	Email        string     `json:"email"`
	Organization *string    `json:"organization"`
	Topic        string     `json:"topic"`
	Message      string     `json:"message"`
	CreatedAt    time.Time  `json:"createdAt"`
	ReadAt       *time.Time `json:"readAt"`
}

// contactInput is what the public "Əlaqə" form posts. Website is a honeypot:
// a hidden field people never see, so anything in it means a bot.
type contactInput struct {
	FullName     *string `json:"fullName"`
	Email        *string `json:"email"`
	Topic        *string `json:"topic"`
	Message      *string `json:"message"`
	Website      *string `json:"website"`
	Organization *string `json:"organization"`
}

// validateContact returns the message to store, or an Azerbaijani error shown
// to the visitor as-is. Same order and messages as the .NET handler.
func validateContact(in contactInput) (*contactMessageDTO, error) {
	name := strings.TrimSpace(str(in.FullName))
	email := strings.TrimSpace(str(in.Email))
	topic := strings.TrimSpace(str(in.Topic))
	message := strings.TrimSpace(str(in.Message))
	var organization *string
	if o := strings.TrimSpace(str(in.Organization)); o != "" {
		organization = &o
	}

	switch n := utf16Len(name); {
	case n < 2 || n > 100:
		return nil, invalid("Ad və soyadınızı daxil edin.")
	case utf16Len(email) > 200 || !validEmail(email):
		return nil, invalid("Düzgün e-poçt ünvanı daxil edin.")
	case organization != nil && utf16Len(*organization) > 150:
		return nil, invalid("Şirkət adı 150 simvoldan uzun ola bilməz.")
	case !slices.Contains(contactTopics, topic):
		return nil, invalid("Mövzunu seçin.")
	case utf16Len(message) < 10:
		return nil, invalid("Mesajınız ən azı 10 simvol olmalıdır.")
	case utf16Len(message) > 2000:
		return nil, invalid("Mesajınız 2000 simvoldan uzun ola bilməz.")
	}
	return &contactMessageDTO{
		ID: uuid.New(), FullName: name, Email: email, Organization: organization,
		Topic: topic, Message: message, CreatedAt: now(),
	}, nil
}

// validEmail mirrors .NET: a parseable bare address with a dot in it.
func validEmail(email string) bool {
	addr, err := mail.ParseAddress(email)
	return err == nil && addr.Address == email && strings.Contains(email, ".")
}

func isHoneypot(in contactInput) bool { return strings.TrimSpace(str(in.Website)) != "" }
