// Package lesson is live lessons: a teacher teaches one of their classes
// with a shared whiteboard and voice, and the board is saved as a picture at
// the end (and before each clear) for the class's lesson history.
//
// Voice and board strokes go directly between browsers (WebRTC), with the
// teacher's browser as the hub: each student connects only to the teacher,
// whose browser mixes the voices and relays the strokes. This service only
// coordinates: who is present, raised hands, the teacher's mic/pen
// permissions, passing the connection-setup messages, a copy of the board for
// students whose direct connection fails, and the saved board pictures.
// Students start muted and view-only; the teacher unmutes them or hands them
// the pen.
//
// The live state is in memory (run one instance). Updates are long-polls.
//
// Owns: lessons, lesson_boards (its own migrations).
//
// Deliberate cross-service exceptions: reads classes and class_members
// (exam's; a lesson is for one of the teacher's classes, and a student may
// join while they're in it), teachers and children (identity's; names,
// avatars, family ownership).
package lesson

import (
	"context"
	"embed"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// Migrations holds the lesson service's SQL migrations (applied at startup).
//
//go:embed migrations/*.sql
var Migrations embed.FS

// ICEServer is one STUN/TURN server for the browsers' connections.
type ICEServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// Config: TURN is optional. Without it, students on very strict networks
// can't connect directly (they still see the board through the server).
type Config struct {
	TURNURLs       []string
	TURNUsername   string
	TURNCredential string
}

// Service holds the dependencies of every handler.
type Service struct {
	pool   *pgxpool.Pool
	tokens *auth.Tokens
	hub    *hub
	ice    []ICEServer
}

// New builds the service; call Restore once at start-up.
func New(pool *pgxpool.Pool, tokens *auth.Tokens, cfg Config) *Service {
	s := &Service{pool: pool, tokens: tokens,
		ice: []ICEServer{{URLs: []string{"stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"}}}}
	if len(cfg.TURNURLs) > 0 {
		s.ice = append(s.ice, ICEServer{URLs: cfg.TURNURLs, Username: cfg.TURNUsername, Credential: cfg.TURNCredential})
	}
	s.hub = newHub(time.Now, s.abandon)
	return s
}

// LiveCounts is how many lessons are live and their connected students (for
// the admin resources page). Memory only.
func (s *Service) LiveCounts() (lessons, students int) { return s.hub.counts() }

// Restore reopens rooms for lessons still live in the database (after a
// restart), so an abandoned one still ends on its own; then starts the janitor.
func (s *Service) Restore(ctx context.Context) error {
	rows, err := s.pool.Query(ctx, `SELECT id, teacher_id FROM lessons WHERE ended_at IS NULL`)
	if err != nil {
		return err
	}
	type live struct{ id, teacher uuid.UUID }
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (live, error) {
		var l live
		return l, row.Scan(&l.id, &l.teacher)
	})
	if err != nil {
		return err
	}
	for _, l := range list {
		s.hub.open(l.id, l.teacher)
	}
	go s.hub.janitor(10 * time.Second)
	return nil
}

// abandon ends a lesson whose teacher left without ending it.
func (s *Service) abandon(id uuid.UUID, at time.Time) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := s.pool.Exec(ctx, `UPDATE lessons SET ended_at = $2 WHERE id = $1 AND ended_at IS NULL`, id, at); err != nil {
		slog.Error("ending an abandoned lesson", "lesson", id, "err", err)
	}
}

// Routes registers every endpoint. Teacher routes live under
// /api/lessons/teacher, a student's under /api/lessons/children/{childId}
// (the family's parent token or the child's own token); the shared ones lead to the same handlers.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require
	t := func(h viewerHandler) http.HandlerFunc { return need(s.asTeacher(h)) }
	c := func(h viewerHandler) http.HandlerFunc { return need(s.asChild(h)) }

	mux.HandleFunc("GET /healthz", httpx.Health)

	for prefix, wrap := range map[string]func(viewerHandler) http.HandlerFunc{
		"/api/lessons/teacher":            t,
		"/api/lessons/children/{childId}": c,
	} {
		mux.HandleFunc("GET "+prefix+"/ice", wrap(s.iceServers))
		mux.HandleFunc("GET "+prefix+"/lessons/{lessonId}/state", wrap(s.state))
		mux.HandleFunc("POST "+prefix+"/lessons/{lessonId}/signal", wrap(s.signal))
		mux.HandleFunc("GET "+prefix+"/lessons/{lessonId}/board", wrap(s.getBoard))
		mux.HandleFunc("GET "+prefix+"/lessons/{lessonId}/boards/{boardId}", wrap(s.boardImage))
	}

	mux.HandleFunc("GET /api/lessons/teacher/lessons", t(s.teacherLessons))
	mux.HandleFunc("POST /api/lessons/teacher/lessons", t(s.startLesson))
	mux.HandleFunc("POST /api/lessons/teacher/lessons/{lessonId}/end", t(s.endLesson))
	mux.HandleFunc("PUT /api/lessons/teacher/lessons/{lessonId}/participants/{participantId}", t(s.setPermissions))
	mux.HandleFunc("PUT /api/lessons/teacher/lessons/{lessonId}/board", t(s.putBoard))
	mux.HandleFunc("POST /api/lessons/teacher/lessons/{lessonId}/boards", t(s.saveBoardImage))

	mux.HandleFunc("GET /api/lessons/children/{childId}/lessons", c(s.childLessons))
	mux.HandleFunc("POST /api/lessons/children/{childId}/lessons/{lessonId}/hand", c(s.raiseHand))
	return mux
}

