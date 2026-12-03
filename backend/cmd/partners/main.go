// Command partners runs the partner service (QR vouchers and reward proposals).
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
		slog.Error("partners stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("partners")

	ctx := context.Background()
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 5))
	if err != nil {
		return err
	}
	defer closeDB()

	h := app.Partners(d)
	return httpx.Serve("partners", ":"+config.String("PORT", config.String("PARTNERS_PORT", "8086")), h)
}
