package httpx

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// Serve runs the server until SIGINT/SIGTERM, then drains in-flight requests
// for up to 15 seconds.
func Serve(service, addr string, handler http.Handler) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	return ServeAll([]Listener{{Name: service, Listener: ln, Handler: handler}})
}

// Listener is one server for ServeAll.
type Listener struct {
	Name     string
	Listener net.Listener
	Handler  http.Handler
}

// ServeAll serves every listener until one of them fails or SIGINT/SIGTERM
// arrives, then shuts them all down, draining in-flight requests for up to 15
// seconds.
func ServeAll(listeners []Listener) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	servers := make([]*http.Server, len(listeners))
	errc := make(chan error, len(listeners))
	for i, l := range listeners {
		srv := &http.Server{
			Handler:           l.Handler,
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       60 * time.Second,
			WriteTimeout:      60 * time.Second,
			IdleTimeout:       120 * time.Second,
		}
		servers[i] = srv
		go func(name string, ln net.Listener) {
			slog.Info("listening", "service", name, "addr", ln.Addr().String())
			errc <- srv.Serve(ln)
		}(l.Name, l.Listener)
	}

	var serveErr error
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			serveErr = err
		}
	case <-ctx.Done():
	}

	slog.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	errs := []error{serveErr}
	for _, srv := range servers {
		errs = append(errs, srv.Shutdown(shutdownCtx))
	}
	return errors.Join(errs...)
}

// InitLogger sets a JSON slog logger as the default.
func InitLogger(service string) {
	level := slog.LevelInfo
	if os.Getenv("LOG_LEVEL") == "debug" {
		level = slog.LevelDebug
	}
	h := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level})
	slog.SetDefault(slog.New(h).With("service", service))
}