// ---------------------------------------------------------------- viewers

// viewer is the teacher or a student (exactly one id is set).
type viewer struct {
	teacherID uuid.UUID
	childID   uuid.UUID
	name      string // the student's
	avatar    string
}

func (v viewer) isTeacher() bool { return v.teacherID != uuid.Nil }

// mailKey is the viewer's mailbox in a room.
func (v viewer) mailKey() string {
	if v.isTeacher() {
		return teacherMail
	}
	return v.childID.String()
}

type viewerHandler func(http.ResponseWriter, *http.Request, viewer)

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

// asChild lets a student's side act for {childId}: a family (parent) token
// whose family owns the child, or the child's own token (child accounts carry
// no familyId, and a child's family can change when it is linked, so a child
// token is checked by id alone; an unlinked child has no extra restriction).
func (s *Service) asChild(h viewerHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !isFamilySide(r) {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		childID, ok := httpx.PathUUID(w, r, "childId")
		if !ok {
			return
		}
		familyID, isFamily, allowed := studentAccess(r, childID)
		if !allowed {
			httpx.Status(w, http.StatusForbidden)
			return
		}
		v := viewer{childID: childID}
		var owner uuid.UUID
		err := s.pool.QueryRow(r.Context(),
			`SELECT family_id, name, coalesce(avatar_emoji, '') FROM children WHERE id = $1 AND NOT is_deleted`, childID).
			Scan(&owner, &v.name, &v.avatar)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			httpx.Error(w, http.StatusNotFound, "Uşaq tapılmadı.")
			return
		case err != nil:
			httpx.Internal(w, r, err)
			return
		case isFamily && owner != familyID:
			httpx.Status(w, http.StatusForbidden)
			return
		}
		h(w, r, v)
	}
}

func isFamilySide(r *http.Request) bool {
	_, fam := auth.FamilyID(r)
	_, child := auth.ChildID(r)
	return fam || child
}

// studentAccess decides, from the token alone, whether the caller may act for
// childID. A parent token is allowed provided its family owns the child
// (isFamily: the caller must still compare familyID with the child's row); a
// child token only for itself.
func studentAccess(r *http.Request, childID uuid.UUID) (familyID uuid.UUID, isFamily, allowed bool) {
	if id, ok := auth.FamilyID(r); ok {
		return id, true, true
	}
	if id, ok := auth.ChildID(r); ok {
		return uuid.Nil, false, id == childID
	}
	return uuid.Nil, false, false
}

// ---------------------------------------------------------------- lessons

type lessonInfo struct {
	ID          uuid.UUID
	TeacherID   uuid.UUID
	ClassID     uuid.UUID
	Title       string
	ClassName   string
	TeacherName string
	StartedAt   time.Time
	EndedAt     *time.Time
}

func (l *lessonInfo) live() bool { return l.EndedAt == nil }

// lessonFor loads a lesson the viewer may see: the teacher's own, or one for
// a class the student is in. nil when not visible.
func (s *Service) lessonFor(ctx context.Context, v viewer, id uuid.UUID) (*lessonInfo, error) {
	var l lessonInfo
	q := `SELECT l.id, l.teacher_id, l.class_id, l.title, coalesce(cl.name, ''), coalesce(t.full_name, ''), l.started_at, l.ended_at
	        FROM lessons l
	        LEFT JOIN classes cl ON cl.id = l.class_id
	        LEFT JOIN teachers t ON t.id = l.teacher_id
	       WHERE l.id = $1 AND `
	var err error
	if v.isTeacher() {
		err = s.pool.QueryRow(ctx, q+`l.teacher_id = $2`, id, v.teacherID).Scan(&l.ID, &l.TeacherID, &l.ClassID,
			&l.Title, &l.ClassName, &l.TeacherName, &l.StartedAt, &l.EndedAt)
	} else {
		err = s.pool.QueryRow(ctx, q+`NOT cl.is_deleted
		    AND EXISTS (SELECT 1 FROM class_members cm WHERE cm.class_id = l.class_id AND cm.child_id = $2)`,
			id, v.childID).Scan(&l.ID, &l.TeacherID, &l.ClassID, &l.Title, &l.ClassName, &l.TeacherName, &l.StartedAt, &l.EndedAt)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &l, err
}

// lesson loads {lessonId} for the viewer, or writes 404.
func (s *Service) lesson(w http.ResponseWriter, r *http.Request, v viewer) (*lessonInfo, bool) {
	id, ok := httpx.PathUUID(w, r, "lessonId")
	if !ok {
		return nil, false
	}
	l, err := s.lessonFor(r.Context(), v, id)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if l == nil {
		httpx.Error(w, http.StatusNotFound, "Dərs tapılmadı.")
		return nil, false
	}
	return l, true
}

// liveRoom is lesson + its room; 409 when the lesson has ended.
func (s *Service) liveRoom(w http.ResponseWriter, r *http.Request, v viewer) (*lessonInfo, *room, bool) {
	l, ok := s.lesson(w, r, v)
	if !ok {
		return nil, nil, false
	}
	if !l.live() {
		httpx.Error(w, http.StatusConflict, "Dərs artıq bitib.")
		return nil, nil, false
	}
	return l, s.hub.open(l.ID, l.TeacherID), true
}

func cleanTitle(raw string) (string, string) {
	t := strings.TrimSpace(raw)
	if n := len([]rune(t)); n == 0 || n > 80 {
		return "", "Dərsin mövzusu 1–80 simvol olmalıdır."
	}
	return t, ""
}
