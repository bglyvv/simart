// Command gateway runs the public entry point in front of every service.
package main

import (
	"log/slog"
	"os"

	"simart/internal/app"
	"simart/internal/gateway"
	"simart/internal/platform/config"
	"simart/internal/platform/httpx"
)

func main() {
	if err := run(); err != nil {
		slog.Error("gateway stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("gateway")

	h, gw, err := app.Gateway(map[string]string{
		gateway.Identity: config.String("IDENTITY_URL", "http://localhost:8081"),
		gateway.Site:     config.String("SITE_URL", "http://localhost:8082"),
		gateway.Family:   config.String("FAMILY_URL", "http://localhost:8084"),
		gateway.Content:  config.String("CONTENT_URL", "http://localhost:8085"),
		gateway.Partners: config.String("PARTNERS_URL", "http://localhost:8086"),
		gateway.Exam:     config.String("EXAM_URL", "http://localhost:8087"),
		gateway.Chat:     config.String("CHAT_URL", "http://localhost:8088"),
		gateway.Lesson:   config.String("LESSON_URL", "http://localhost:8089"),
		gateway.Mail:     config.String("MAIL_URL", "http://localhost:8090"),
		// Optional fallback for unmatched routes; empty disables it.
		gateway.Legacy: config.String("LEGACY_URL", ""),
	}, config.String("INTERNAL_TOKEN", ""))
	if err != nil {
		return err
	}
	gw.WarmUp()
	return httpx.Serve("gateway", ":"+config.String("PORT", config.String("GATEWAY_PORT", "8080")), h)
}
