// Package app builds each service's complete HTTP handler (service, seeds and
// middleware) from the environment. The per-service commands (cmd/identity,
// cmd/site, ...) serve one handler each; cmd/all serves all of them in one
// process behind the gateway. Both use the same code, so a service behaves
// the same however it is deployed.
package app

import (
	"context"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/chat"
	"simart/internal/content"
	"simart/internal/exam"
	"simart/internal/family"
	"simart/internal/gateway"
	"simart/internal/identity"
	"simart/internal/lesson"
	"simart/internal/mail"
	"simart/internal/partners"
	"simart/internal/platform/auth"
	"simart/internal/platform/baseline"
	"simart/internal/platform/config"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
	"simart/internal/platform/migrate"
	"simart/internal/resources"
	"simart/internal/site"
)

// Deps is what every database-backed service needs.
type Deps struct {
	Pool   *pgxpool.Pool
	Tokens *auth.Tokens
	// InternalToken is required on every request except /healthz (empty
	// disables the check); the gateway adds it.
	InternalToken string
	// Live, when set (cmd/all), is where Exam and Lesson leave their live
	// counters for the admin resources page.
	Live *resources.Live
}

// Load reads DATABASE_URL and the JWT settings and opens the pool. Call the
// returned func to close it.
func Load(ctx context.Context, maxConns int) (Deps, func(), error) {
	dbURL, err := config.Required("DATABASE_URL")
	if err != nil {
		return Deps{}, nil, err
	}
	d, err := LoadWithoutDB()
	if err != nil {
		return Deps{}, nil, err
	}
	pool, err := db.Open(ctx, dbURL, int32(maxConns))
	if err != nil {
		return Deps{}, nil, err
	}
	// The .NET-era schema, before any service's own migrations: created on an
	// empty database, only recorded on one that already has it.
	if err := baseline.Apply(ctx, pool); err != nil {
		pool.Close()
		return Deps{}, nil, err
	}
	d.Pool = pool
	return d, pool.Close, nil
}

// LoadWithoutDB reads only the JWT settings and the internal token, for a
// service that can run without a database (Pool stays nil).
func LoadWithoutDB() (Deps, error) {
	signingKey, err := config.Required("JWT_SIGNING_KEY")
	if err != nil {
		return Deps{}, err
	}
	tokens, err := auth.NewTokens(signingKey,
		config.String("JWT_ISSUER", "SimartBackend"),
		config.String("JWT_AUDIENCE", "SimartFrontend"))
	if err != nil {
		return Deps{}, err
	}
	return Deps{Tokens: tokens, InternalToken: config.String("INTERNAL_TOKEN", "")}, nil
}

// wrap adds the middleware every service shares.
func wrap(name string, routes http.Handler, d Deps) http.Handler {
	return httpx.Chain(routes, httpx.RequestID, httpx.Logger(name), httpx.Recover,
		httpx.RequireInternal(d.InternalToken))
}

// Identity is the accounts service.
func Identity(ctx context.Context, d Deps) (http.Handler, error) {
	if err := migrate.Apply(ctx, d.Pool, "identity", identity.Migrations, "migrations"); err != nil {
		return nil, err
	}
	svc := identity.New(d.Pool, d.Tokens, identity.Config{
		ResendAPIKey:      config.String("RESEND_API_KEY", ""),
		ResendFromAddress: config.String("RESEND_FROM_ADDRESS", ""),
		FrontendBaseURL:   config.String("FRONTEND_BASE_URL", "http://localhost:5173"),
		SeedAdminEmail:    config.String("ADMIN_SEED_EMAIL", ""),
	})
	// Optional: only for a fresh database (the shared one already has the admin).
	if email, pass := config.String("ADMIN_SEED_EMAIL", ""), config.String("ADMIN_SEED_PASSWORD", ""); email != "" && pass != "" {
		created, err := svc.SeedAdmin(ctx, "SİMART Admin", email, pass)
		if err != nil {
			return nil, err
		}
		if created {
			slog.Info("seeded admin account", "email", email)
		}
	}
	// Before anything is served: deactivated admins and old passwords' tokens.
	if err := svc.WatchAdminRevocations(ctx); err != nil {
		return nil, err
	}
	return wrap("identity", svc.Routes(), d), nil
}

