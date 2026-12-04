// Command lesson runs the lesson service (live lessons: whiteboard and voice coordination).
// Run a single instance: the live lesson state is in memory.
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
		slog.Error("lesson stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("lesson")

	ctx := context.Background()
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 5))
	if err != nil {
		return err
	}
	defer closeDB()

	h, err := app.Lesson(ctx, d)
	if err != nil {
		return err
	}
	return httpx.Serve("lesson", ":"+config.String("PORT", config.String("LESSON_PORT", "8089")), h)
}
