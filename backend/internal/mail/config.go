// Package mail is the shared inbox (email.simart.az): one mailbox, hosted
// elsewhere, read over IMAP and sent from over SMTP. Only admin accounts may
// use it. The service keeps nothing itself and never touches the database, so
// using (or not using) it can't keep the database awake.
package mail

import (
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	netmail "net/mail"
	"strings"
)

// Config is the mailbox and how to reach it.
type Config struct {
	IMAPAddr    string // host:port; implicit TLS, except port 143 (STARTTLS)
	SMTPAddr    string // host:port; STARTTLS, except port 465 (implicit TLS)
	Username    string
	Password    string
	FromName    string
	FromAddress string // defaults to Username

	// InsecureLocal allows plaintext connections, for the fake server in
	// cmd/devmail. Only accepted when both hosts are loopback.
	InsecureLocal bool

	// TLS overrides the client TLS settings (tests only: a private CA).
	TLS *tls.Config
}

// Configured reports whether there is a mailbox to log in to.
func (c Config) Configured() bool { return c.Username != "" && c.Password != "" }

// normalize fills defaults and rejects unsafe or broken settings. Errors never
// contain the credentials.
func (c Config) normalize() (Config, error) {
	if !c.Configured() {
		return c, nil
	}
	for _, a := range []struct{ name, addr string }{{"MAIL_IMAP_ADDR", c.IMAPAddr}, {"MAIL_SMTP_ADDR", c.SMTPAddr}} {
		host, port, err := net.SplitHostPort(a.addr)
		if err != nil || host == "" || port == "" {
			return c, fmt.Errorf("%s must be host:port", a.name)
		}
		if c.InsecureLocal && !isLoopback(host) {
			return c, fmt.Errorf("MAIL_INSECURE_LOCAL is only allowed with a loopback %s", a.name)
		}
	}
	if c.FromAddress == "" {
		c.FromAddress = c.Username
	}
	from, err := netmail.ParseAddress(c.FromAddress)
	if err != nil || !isASCII(from.Address) {
		return c, errors.New("MAIL_FROM_ADDRESS (or MAIL_USERNAME) must be an email address")
	}
	c.FromAddress = from.Address
	c.FromName = oneLine(c.FromName)
	return c, nil
}

func isLoopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (c Config) tlsFor(addr string) *tls.Config {
	t := &tls.Config{}
	if c.TLS != nil {
		t = c.TLS.Clone()
	}
	t.MinVersion = tls.VersionTLS12
	t.ServerName, _, _ = net.SplitHostPort(addr)
	return t
}
