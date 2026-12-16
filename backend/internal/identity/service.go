// Package identity is the accounts service: family signup and login, parent
// and child PINs, child profile-change requests, password reset, admin and
// partner login, and the admin's account directory.
//
// Routes and response shapes match the .NET backend exactly, so the frontend
// doesn't change. Validation messages stay in English where the .NET backend
// had them in English — the frontend maps them to Azerbaijani by substring.
package identity

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

// Config is what the service needs besides the database.
type Config struct {
	ResendAPIKey      string
	ResendFromAddress string
	FrontendBaseURL   string
}

// Service holds the dependencies of every handler.
type Service struct {
	store  *store
	tokens *auth.Tokens
	mailer *resetMailer
}

// New builds the service.
func New(pool *pgxpool.Pool, tokens *auth.Tokens, cfg Config) *Service {
	return &Service{
		store:  &store{pool: pool},
		tokens: tokens,
		mailer: newResetMailer(cfg.ResendAPIKey, cfg.ResendFromAddress, cfg.FrontendBaseURL),
	}
}

// Routes registers every endpoint this service owns.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require

	mux.HandleFunc("GET /healthz", httpx.Health)

	// family accounts
	mux.HandleFunc("POST /api/identity/signup", s.signup)
	mux.HandleFunc("POST /api/identity/login", s.login)
	mux.HandleFunc("POST /api/identity/forgot-password", s.forgotPassword)
	mux.HandleFunc("POST /api/identity/reset-password", s.resetPassword)
	mux.HandleFunc("POST /api/identity/families/{familyId}/children", need(s.addChild))
	mux.HandleFunc("GET /api/identity/families/{familyId}/children", need(s.getChildren))

	// robot guide tour: "already seen" per parent and per child
	mux.HandleFunc("GET /api/identity/families/{familyId}/guide", need(s.getGuide))
	mux.HandleFunc("PUT /api/identity/families/{familyId}/guide", need(s.putGuide))

	// PINs
	mux.HandleFunc("POST /api/identity/verify-pin", need(s.verifyPin))
	mux.HandleFunc("POST /api/identity/change-pin", need(s.changePin))
	mux.HandleFunc("POST /api/identity/children/{childId}/verify-pin", need(s.verifyChildPin))
	mux.HandleFunc("POST /api/identity/children/{childId}/set-pin", need(s.setChildPin))

	// child profile-change requests
	mux.HandleFunc("POST /api/identity/children/{childId}/profile-change-requests", need(s.requestProfileChange))
	mux.HandleFunc("GET /api/identity/children/{childId}/profile-change-requests/pending", need(s.pendingProfileChangeForChild))
	mux.HandleFunc("GET /api/identity/families/{familyId}/profile-change-requests/pending", need(s.pendingProfileChangesForFamily))
	mux.HandleFunc("POST /api/identity/profile-change-requests/{requestId}/approve", need(s.approveProfileChange))
	mux.HandleFunc("POST /api/identity/profile-change-requests/{requestId}/reject", need(s.rejectProfileChange))

	// admin and partner login
	mux.HandleFunc("POST /api/admin/login", s.adminLogin)
	mux.HandleFunc("POST /api/partners/login", s.partnerLogin)

	// admin account directory
	mux.HandleFunc("GET /api/admin/families", need(s.adminFamilies))
	mux.HandleFunc("GET /api/admin/families/deactivated", need(s.adminDeactivatedFamilies))
	mux.HandleFunc("POST /api/admin/families/{familyId}/deactivate", need(s.adminDeactivateFamily))
	mux.HandleFunc("POST /api/admin/families/{familyId}/reactivate", need(s.adminReactivateFamily))
	mux.HandleFunc("PATCH /api/admin/parents/{parentId}", need(s.adminUpdateParent))
	mux.HandleFunc("PATCH /api/admin/children/{childId}", need(s.adminUpdateChild))

	// teachers (exam module authors): login, own password, admin management
	mux.HandleFunc("POST /api/teachers/login", s.teacherLogin)
	mux.HandleFunc("POST /api/teachers/me/password", need(s.teacherChangePassword))
	mux.HandleFunc("GET /api/admin/teachers", need(s.adminTeachers))
	mux.HandleFunc("POST /api/admin/teachers", need(s.adminCreateTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/deactivate", need(s.adminDeactivateTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/reactivate", need(s.adminReactivateTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/password", need(s.adminResetTeacherPassword))

	return mux
}
