package chat

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	kindDirect = "direct"
	kindGroup  = "group"

	senderTeacher = "teacher"
	senderChild   = "child"

	maxBodyRunes  = 2000
	maxTitleRunes = 60
	maxGroupSize  = 100
	messagePage   = 50
)

// now is replaced in tests.
var now = func() time.Time { return time.Now().UTC() }

type memberDTO struct {
	ChildID     uuid.UUID `json:"childId"`
	Name        string    `json:"name"`
	AvatarEmoji string    `json:"avatarEmoji"`
	LastReadSeq int64     `json:"lastReadSeq"`
}

type messageDTO struct {
	ID             uuid.UUID `json:"id"`
	Seq            int64     `json:"seq"`
	ConversationID uuid.UUID `json:"conversationId"`
	SenderType     string    `json:"senderType"`
	SenderID       uuid.UUID `json:"senderId"`
	SenderName     string    `json:"senderName"`
	SenderAvatar   string    `json:"senderAvatar"`
	Body           string    `json:"body"`
	CreatedAt      time.Time `json:"createdAt"`
	Deleted        bool      `json:"deleted"`
}

type conversationDTO struct {
	ID   uuid.UUID `json:"id"`
	Kind string    `json:"kind"`
	// Title is the group's name, or the other person's name in a direct chat.
	Title              string      `json:"title"`
	TeacherID          uuid.UUID   `json:"teacherId"`
	TeacherName        string      `json:"teacherName"`
	TeacherOnly        bool        `json:"teacherOnly"`
	TeacherLastReadSeq int64       `json:"teacherLastReadSeq"`
	Members            []memberDTO `json:"members"`
	LastMessage        *messageDTO `json:"lastMessage"`
	Unread             int         `json:"unread"`
	// CanWrite: the viewer may send here (false for students in a
	// teacher-only group).
	CanWrite  bool      `json:"canWrite"`
	CreatedAt time.Time `json:"createdAt"`
}

// activity is when the conversation last changed (for sorting).
func (c *conversationDTO) activity() time.Time {
	if c.LastMessage != nil {
		return c.LastMessage.CreatedAt
	}
	return c.CreatedAt
}

// cleanBody trims a message and checks its length; "" with a message when invalid.
func cleanBody(raw string) (string, string) {
	body := strings.TrimSpace(raw)
	switch n := utf8.RuneCountInString(body); {
	case n == 0:
		return "", "Mesaj boş ola bilməz."
	case n > maxBodyRunes:
		return "", "Mesaj ən çox 2000 simvol ola bilər."
	}
	return body, ""
}

type groupIn struct {
	Title       string      `json:"title"`
	TeacherOnly bool        `json:"teacherOnly"`
	ChildIDs    []uuid.UUID `json:"childIds"`
}

// clean trims the title, drops duplicate ids and validates; returns an
// Azerbaijani message when invalid.
func (g *groupIn) clean() string {
	g.Title = strings.TrimSpace(g.Title)
	if n := utf8.RuneCountInString(g.Title); n == 0 || n > maxTitleRunes {
		return "Qrupun adı 1–60 simvol olmalıdır."
	}
	seen := map[uuid.UUID]bool{}
	ids := g.ChildIDs[:0:0]
	for _, id := range g.ChildIDs {
		if id != uuid.Nil && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	g.ChildIDs = ids
	switch {
	case len(ids) == 0:
		return "Qrupa ən azı bir şagird əlavə edin."
	case len(ids) > maxGroupSize:
		return "Qrupda ən çox 100 şagird ola bilər."
	}
	return ""
}
