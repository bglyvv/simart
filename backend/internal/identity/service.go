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
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/ratelimit"
)

// Config is what the service needs besides the database.
type Config struct {
	ResendAPIKey      string
	ResendFromAddress string
	FrontendBaseURL   string
	// SeedAdminEmail names the admin whose password can't be changed in the
	// app; empty means defaultSeedEmail.
	SeedAdminEmail string
}

// Service holds the dependencies of every handler.
type Service struct {
	store       *store
	tokens      *auth.Tokens
	mailer      *resetMailer
	frontendURL string
	seedEmail   string // normalized, never empty
	// Invite-code preview and link attempts, per account and per client IP.
	codeLimitAccount *ratelimit.Limiter
	codeLimitIP      *ratelimit.Limiter
	// Public teacher signups per client IP.
	teacherSignupLimit *ratelimit.Limiter
	// Public partner signups per client IP.
	partnerSignupLimit *ratelimit.Limiter
	// Forgot-password requests, every kind: per client IP and per email.
	forgotLimitIP    *ratelimit.Limiter
	forgotLimitEmail *ratelimit.Limiter
	// Wrong current passwords at an admin's own password change, per admin.
	adminPasswordLimit *ratelimit.Limiter
	// Failed admin logins, per client IP and per email.
	adminLoginLimitIP    *ratelimit.Limiter
	adminLoginLimitEmail *ratelimit.Limiter
}

// New builds the service.
func New(pool *pgxpool.Pool, tokens *auth.Tokens, cfg Config) *Service {
	seedEmail := normalizeEmail(cfg.SeedAdminEmail)
	if seedEmail == "" {
		seedEmail = defaultSeedEmail
	}
	return &Service{
		store:  &store{pool: pool},
		tokens: tokens,
		mailer: newResetMailer(cfg.ResendAPIKey, cfg.ResendFromAddress, cfg.FrontendBaseURL),

		seedEmail:        seedEmail,
		frontendURL:      strings.TrimRight(cfg.FrontendBaseURL, "/"),
		codeLimitAccount: ratelimit.New(20, 10*time.Minute),
		codeLimitIP:      ratelimit.New(60, 10*time.Minute),

		teacherSignupLimit: ratelimit.New(10, time.Hour),
		partnerSignupLimit: ratelimit.New(10, time.Hour),
		forgotLimitIP:      ratelimit.New(20, time.Hour),
		forgotLimitEmail:   ratelimit.New(5, time.Hour),
		adminPasswordLimit: ratelimit.New(adminPasswordTries, adminPasswordWindow),

		adminLoginLimitIP:    ratelimit.New(10, 15*time.Minute),
		adminLoginLimitEmail: ratelimit.New(30, 15*time.Minute),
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
	mux.HandleFunc("GET /api/identity/families/{familyId}/children", need(s.getChildren))
	// (POST .../families/{familyId}/children, a parent creating a child
	// without a login, was removed on 2026-12-21: children sign up themselves.)

	// child accounts and linking
	mux.HandleFunc("POST /api/identity/child/signup", s.childSignup)
	mux.HandleFunc("POST /api/identity/child/login", s.childLogin)
	mux.HandleFunc("GET /api/identity/me", need(s.me))
	mux.HandleFunc("GET /api/identity/invite", need(s.getInvite))
	mux.HandleFunc("POST /api/identity/invite/regenerate", need(s.regenerateInvite))
	mux.HandleFunc("GET /api/identity/invite/{code}", need(s.previewInvite))
	mux.HandleFunc("POST /api/identity/link", need(s.link))
	mux.HandleFunc("POST /api/identity/families/{familyId}/children/{childId}/unlink", need(s.unlink))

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

	// partner signup (pending until approved) and admin approval
	mux.HandleFunc("POST /api/partners/signup", s.partnerSignup)
	mux.HandleFunc("GET /api/admin/partners", need(s.adminPartners))
	mux.HandleFunc("POST /api/admin/partners/{partnerId}/approve", need(s.adminApprovePartner))
	mux.HandleFunc("POST /api/admin/partners/{partnerId}/reject", need(s.adminRejectPartner))

	// admin accounts, managed by admins (no signup)
	mux.HandleFunc("GET /api/admin/admins", need(s.adminAdmins))
	mux.HandleFunc("POST /api/admin/admins", need(s.adminCreateAdmin))
	mux.HandleFunc("PATCH /api/admin/admins/{adminId}", need(s.adminRenameAdmin))
	mux.HandleFunc("POST /api/admin/admins/{adminId}/deactivate", need(s.adminDeactivateAdmin))
	mux.HandleFunc("POST /api/admin/admins/{adminId}/reactivate", need(s.adminReactivateAdmin))
	mux.HandleFunc("POST /api/admin/admins/{adminId}/reset-password", need(s.adminResetAdminPassword))
	mux.HandleFunc("POST /api/admin/me/password", need(s.adminChangeOwnPassword))

	// admin account directory
	mux.HandleFunc("GET /api/admin/families", need(s.adminFamilies))
	mux.HandleFunc("GET /api/admin/families/deactivated", need(s.adminDeactivatedFamilies))
	mux.HandleFunc("POST /api/admin/families/{familyId}/deactivate", need(s.adminDeactivateFamily))
	mux.HandleFunc("POST /api/admin/families/{familyId}/reactivate", need(s.adminReactivateFamily))
	mux.HandleFunc("PATCH /api/admin/parents/{parentId}", need(s.adminUpdateParent))
	mux.HandleFunc("PATCH /api/admin/children/{childId}", need(s.adminUpdateChild))

	// teachers (exam module authors): signup (pending until approved), login,
	// own password, admin management and approval
	mux.HandleFunc("POST /api/teachers/signup", s.teacherSignup)
	mux.HandleFunc("POST /api/teachers/login", s.teacherLogin)
	mux.HandleFunc("POST /api/teachers/me/password", need(s.teacherChangePassword))
	mux.HandleFunc("GET /api/admin/teachers", need(s.adminTeachers))
	mux.HandleFunc("POST /api/admin/teachers", need(s.adminCreateTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/deactivate", need(s.adminDeactivateTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/reactivate", need(s.adminReactivateTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/password", need(s.adminResetTeacherPassword))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/approve", need(s.adminApproveTeacher))
	mux.HandleFunc("POST /api/admin/teachers/{teacherId}/reject", need(s.adminRejectTeacher))

	return mux
}
