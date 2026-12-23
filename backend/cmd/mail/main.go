// Command mail runs the shared inbox service. DATABASE_URL is
// optional: only signatures need it.
package main

import (
	"context"
	"log/slog"
	"os"

	"simart/internal/app"
	"simart/internal/platform/config"
	"simart/internal/platform/httpx"
)

func main() {
	if err := run(); err != nil {
		slog.Error("mail stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("mail")

	ctx := context.Background()
	d, err := app.LoadWithoutDB()
	if err != nil {
		return err
	}
	if config.String("DATABASE_URL", "") != "" {
		withDB, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 2))
		if err != nil {
			slog.Error("no database: signatures are off until a restart", "err", err)
		} else {
			defer closeDB()
			d = withDB
		}
	}
	h, err := app.Mail(ctx, d)
	if err != nil {
		return err
	}
	return httpx.Serve("mail", ":"+config.String("PORT", config.String("MAIL_PORT", "8090")), h)
}
