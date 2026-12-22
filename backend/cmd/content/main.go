// Command content runs the video catalog service (YouTube playlists, sync and review).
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
		slog.Error("content stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("content")

	ctx := context.Background()
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 5))
	if err != nil {
		return err
	}
	defer closeDB()

	h, err := app.Content(ctx, d)
	if err != nil {
		return err
	}
	return httpx.Serve("content", ":"+config.String("PORT", config.String("CONTENT_PORT", "8085")), h)
}
