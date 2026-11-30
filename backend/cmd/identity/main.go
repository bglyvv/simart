// Command identity runs the accounts service.
package main

import (
	"context"
	"log/slog"
	"os"

	"simart/internal/identity"
	"simart/internal/platform/auth"
	"simart/internal/platform/config"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

func main() {
	if err := run(); err != nil {
		slog.Error("identity stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("identity")

	dbURL, err := config.Required("DATABASE_URL")
	if err != nil {
		return err
	}
	signingKey, err := config.Required("JWT_SIGNING_KEY")
	if err != nil {
		return err
	}
	tokens, err := auth.NewTokens(signingKey,
		config.String("JWT_ISSUER", "SimartBackend"),
		config.String("JWT_AUDIENCE", "SimartFrontend"))
	if err != nil {
		return err
	}

	ctx := context.Background()
	pool, err := db.Open(ctx, dbURL, int32(config.Int("DB_MAX_CONNS", 5)))
	if err != nil {
		return err
	}
	defer pool.Close()

	svc := identity.New(pool, tokens, identity.Config{
		ResendAPIKey:      config.String("RESEND_API_KEY", ""),
		ResendFromAddress: config.String("RESEND_FROM_ADDRESS", ""),
		FrontendBaseURL:   config.String("FRONTEND_BASE_URL", "http://localhost:5173"),
	})

	// Optional: only for a fresh database (the shared one already has the admin).
	if email, pass := config.String("ADMIN_SEED_EMAIL", ""), config.String("ADMIN_SEED_PASSWORD", ""); email != "" && pass != "" {
		created, err := svc.SeedAdmin(ctx, "SİMART Admin", email, pass)
		if err != nil {
			return err
		}
		if created {
			slog.Info("seeded admin account", "email", email)
		}
	}

	handler := httpx.Chain(svc.Routes(), httpx.RequestID, httpx.Logger("identity"), httpx.Recover,
		httpx.RequireInternal(config.String("INTERNAL_TOKEN", "")))
	return httpx.Serve("identity", ":"+config.String("PORT", config.String("IDENTITY_PORT", "8081")), handler)
}
