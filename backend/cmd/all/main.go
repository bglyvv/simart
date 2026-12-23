// Command all runs the whole backend in one process: the nine services (and the
// admin resources page's backend) on private loopback ports and the gateway in
// front of them on PORT. The code is the same as the separate deployments
// (cmd/identity, cmd/site, ...); only the packaging differs. This is how the
// backend runs on Render's free plan, where one service can't wake another
// that has gone to sleep.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net"
	"net/http"
	"os"

	"simart/internal/app"
	"simart/internal/gateway"
	"simart/internal/platform/config"
	"simart/internal/platform/httpx"
	"simart/internal/resources"
)

func main() {
	if err := run(); err != nil {
		slog.Error("backend stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	_ = config.LoadDotEnv(".env")
	httpx.InitLogger("all")

	ctx := context.Background()
	// One pool shared by the services (fewer Neon connections, one
	// database round trip at start-up instead of one each). Mail uses it
	// only for signatures.
	d, closeDB, err := app.Load(ctx, config.Int("DB_MAX_CONNS", 10))
	if err != nil {
		return err
	}
	defer closeDB()
	// The services only listen on loopback, but keep the gateway-only check
	// on anyway: with no INTERNAL_TOKEN set, use a random one per start.
	if d.InternalToken == "" {
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			return err
		}
		d.InternalToken = hex.EncodeToString(b)
	}

	d.Live = &resources.Live{}

	identityH, err := app.Identity(ctx, d)
	if err != nil {
		return err
	}
	siteH, err := app.Site(ctx, d)
	if err != nil {
		return err
	}
	familyH, err := app.Family(ctx, d)
	if err != nil {
		return err
	}
	contentH, err := app.Content(ctx, d)
	if err != nil {
		return err
	}
	examH, err := app.Exam(ctx, d)
	if err != nil {
		return err
	}
	chatH, err := app.Chat(ctx, d)
	if err != nil {
		return err
	}
	lessonH, err := app.Lesson(ctx, d)
	if err != nil {
		return err
	}
	mailH, err := app.Mail(ctx, d)
	if err != nil {
		slog.Error("mail is off: fix its settings", "err", err)
		if mailH, err = app.MailOff(ctx, d); err != nil {
			return err
		}
	}
	services := []struct {
		name    string
		handler http.Handler
	}{
		{gateway.Identity, identityH},
		{gateway.Site, siteH},
		{gateway.Family, familyH},
		{gateway.Content, contentH},
		{gateway.Partners, app.Partners(d)},
		{gateway.Exam, examH},
		{gateway.Chat, chatH},
		{gateway.Lesson, lessonH},
		{gateway.Mail, mailH},
	}

	var listeners []httpx.Listener
	upstreams := map[string]string{}
	listen := func(name string, h http.Handler) error {
		// Port 0: the OS picks a free loopback port, so nothing here can clash
		// with PORT or a reserved range.
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return err
		}
		listeners = append(listeners, httpx.Listener{Name: name, Listener: ln, Handler: h})
		upstreams[name] = "http://" + ln.Addr().String()
		return nil
	}
	var names []string
	for _, s := range services {
		if err := listen(s.name, s.handler); err != nil {
			return err
		}
		names = append(names, s.name)
	}
	// The admin resources page describes this whole process, so it sits next
	// to the services; it checks them the way /readyz does.
	healthURLs := map[string]string{}
	for _, name := range names {
		healthURLs[name] = upstreams[name] + "/healthz"
	}
	resourcesH := app.Resources(d, names, func(ctx context.Context, name string) bool {
		_, ok := gateway.Probe(ctx, healthURLs[name])
		return ok
	})
	if err := listen(gateway.Resources, resourcesH); err != nil {
		return err
	}

	gwHandler, _, err := app.Gateway(upstreams, d.InternalToken)
	if err != nil {
		return err
	}
	gwLn, err := net.Listen("tcp", ":"+config.String("PORT", config.String("GATEWAY_PORT", "8080")))
	if err != nil {
		return err
	}
	listeners = append(listeners, httpx.Listener{Name: "gateway", Listener: gwLn, Handler: gwHandler})
	return httpx.ServeAll(listeners)
}
