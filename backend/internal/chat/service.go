// Package chat is teacher messaging: one-to-one chats between a teacher and a
// student, and groups (like WhatsApp groups) that a teacher creates from the
// students in their classes. Students write in the groups they're in and can
// start a chat with any of their teachers; there are no student-to-student
// private chats. Parents read their child's chats (the family app's
// PIN-gated parent area) with the family token. A child with its own login
// uses a child token, limited to its own {childId}; a child without a login
// still uses the family token, so the server can't tell that parent from that
// child, and read-only is the frontend's mode for the family token (the same
// trust level as the rest of the family app). Text only.
//
// Live updates are long-polls woken by an in-memory notifier, so run one
// instance (like the exam service's live quiz).
//
// Owns: chat_conversations, chat_members, chat_messages (its own migrations).
//
// Deliberate cross-service exceptions: reads classes and class_members (exam;
// a teacher and a student may talk only while the student is in one of the
// teacher's classes), teachers (identity; names) and children (identity;
// ownership, names, avatars).
package chat

import (
	"context"
	"embed"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/ratelimit"
)

// Migrations holds the chat service's SQL migrations (applied at startup).
//
//go:embed migrations/*.sql
var Migrations embed.FS

// pollTimeout is how long a sync request waits for a change (well under the
// servers' 60 s write timeout).
const pollTimeout = 25 * time.Second

// Service holds the dependencies of every handler.
type Service struct {
	pool    *pgxpool.Pool
	tokens  *auth.Tokens
	notify  *notifier
	senders *ratelimit.Limiter
	// childFamily returns a live child's family (pgx.ErrNoRows when there's
	// no such child); a field so tests can stand in for the database.
	childFamily func(ctx context.Context, childID uuid.UUID) (uuid.UUID, error)
}

// New builds the service.
func New(pool *pgxpool.Pool, tokens *auth.Tokens) *Service {
	s := &Service{
		pool:    pool,
		tokens:  tokens,
		notify:  newNotifier(time.Now().UnixMilli()),
		senders: ratelimit.New(30, time.Minute),
	}
	s.childFamily = func(ctx context.Context, childID uuid.UUID) (uuid.UUID, error) {
		var family uuid.UUID
		err := s.pool.QueryRow(ctx,
			`SELECT family_id FROM children WHERE id = $1 AND NOT is_deleted`, childID).Scan(&family)
		return family, err
	}
	return s
}

// Routes registers every endpoint. The teacher's routes live under
// /api/chat/teacher, a child's under /api/chat/children/{childId} (the child's
// own token or the family token, see asChild); both lead to the same handlers with a different viewer.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require
	t := func(h viewerHandler) http.HandlerFunc { return need(s.asTeacher(h)) }
	c := func(h viewerHandler) http.HandlerFunc { return need(s.asChild(h)) }

	mux.HandleFunc("GET /healthz", httpx.Health)

	for prefix, wrap := range map[string]func(viewerHandler) http.HandlerFunc{
		"/api/chat/teacher":            t,
		"/api/chat/children/{childId}": c,
	} {
		mux.HandleFunc("GET "+prefix+"/sync", wrap(s.sync))
		mux.HandleFunc("GET "+prefix+"/conversations", wrap(s.listConversations))
		mux.HandleFunc("GET "+prefix+"/conversations/{conversationId}", wrap(s.getConversation))
		mux.HandleFunc("GET "+prefix+"/conversations/{conversationId}/messages", wrap(s.listMessages))
		mux.HandleFunc("POST "+prefix+"/conversations/{conversationId}/messages", wrap(s.sendMessage))
		mux.HandleFunc("POST "+prefix+"/conversations/{conversationId}/read", wrap(s.markRead))
		mux.HandleFunc("POST "+prefix+"/direct", wrap(s.openDirect))
	}

	// teacher only
	mux.HandleFunc("GET /api/chat/teacher/students", t(s.teacherStudents))
	mux.HandleFunc("POST /api/chat/teacher/groups", t(s.createGroup))
	mux.HandleFunc("PUT /api/chat/teacher/groups/{conversationId}", t(s.updateGroup))
	mux.HandleFunc("DELETE /api/chat/teacher/groups/{conversationId}", t(s.deleteGroup))
	mux.HandleFunc("DELETE /api/chat/teacher/messages/{messageId}", t(s.deleteMessage))
	// child only
	mux.HandleFunc("GET /api/chat/children/{childId}/teachers", c(s.childTeachers))
	return mux
}

