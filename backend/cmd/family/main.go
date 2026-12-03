// Command family runs the parental-control dashboard service.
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
		slog.Error("family stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("family")

	ctx := context.Background()
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 5))
	if err != nil {
		return err
	}
	defer closeDB()

	h, err := app.Family(ctx, d)
	if err != nil {
		return err
	}
	return httpx.Serve("family", ":"+config.String("PORT", config.String("FAMILY_PORT", "8084")), h)
}
