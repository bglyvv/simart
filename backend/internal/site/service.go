// Package site is the service behind the public website (the index page and
// its sister pages): the landing page's book catalog with its admin
// management, and the "Əlaqə" contact form with the admin's inbox.
package site

import (
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
	"simart/internal/platform/ratelimit"
)

// Service holds the dependencies of every handler.
type Service struct {
	store         *store
	tokens        *auth.Tokens
	contactLimits *ratelimit.Limiter
}

// New builds the service. The contact form allows contactLimit messages per
// contactWindow per client (5 per 15 minutes in production).
func New(pool *pgxpool.Pool, tokens *auth.Tokens, contactLimit int, contactWindow time.Duration) *Service {
	return &Service{
		store:         &store{pool: pool},
		tokens:        tokens,
		contactLimits: ratelimit.New(contactLimit, contactWindow),
	}
}

// Routes registers every endpoint this service owns.
func (s *Service) Routes() http.Handler {
	mux := http.NewServeMux()
	need := s.tokens.Require

	mux.HandleFunc("GET /healthz", httpx.Health)

	// books: public reads
	mux.HandleFunc("GET /api/books", s.listBooks)
	mux.HandleFunc("GET /api/books/images/{id}", s.bookImage)

	// books: admin
	mux.HandleFunc("GET /api/books/deleted", need(s.deletedBooks))
	mux.HandleFunc("POST /api/books", need(s.createBook))
	mux.HandleFunc("PUT /api/books/order", need(s.reorderBooks))
	mux.HandleFunc("PUT /api/books/{id}", need(s.updateBook))
	mux.HandleFunc("DELETE /api/books/{id}", need(s.deleteBook))
	mux.HandleFunc("POST /api/books/{id}/restore", need(s.restoreBook))
	mux.HandleFunc("POST /api/books/images", need(s.uploadBookImage))

	// contact form and the admin inbox
	mux.HandleFunc("POST /api/contact/messages", s.contactLimits.Middleware(httpx.ClientIP, s.sendContactMessage))
	mux.HandleFunc("GET /api/admin/contact-messages", need(s.listContactMessages))
	mux.HandleFunc("POST /api/admin/contact-messages/{id}/read", need(s.markContactMessageRead))

	return mux
}
