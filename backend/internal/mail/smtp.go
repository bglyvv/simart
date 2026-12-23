package mail

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log/slog"
	"net"
	"strings"
	"time"

	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

const (
	sendTimeout     = 60 * time.Second // the whole SMTP conversation
	smtpDialTimeout = 15 * time.Second
	smtpStepTimeout = 30 * time.Second
)

// submit hands a finished mail to the mail host. The error is an *apiError
// that says whether the mail may have gone out.
func (c Config) submit(ctx context.Context, recipients []string, body io.Reader, size int64) error {
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()

	unavailable := func(step string, err error) error {
		slog.Error("sending mail failed", "step", step, "err", err)
		var refused *smtp.SMTPError
		if errors.As(err, &refused) {
			return sendFailed("E-poçt serveri məktubu qəbul etmədi. Bir az sonra yenidən cəhd edin.")
		}
		return errUnavailable
	}

	raw, err := (&net.Dialer{Timeout: smtpDialTimeout}).DialContext(ctx, "tcp", c.SMTPAddr)
	if err != nil {
		return unavailable("connect", err)
	}
	defer raw.Close()
	defer context.AfterFunc(ctx, func() { raw.Close() })()

	_, port, _ := net.SplitHostPort(c.SMTPAddr)
	var cl *smtp.Client
	switch {
	case c.InsecureLocal:
		cl = smtp.NewClient(raw)
	case port == "465":
		tc := tls.Client(raw, c.tlsFor(c.SMTPAddr))
		if err := tc.HandshakeContext(ctx); err != nil {
			return unavailable("tls", err)
		}
		cl = smtp.NewClient(tc)
	default:
		if cl, err = smtp.NewClientStartTLS(raw, c.tlsFor(c.SMTPAddr)); err != nil {
			return unavailable("starttls", err)
		}
	}
	cl.CommandTimeout = smtpStepTimeout
	cl.SubmissionTimeout = sendTimeout
	_, domain, _ := strings.Cut(c.FromAddress, "@")
	if err := cl.Hello(domain); err != nil {
		return unavailable("hello", err)
	}

	auth := sasl.NewPlainClient("", c.Username, c.Password)
	if !cl.SupportsAuth(sasl.Plain) && cl.SupportsAuth(sasl.Login) {
		auth = sasl.NewLoginClient(c.Username, c.Password)
	}
	if err := cl.Auth(auth); err != nil {
		var refused *smtp.SMTPError
		if errors.As(err, &refused) && refused.Code >= 500 {
			slog.Error("the mail server refused the mailbox login for sending", "code", refused.Code)
			return errAuthFailed
		}
		return unavailable("auth", err)
	}
	if err := cl.Mail(c.FromAddress, &smtp.MailOptions{Size: size}); err != nil {
		return unavailable("from", err)
	}
	var refusedTo []string // ask about all of them, to name every bad one at once
	for _, to := range recipients {
		if err := cl.Rcpt(to, nil); err != nil {
			var refused *smtp.SMTPError
			if errors.As(err, &refused) && refused.Code != 421 { // 421: the server is closing
				slog.Warn("the mail server refused a recipient", "code", refused.Code)
				refusedTo = append(refusedTo, to)
				continue
			}
			return unavailable("recipient", err)
		}
	}
	if len(refusedTo) > 0 {
		return recipientRefused(refusedTo)
	}
	w, err := cl.Data()
	if err != nil {
		return unavailable("data", err)
	}
	if _, err := io.Copy(w, body); err != nil {
		return unavailable("body", err) // cut off before the final dot: not delivered
	}
	if err := w.Close(); err != nil {
		var refused *smtp.SMTPError
		if errors.As(err, &refused) {
			slog.Error("the mail server refused a mail", "code", refused.Code)
			return sendFailed("E-poçt serveri məktubu qəbul etmədi.")
		}
		slog.Error("no answer after sending a mail", "err", err)
		return errUnconfirmed
	}
	_ = cl.Quit()
	return nil
}
