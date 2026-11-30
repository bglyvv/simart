// Command gateway runs the public entry point in front of every service.
package main

import (
	"log/slog"
	"os"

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

	gw, err := gateway.New(gateway.Config{
		Upstreams: map[string]string{
			gateway.Identity: config.String("IDENTITY_URL", "http://localhost:8081"),
			gateway.Site:     config.String("SITE_URL", "http://localhost:8082"),
			gateway.Family:   config.String("FAMILY_URL", "http://localhost:8084"),
			gateway.Content:  config.String("CONTENT_URL", "http://localhost:8085"),
			gateway.Partners: config.String("PARTNERS_URL", "http://localhost:8086"),
			// Empty disables the fallback to the .NET backend.
			gateway.Legacy: config.String("LEGACY_URL", ""),
		},
		Routes:         gateway.DefaultRoutes,
		AllowedOrigins: config.List("CORS_ALLOWED_ORIGINS", []string{"http://localhost:5173"}),
		InternalToken:  config.String("INTERNAL_TOKEN", ""),
	})
	if err != nil {
		return err
	}

	gw.WarmUp()

	handler := httpx.Chain(gw, httpx.RequestID, httpx.Logger("gateway"), httpx.Recover)
	return httpx.Serve("gateway", ":"+config.String("PORT", config.String("GATEWAY_PORT", "8080")), handler)
}
