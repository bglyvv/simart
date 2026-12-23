// Package exam is the exam module: exams (single/multiple choice and
// open-ended questions) that children take in the family app, classes that
// teachers run and parents join with a code, hand grading of open answers,
// XP from scores, and live Kahoot-style quizzes that anyone joins by PIN/QR
// without an account.
//
// Authors are the admin and teachers. Each sees and edits only what they own.
//
// Owns: exams, exam_questions, exam_options, classes, class_members,
// exam_assignments, exam_attempts, exam_answers, quiz_sessions, quiz_players
// (created by its own migrations, see Migrations).
//
// Deliberate cross-service exceptions: reads children (ownership, name, age,
// school)
// and teachers (a class's teacher name for parents); writes xp_transactions
// (exam XP, in the same transaction that finishes the attempt).
package exam

import (
	"context"
	"embed"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/ratelimit"
)

// Migrations holds the exam module's SQL migrations (applied at startup).
//
//go:embed migrations/*.sql
var Migrations embed.FS

// Service holds the dependencies of every handler.
type Service struct {
	pool        *pgxpool.Pool
	tokens      *auth.Tokens
	hub         *hub
	expiry      *expiryScheduler
	joinLimiter *ratelimit.Limiter
}

// New builds the service and starts the live-quiz janitor and the expiry
// scheduler (see expiry.go).
func New(pool *pgxpool.Pool, tokens *auth.Tokens) *Service {
	s := &Service{
		pool:        pool,
		tokens:      tokens,
		joinLimiter: ratelimit.New(30, time.Minute),
	}
	s.hub = newHub(time.Now, s.persistQuizResults)
	go s.hub.janitor(10 * time.Minute)
	s.expiry = newExpiryScheduler(now, s.sweepExpired)
	go s.expiry.run(nil)
	return s
}

// LiveCounts is how many live quizzes are running and their players (for the
// admin resources page). Memory only.
func (s *Service) LiveCounts() (quizzes, players int) { return s.hub.counts() }

// Routes registers every endpoint this service owns. Paths are chosen so no
// two patterns overlap (Go's mux panics on ambiguous patterns): authoring
// lives under /api/exams/{examId}, everything addressed by another id gets its
// own prefix.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require

	mux.HandleFunc("GET /healthz", httpx.Health)

	// authoring (admin or teacher)
	mux.HandleFunc("GET /api/exams", need(s.listExams))
	mux.HandleFunc("POST /api/exams", need(s.createExam))
	mux.HandleFunc("GET /api/exams/{examId}", need(s.getExam))
	mux.HandleFunc("PUT /api/exams/{examId}", need(s.updateExam))
	mux.HandleFunc("DELETE /api/exams/{examId}", need(s.deleteExam))
	mux.HandleFunc("POST /api/exams/{examId}/publish", need(s.publishExam))
	mux.HandleFunc("POST /api/exams/{examId}/copy", need(s.copyExam))
	mux.HandleFunc("POST /api/exams/{examId}/release", need(s.releaseResults))
	mux.HandleFunc("GET /api/exams/{examId}/assignments", need(s.listAssignments))
	mux.HandleFunc("POST /api/exams/{examId}/assignments", need(s.createAssignment))
	mux.HandleFunc("GET /api/exams/{examId}/results", need(s.examResults))
	mux.HandleFunc("DELETE /api/exam-assignments/{assignmentId}", need(s.deleteAssignment))
	mux.HandleFunc("GET /api/exam-grading", need(s.gradingQueue))
	mux.HandleFunc("POST /api/exam-attempts/{attemptId}/grade", need(s.gradeAttempt))

	// taking (parent token for its family's child, or the child's own token)
	mux.HandleFunc("GET /api/exam-children/{childId}", need(s.childExams))
	mux.HandleFunc("POST /api/exam-assignments/{assignmentId}/start", need(s.startAttempt))
	mux.HandleFunc("PUT /api/exam-attempts/{attemptId}/answers", need(s.saveAnswers))
	mux.HandleFunc("POST /api/exam-attempts/{attemptId}/violations", need(s.recordViolation))
	mux.HandleFunc("POST /api/exam-attempts/{attemptId}/submit", need(s.submitAttempt))
	mux.HandleFunc("GET /api/exam-attempts/{attemptId}", need(s.getAttempt))

	// classes: teacher side
	mux.HandleFunc("GET /api/classes", need(s.listClasses))
	mux.HandleFunc("POST /api/classes", need(s.createClass))
	mux.HandleFunc("GET /api/classes/{classId}", need(s.getClass))
	mux.HandleFunc("PATCH /api/classes/{classId}", need(s.renameClass))
	mux.HandleFunc("DELETE /api/classes/{classId}", need(s.deleteClass))
	mux.HandleFunc("POST /api/classes/{classId}/code", need(s.regenerateCode))
	mux.HandleFunc("DELETE /api/classes/{classId}/members/{childId}", need(s.removeMember))
	// classes: family side (parent token, or the child's own token)
	mux.HandleFunc("POST /api/classes/join", need(s.joinClass))
	mux.HandleFunc("GET /api/classes/children/{childId}", need(s.childClasses))
	mux.HandleFunc("DELETE /api/classes/{classId}/children/{childId}", need(s.leaveClass))

	// live quiz: host (admin or teacher)
	mux.HandleFunc("POST /api/quiz/sessions", need(s.createSession))
	mux.HandleFunc("GET /api/quiz/sessions", need(s.pastSessions))
	mux.HandleFunc("GET /api/quiz/sessions/{sessionId}/state", need(s.hostState))
	mux.HandleFunc("POST /api/quiz/sessions/{sessionId}/start", need(s.hostAction(actionStart)))
	mux.HandleFunc("POST /api/quiz/sessions/{sessionId}/reveal", need(s.hostAction(actionReveal)))
	mux.HandleFunc("POST /api/quiz/sessions/{sessionId}/next", need(s.hostAction(actionNext)))
	mux.HandleFunc("POST /api/quiz/sessions/{sessionId}/end", need(s.hostAction(actionEnd)))
	mux.HandleFunc("POST /api/quiz/sessions/{sessionId}/release", need(s.hostAction(actionRelease)))
	// live quiz: players (no account; X-Player-Token after joining)
	mux.HandleFunc("GET /api/quiz/join/{pin}", s.checkPin)
	mux.HandleFunc("POST /api/quiz/join/{pin}", s.joinQuiz)
	mux.HandleFunc("GET /api/quiz/play/state", s.playerState)
	mux.HandleFunc("POST /api/quiz/play/answer", s.playerAnswer)
	return mux
}