// ---------------------------------------------------------------- viewers

// viewer is who's looking: a teacher or a child (exactly one id is set).
type viewer struct {
	teacherID uuid.UUID
	childID   uuid.UUID
}

func (v viewer) isTeacher() bool { return v.teacherID != uuid.Nil }

func teacherKey(id uuid.UUID) string { return "t:" + id.String() }
func childKey(id uuid.UUID) string   { return "c:" + id.String() }

// key is the viewer's notifier key.
func (v viewer) key() string {
	if v.isTeacher() {
		return teacherKey(v.teacherID)
	}
	return childKey(v.childID)
}

func (v viewer) senderType() string {
	if v.isTeacher() {
		return senderTeacher
	}
	return senderChild
}

func (v viewer) id() uuid.UUID {
	if v.isTeacher() {
		return v.teacherID
	}
	return v.childID
}

type viewerHandler func(http.ResponseWriter, *http.Request, viewer)

// asTeacher requires a teacher token.
func (s *Service) asTeacher(h viewerHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := auth.TeacherID(r)
		if !ok {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		h(w, r, viewer{teacherID: id})
	}
}

// asChild lets a caller act as the student {childId}:
//   - a child token acting as itself (token childId == {childId}, else 403);
//     the child's family isn't checked, so a child with no parent linked
//     chats like any other;
//   - a family token whose family owns {childId} (403 for another family's
//     child): the parent's read-only view, and children without their own
//     login, which still use the family token.
//
// 404 for an unknown child, any other token 403.
func (s *Service) asChild(h viewerHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenChild, isChild := auth.ChildID(r)
		familyID, isFamily := auth.FamilyID(r)
		if !isChild && !isFamily {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		childID, ok := httpx.PathUUID(w, r, "childId")
		if !ok {
			return
		}
		if isChild && childID != tokenChild {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		owner, err := s.childFamily(r.Context(), childID)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			httpx.Error(w, http.StatusNotFound, "Uşaq tapılmadı.")
			return
		case err != nil:
			httpx.Internal(w, r, err)
			return
		case !isChild && owner != familyID:
			httpx.Status(w, http.StatusForbidden)
			return
		}
		h(w, r, viewer{childID: childID})
	}
}

// linkedSQL is an SQL condition, true while the child is in one of the
// teacher's classes; a teacher and a student can talk only then. The
// arguments are column names or placeholders (never user input).
func linkedSQL(teacher, child string) string {
	return `EXISTS (SELECT 1 FROM class_members cm JOIN classes cl ON cl.id = cm.class_id
	                WHERE cl.teacher_id = ` + teacher + ` AND cm.child_id = ` + child + ` AND NOT cl.is_deleted)`
}

func (s *Service) linked(ctx context.Context, teacherID, childID uuid.UUID) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT `+linkedSQL("$1", "$2"), teacherID, childID).Scan(&ok)
	return ok, err
}

// ---------------------------------------------------------------- sync

// sync is the long-poll: GET .../sync?after=<version> answers {version} as
// soon as the viewer's version differs from after (at once for a first call
// without after), or after ~25 s. The client then reloads what it shows.
func (s *Service) sync(w http.ResponseWriter, r *http.Request, v viewer) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil {
		after = -1
	}
	version := s.notify.wait(r.Context(), v.key(), after, pollTimeout)
	httpx.JSON(w, http.StatusOK, map[string]int64{"version": version})
}

// touch wakes the teacher and every student of a conversation.
func (s *Service) touch(ctx context.Context, conversationID, teacherID uuid.UUID, extra ...uuid.UUID) {
	keys := []string{teacherKey(teacherID)}
	rows, err := s.pool.Query(ctx, `SELECT child_id FROM chat_members WHERE conversation_id = $1`, conversationID)
	if err == nil {
		ids, _ := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		for _, id := range ids {
			keys = append(keys, childKey(id))
		}
	}
	for _, id := range extra {
		keys = append(keys, childKey(id))
	}
	s.notify.bump(keys...)
}
