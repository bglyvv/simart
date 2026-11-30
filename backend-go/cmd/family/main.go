// Command family runs the parental-control dashboard service.
package main

import (
	"context"
	"log/slog"
	"os"

	"simart/internal/family"
	"simart/internal/platform/auth"
	"simart/internal/platform/config"
	"simart/internal/platform/db"
	"simart/internal/platform/httpx"
)

func main() {
	if err := run(); err != nil {
		slog.Error("family stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("family")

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

	svc := family.New(pool, tokens)

	if seeded, err := svc.SeedCatalogs(ctx); err != nil {
		return err
	} else if len(seeded) > 0 {
		slog.Info("seeded catalogs", "tables", seeded)
	}

	handler := httpx.Chain(svc.Routes(), httpx.RequestID, httpx.Logger("family"), httpx.Recover,
		httpx.RequireInternal(config.String("INTERNAL_TOKEN", "")))
	return httpx.Serve("family", ":"+config.String("PORT", config.String("FAMILY_PORT", "8084")), handler)
}
