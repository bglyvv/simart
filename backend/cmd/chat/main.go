// Command chat runs the chat service (teacher messaging: direct chats and groups).
// Run a single instance: live updates are woken in memory.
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
		slog.Error("chat stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("chat")

	ctx := context.Background()
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 5))
	if err != nil {
		return err
	}
	defer closeDB()

	h, err := app.Chat(ctx, d)
	if err != nil {
		return err
	}
	return httpx.Serve("chat", ":"+config.String("PORT", config.String("CHAT_PORT", "8088")), h)
}