// ---------------------------------------------------------------- callers

// owner is an exam/quiz author: the admin or a teacher.
type owner struct {
	Type string
	ID   uuid.UUID
}

// authorOf returns the caller as an author, or writes 403.
func authorOf(w http.ResponseWriter, r *http.Request) (owner, bool) {
	if id, ok := auth.AdminID(r); ok {
		return owner{ownerAdmin, id}, true
	}
	if id, ok := auth.TeacherID(r); ok {
		return owner{ownerTeacher, id}, true
	}
	httpx.Status(w, http.StatusForbidden)
	return owner{}, false
}

// teacherOf returns the caller's teacher id, or writes 403 (classes are
// teacher-only).
func teacherOf(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	id, ok := auth.TeacherID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
	}
	return id, ok
}

type childInfo struct {
	ID       uuid.UUID
	FamilyID uuid.UUID
	Name     string
	DOB      *time.Time
}

// age is the child's age today, or nil when the date of birth is unknown.
func (c *childInfo) age() *int {
	if c.DOB == nil {
		return nil
	}
	a := ageOn(*c.DOB, now())
	return &a
}

func (s *Service) childByID(ctx context.Context, id uuid.UUID) (*childInfo, error) {
	var c childInfo
	err := s.pool.QueryRow(ctx,
		`SELECT id, family_id, name, date_of_birth FROM children WHERE id = $1 AND NOT is_deleted`, id).
		Scan(&c.ID, &c.FamilyID, &c.Name, &c.DOB)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &c, err
}

// childAccess is how a caller may reach a child, decided from the token alone.
type childAccess int

const (
	accessDenied childAccess = iota // not a family-side token, or another child's token
	accessSelf                      // a child account token for this very child
	accessFamily                    // a parent token: the child must be in its family
)

// childAccessOf decides, before any database read, how the caller may act for
// childID. A child account token reaches only its own child id; it carries no
// familyId, and the child's family is never needed (an unlinked child has no
// restriction in exams). A parent token reaches children of its family, which
// the caller checks against the database.
func childAccessOf(r *http.Request, childID uuid.UUID) (childAccess, uuid.UUID) {
	if id, ok := auth.ChildID(r); ok {
		if id == childID {
			return accessSelf, uuid.Nil
		}
		return accessDenied, uuid.Nil
	}
	if familyID, ok := auth.FamilyID(r); ok {
		return accessFamily, familyID
	}
	return accessDenied, uuid.Nil
}

// isFamilySide: is the caller a parent or a child account (not an author)?
func isFamilySide(r *http.Request) bool {
	if _, ok := auth.FamilyID(r); ok {
		return true
	}
	_, ok := auth.ChildID(r)
	return ok
}

// ownedChild loads a child the caller may act for: a parent token's own
// family's child, or the child account itself. 403 for any other token or
// child, 404 for an unknown child. The family is read from the database every
// time (a child's family changes when it is linked or unlinked).
func (s *Service) ownedChild(w http.ResponseWriter, r *http.Request, id uuid.UUID) (*childInfo, bool) {
	access, familyID := childAccessOf(r, id)
	if access == accessDenied {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	c, err := s.childByID(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return nil, false
	}
	if c == nil {
		httpx.Error(w, http.StatusNotFound, "Uşaq tapılmadı.")
		return nil, false
	}
	if access == accessFamily && c.FamilyID != familyID {
		httpx.Status(w, http.StatusForbidden)
		return nil, false
	}
	return c, true
}

// ownedChildPath is ownedChild for a {childId} path segment.
func (s *Service) ownedChildPath(w http.ResponseWriter, r *http.Request) (*childInfo, bool) {
	id, ok := httpx.PathUUID(w, r, "childId")
	if !ok {
		return nil, false
	}
	return s.ownedChild(w, r, id)
}

// querier is a pool or a transaction.
type querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}
