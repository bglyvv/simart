// Command devmail is a fake mail host for local development: an IMAP and an
// SMTP server on loopback with a seeded mailbox, all in memory. It never
// sends anything anywhere: mail to its own address appears in its INBOX, the
// rest is only recorded. See "Mail (shared inbox)" in README.md.
package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"simart/internal/mail/devserver"
	"simart/internal/platform/config"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "devmail:", err)
		os.Exit(1)
	}
}

func run() error {
	// Deliberately not the .env file, and not MAIL_*: this must never pick up
	// the real mailbox's credentials.
	opts := devserver.Options{
		Username: config.String("DEVMAIL_USERNAME", "info@simart.test"),
		Password: config.String("DEVMAIL_PASSWORD", "devmail"),
		IMAPAddr: "127.0.0.1:" + config.String("DEVMAIL_IMAP_PORT", "1143"),
		SMTPAddr: "127.0.0.1:" + config.String("DEVMAIL_SMTP_PORT", "1025"),
		// No Drafts or Trash: the service creates them when first needed.
		Folders: []string{"Sent", "spambucket"},
		Log:     func(f string, a ...any) { fmt.Printf(f+"\n", a...) },
	}
	s, err := devserver.Start(opts)
	if err != nil {
		return err
	}
	defer s.Close()
	if err := s.Seed(); err != nil {
		return err
	}
	fmt.Printf("fake mailbox %s: IMAP %s, SMTP %s (Ctrl+C stops it; everything is forgotten)\n", opts.Username, s.IMAPAddr, s.SMTPAddr)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	return nil
}
