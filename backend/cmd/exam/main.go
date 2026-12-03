// Command exam runs the exam service (exams, classes, grading, live quizzes).
// Run a single instance: live quizzes are kept in memory.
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
		slog.Error("exam stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("exam")

	ctx := context.Background()
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 5))
	if err != nil {
		return err
	}
	defer closeDB()

	h, err := app.Exam(ctx, d)
	if err != nil {
		return err
	}
	return httpx.Serve("exam", ":"+config.String("PORT", config.String("EXAM_PORT", "8087")), h)
}