// Site is the public website's books and contact form. On a new database
// it seeds the books.
func Site(ctx context.Context, d Deps) (http.Handler, error) {
	svc := site.New(d.Pool, d.Tokens,
		config.Int("CONTACT_RATE_LIMIT", 5),
		config.Duration("CONTACT_RATE_WINDOW", 15*time.Minute))
	seeded, err := svc.SeedBooks(ctx)
	if err != nil {
		return nil, err
	}
	if seeded {
		slog.Info("seeded the starter books")
	}
	return wrap("site", svc.Routes(), d), nil
}

// Family is the parental-control dashboard service.
func Family(ctx context.Context, d Deps) (http.Handler, error) {
	if err := migrate.Apply(ctx, d.Pool, "family", family.Migrations, "migrations"); err != nil {
		return nil, err
	}
	svc := family.New(d.Pool, d.Tokens)
	// The demo donation campaigns are opt-in (SEED_DEMO_CAMPAIGNS=1): a new
	// production database starts without them.
	seeded, err := svc.SeedCatalogs(ctx, config.Bool("SEED_DEMO_CAMPAIGNS", false))
	if err != nil {
		return nil, err
	}
	if len(seeded) > 0 {
		slog.Info("seeded catalogs", "tables", seeded)
	}
	return wrap("family", svc.Routes(), d), nil
}

// Content is playlists, videos and the YouTube sync. It applies its own
// migrations first. On a new database it seeds the playlists and videos; then
// it fills missing publish dates from YouTube in the background.
func Content(ctx context.Context, d Deps) (http.Handler, error) {
	if err := migrate.Apply(ctx, d.Pool, "content", content.Migrations, "migrations"); err != nil {
		return nil, err
	}
	svc := content.New(d.Pool, d.Tokens, config.String("YOUTUBE_API_KEY", ""))
	seeded, err := svc.SeedLibrary(ctx)
	if err != nil {
		return nil, err
	}
	if seeded {
		slog.Info("seeded the playlists and videos")
	}
	svc.BackfillPublishedDates(ctx)
	return wrap("content", svc.Routes(), d), nil
}

// Partners is vouchers and reward proposals.
func Partners(d Deps) http.Handler {
	return wrap("partners", partners.New(d.Pool, d.Tokens).Routes(), d)
}

// Exam is exams, classes, grading and live quizzes. It applies its own
// migrations first. The live quiz state is in memory: run one instance.
func Exam(ctx context.Context, d Deps) (http.Handler, error) {
	if err := migrate.Apply(ctx, d.Pool, "exam", exam.Migrations, "migrations"); err != nil {
		return nil, err
	}
	svc := exam.New(d.Pool, d.Tokens)
	if d.Live != nil {
		d.Live.Quizzes = svc.LiveCounts
	}
	return wrap("exam", svc.Routes(), d), nil
}

// Chat is teacher messaging (direct chats and groups). It applies its own
// migrations first. Live updates are woken in memory: run one instance.
func Chat(ctx context.Context, d Deps) (http.Handler, error) {
	if err := migrate.Apply(ctx, d.Pool, "chat", chat.Migrations, "migrations"); err != nil {
		return nil, err
	}
	return wrap("chat", chat.New(d.Pool, d.Tokens).Routes(), d), nil
}

