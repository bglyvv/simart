package mail

import (
	"net/http"
	netmail "net/mail"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/ratelimit"
)

const (
	sendsPerHour = 60
	// Composing keeps files on disk, but still: not everyone at once.
	maxComposing = 4
)

// Service serves /api/mail.
type Service struct {
	cfg    Config
	tokens *auth.Tokens
	pool   *pool
	db     DB // signatures only; nil: not available
	from   *netmail.Address
	sends  *ratelimit.Limiter
	// composing limits requests that carry attachments.
	composing chan struct{}

	foldersMu sync.Mutex
	folders   folderMap
}

// New checks the settings; it doesn't connect. Without a username and
// password the service runs and answers 503 not_configured. db is only for
// signatures; without one (nil) those answer 503 and the rest works.
func New(cfg Config, tokens *auth.Tokens, db DB) (*Service, error) {
	cfg, err := cfg.normalize()
	if err != nil {
		return nil, err
	}
	cleanTempFiles(os.TempDir(), time.Now())
	return &Service{
		cfg:       cfg,
		tokens:    tokens,
		pool:      newPool(cfg),
		db:        db,
		from:      &netmail.Address{Name: cfg.FromName, Address: cfg.FromAddress},
		sends:     ratelimit.New(sendsPerHour, time.Hour),
		composing: make(chan struct{}, maxComposing),
	}, nil
}

// Routes returns the service's handler.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", httpx.Health)

	signature := func(pattern string, h func(http.ResponseWriter, *http.Request, uuid.UUID) error) {
		mux.HandleFunc(pattern, s.tokens.Require(func(w http.ResponseWriter, r *http.Request) {
			admin, ok := auth.AdminID(r)
			if !ok {
				httpx.Status(w, http.StatusForbidden)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store")
			if err := h(w, r, admin); err != nil {
				fail(w, r, err)
			}
		}))
	}
	// These work without a mailbox too.
	signature("GET /api/mail/signatures", s.getSignatures)
	signature("PUT /api/mail/signatures/personal", s.putPersonalSignature)
	signature("PUT /api/mail/signatures/shared", s.putSharedSignature)
	signature("PUT /api/mail/signatures/settings", s.putSignatureSettings)

	admin := func(pattern string, h func(http.ResponseWriter, *http.Request) error) {
		mux.HandleFunc(pattern, s.tokens.Require(func(w http.ResponseWriter, r *http.Request) {
			if !auth.IsAdmin(r) {
				httpx.Status(w, http.StatusForbidden)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if !s.cfg.Configured() {
				fail(w, r, errNotConfigured)
				return
			}
			if err := h(w, r); err != nil {
				fail(w, r, err)
			}
		}))
	}
	admin("GET /api/mail/folders", s.getFolders)
	admin("GET /api/mail/folders/{slug}/messages", s.listMessages)
	admin("GET /api/mail/folders/{slug}/messages/{uid}", s.getMessage)
	admin("GET /api/mail/folders/{slug}/messages/{uid}/attachments/{index}", s.getAttachment)
	admin("POST /api/mail/folders/{slug}/messages/flags", s.setFlags)
	admin("POST /api/mail/folders/{slug}/messages/move", s.moveMessages)
	admin("POST /api/mail/folders/{slug}/messages/delete", s.deleteMessages)
	admin("POST /api/mail/send", s.send)
	admin("POST /api/mail/drafts", s.saveDraft)
	return mux
}
