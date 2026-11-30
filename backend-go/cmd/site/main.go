// Command site runs the public-website service (books, contact form).
package main

import (
	"context"
	"log/slog"
	"os"
	"time"

	"simart/internal/platform/auth"
	"simart/internal/platform/config"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
	"simart/internal/site"
)

func main() {
	if err := run(); err != nil {
		slog.Error("site stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("site")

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

	svc := site.New(pool, tokens,
		config.Int("CONTACT_RATE_LIMIT", 5),
		config.Duration("CONTACT_RATE_WINDOW", 15*time.Minute))

	if seeded, err := svc.SeedBooks(ctx); err != nil {
		return err
	} else if seeded {
		slog.Info("seeded the starter books")
	}

	handler := httpx.Chain(svc.Routes(), httpx.RequestID, httpx.Logger("site"), httpx.Recover,
		httpx.RequireInternal(config.String("INTERNAL_TOKEN", "")))
	return httpx.Serve("site", ":"+config.String("PORT", config.String("SITE_PORT", "8082")), handler)
}