// Lesson is live lessons (whiteboard and voice between browsers; this
// service coordinates them and keeps the board pictures). It applies its own
// migrations first. The live state is in memory: run one instance.
func Lesson(ctx context.Context, d Deps) (http.Handler, error) {
	if err := migrate.Apply(ctx, d.Pool, "lesson", lesson.Migrations, "migrations"); err != nil {
		return nil, err
	}
	svc := lesson.New(d.Pool, d.Tokens, lesson.Config{
		TURNURLs:       config.List("LESSON_TURN_URLS", nil),
		TURNUsername:   config.String("LESSON_TURN_USERNAME", ""),
		TURNCredential: config.String("LESSON_TURN_CREDENTIAL", ""),
	})
	if err := svc.Restore(ctx); err != nil {
		return nil, err
	}
	if d.Live != nil {
		d.Live.Lessons = svc.LiveCounts
	}
	return wrap("lesson", svc.Routes(), d), nil
}

// Mail is the shared inbox (IMAP/SMTP). It runs without mailbox credentials
// too, answering 503 not_configured. Only its signatures use the database;
// without one (d.Pool nil) they answer 503 and the inbox works. The error is a
// broken or unsafe mail setting.
func Mail(ctx context.Context, d Deps) (http.Handler, error) {
	username := config.String("MAIL_USERNAME", "")
	return mailHandler(ctx, d, mail.Config{
		IMAPAddr:      config.String("MAIL_IMAP_ADDR", "mail.your-server.de:993"),
		SMTPAddr:      config.String("MAIL_SMTP_ADDR", "mail.your-server.de:587"),
		Username:      username,
		Password:      config.String("MAIL_PASSWORD", ""),
		FromName:      config.String("MAIL_FROM_NAME", "SİMART"),
		FromAddress:   config.String("MAIL_FROM_ADDRESS", username),
		InsecureLocal: config.Bool("MAIL_INSECURE_LOCAL", false),
	})
}

// MailOff is the mail service without a mailbox (only signatures work), for
// cmd/all: a mistake in the mail settings must not stop the other services.
func MailOff(ctx context.Context, d Deps) (http.Handler, error) {
	return mailHandler(ctx, d, mail.Config{})
}

func mailHandler(ctx context.Context, d Deps, cfg mail.Config) (http.Handler, error) {
	var signatures mail.DB // stays a nil interface without a pool
	if d.Pool != nil {
		if err := migrate.Apply(ctx, d.Pool, "mail", mail.Migrations, "migrations"); err != nil {
			slog.Error("mail signatures are off", "err", err) // the inbox doesn't need them
		} else {
			signatures = d.Pool
		}
	}
	svc, err := mail.New(cfg, d.Tokens, signatures)
	if err != nil {
		return nil, err
	}
	return wrap("mail", svc.Routes(), d), nil
}

// Resources is the admin resources page's backend. Only cmd/all runs it: it
// describes this process, so it needs every service in it. services are the
// names to list, in order; healthy checks one of them.
func Resources(d Deps, services []string, healthy func(ctx context.Context, name string) bool) http.Handler {
	return wrap("resources", resources.New(resources.Config{
		Pool:            d.Pool,
		Tokens:          d.Tokens,
		Live:            d.Live,
		Services:        services,
		Healthy:         healthy,
		Commit:          config.String("RENDER_GIT_COMMIT", ""),
		RenderAPIKey:    config.String("RENDER_API_KEY", ""),
		RenderServiceID: config.String("RENDER_SERVICE_ID", ""),
	}).Routes(), d)
}

// Gateway builds the gateway in front of the given upstreams (keyed by
// gateway.Identity, gateway.Site, ...). It returns the *gateway.Gateway too,
// so the caller can WarmUp.
func Gateway(upstreams map[string]string, internalToken string) (http.Handler, *gateway.Gateway, error) {
	routes := gateway.DefaultRoutes
	if upstreams[gateway.Resources] != "" {
		routes = slices.Concat(routes, gateway.ResourcesRoutes)
	}
	gw, err := gateway.New(gateway.Config{
		Upstreams:      upstreams,
		Routes:         routes,
		AllowedOrigins: config.List("CORS_ALLOWED_ORIGINS", []string{"http://localhost:5173"}),
		InternalToken:  internalToken,
	})
	if err != nil {
		return nil, nil, err
	}
	return httpx.Chain(gw, httpx.RequestID, httpx.Logger("gateway"), httpx.Recover), gw, nil
}
