// Package devserver is a fake mail host for tests and local development: an
// IMAP and an SMTP server for one mailbox, in memory, on loopback only. Mail
// sent to the mailbox's own address arrives in its INBOX; mail to anyone else
// is only recorded. Nothing is ever relayed.
package devserver

import (
	"bytes"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

// Options configures a Server.
type Options struct {
	Username, Password string
	IMAPAddr, SMTPAddr string   // default 127.0.0.1:0 (any free port)
	Folders            []string // besides INBOX
	// TLS, when set, makes IMAP use implicit TLS and SMTP STARTTLS.
	TLS *tls.Config
	// Basic turns off the IMAP extensions MOVE and UIDPLUS.
	Basic bool
	Log   func(format string, args ...any)
}

// Sent is one mail accepted over SMTP.
type Sent struct {
	From string
	To   []string
	Raw  []byte
}

// Server is a running fake mail host.
type Server struct {
	IMAPAddr, SMTPAddr string

	opts  Options
	user  *imapmemserver.User
	mem   *imapmemserver.Server
	smtp  *smtp.Server
	imap  *imapserver.Server
	conns *countingListener

	mu   sync.Mutex
	sent []Sent
}

// RejectPrefix: a recipient starting with it is refused, to try out errors.
const RejectPrefix = "reject"

// VanishPrefix: after a mail to a recipient starting with it, the connection
// drops without an answer, so the sender can't know whether it went out.
const VanishPrefix = "vanish"

// Start runs the servers until Close.
func Start(opts Options) (*Server, error) {
	if opts.Log == nil {
		opts.Log = func(string, ...any) {}
	}
	s := &Server{opts: opts, user: imapmemserver.NewUser(opts.Username, opts.Password), mem: imapmemserver.New()}
	s.mem.AddUser(s.user)
	for _, name := range append([]string{"INBOX"}, opts.Folders...) {
		if err := s.user.Create(name, nil); err != nil {
			return nil, err
		}
	}

	imapLn, err := listen(opts.IMAPAddr)
	if err != nil {
		return nil, err
	}
	smtpLn, err := listen(opts.SMTPAddr)
	if err != nil {
		imapLn.Close()
		return nil, err
	}
	s.IMAPAddr, s.SMTPAddr = imapLn.Addr().String(), smtpLn.Addr().String()

	caps := imap.CapSet{imap.CapIMAP4rev1: {}}
	if !opts.Basic {
		caps[imap.CapUIDPlus] = struct{}{}
		caps[imap.CapMove] = struct{}{}
	}
	quiet := log.New(io.Discard, "", 0)
	s.imap = imapserver.New(&imapserver.Options{
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return s.mem.NewSession(), nil, nil
		},
		Caps:         caps,
		InsecureAuth: true,
		Logger:       quiet,
	})
	s.conns = &countingListener{Listener: imapLn, open: map[net.Conn]bool{}}
	var ln net.Listener = s.conns
	if opts.TLS != nil {
		ln = tls.NewListener(ln, opts.TLS)
	}
	go s.imap.Serve(ln)

	s.smtp = smtp.NewServer(smtp.BackendFunc(func(c *smtp.Conn) (smtp.Session, error) { return &session{s: s, conn: c.Conn()}, nil }))
	s.smtp.Domain = "localhost"
	s.smtp.AllowInsecureAuth = opts.TLS == nil
	s.smtp.TLSConfig = opts.TLS
	s.smtp.MaxMessageBytes = 64 << 20
	s.smtp.ErrorLog = quiet
	go s.smtp.Serve(smtpLn)
	return s, nil
}

func listen(addr string) (net.Listener, error) {
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return nil, errors.New("the fake mail server only listens on a loopback address")
	}
	return net.Listen("tcp", addr)
}

// Close stops both servers.
func (s *Server) Close() {
	_ = s.imap.Close()
	_ = s.smtp.Close()
}

// Add puts a mail into a folder.
func (s *Server) Add(folder, raw string, received time.Time, flags ...imap.Flag) error {
	raw = strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\n", "\r\n")
	_, err := s.user.Append(folder, literal{bytes.NewReader([]byte(raw))}, &imap.AppendOptions{Time: received, Flags: flags})
	return err
}

// User is the mailbox, for tests that change it behind the service's back.
func (s *Server) User() *imapmemserver.User { return s.user }

// Sent lists the mails accepted over SMTP.
func (s *Server) Sent() []Sent {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Sent(nil), s.sent...)
}

// DropConnections cuts every IMAP connection, as a mail host does when it
// restarts.
func (s *Server) DropConnections() { s.conns.drop() }

// Connections is how many IMAP connections are open, and were ever made.
func (s *Server) Connections() (open, total int) {
	s.conns.mu.Lock()
	defer s.conns.mu.Unlock()
	return len(s.conns.open), s.conns.total
}

type literal struct{ *bytes.Reader }

func (l literal) Size() int64 { return l.Reader.Size() }

type countingListener struct {
	net.Listener
	mu    sync.Mutex
	open  map[net.Conn]bool
	total int
}

func (l *countingListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	cc := &countedConn{Conn: c, l: l}
	l.mu.Lock()
	l.open[cc] = true
	l.total++
	l.mu.Unlock()
	return cc, nil
}

func (l *countingListener) drop() {
	l.mu.Lock()
	var all []net.Conn
	for c := range l.open {
		all = append(all, c)
	}
	l.mu.Unlock()
	for _, c := range all {
		c.Close()
	}
}

type countedConn struct {
	net.Conn
	l *countingListener
}

func (c *countedConn) Close() error {
	c.l.mu.Lock()
	delete(c.l.open, c)
	c.l.mu.Unlock()
	return c.Conn.Close()
}

// session is one SMTP conversation.
type session struct {
	s      *Server
	conn   net.Conn
	authed bool
	from   string
	to     []string
}

func (c *session) AuthMechanisms() []string { return []string{sasl.Plain} }

func (c *session) Auth(string) (sasl.Server, error) {
	return sasl.NewPlainServer(func(_, username, password string) error {
		if username != c.s.opts.Username || password != c.s.opts.Password {
			return smtp.ErrAuthFailed
		}
		c.authed = true
		return nil
	}), nil
}

func (c *session) Mail(from string, _ *smtp.MailOptions) error {
	if !c.authed {
		return smtp.ErrAuthRequired
	}
	c.from = from
	return nil
}

func (c *session) Rcpt(to string, _ *smtp.RcptOptions) error {
	if strings.HasPrefix(strings.ToLower(to), RejectPrefix) {
		return &smtp.SMTPError{Code: 550, EnhancedCode: smtp.EnhancedCode{5, 1, 1}, Message: "No such user"}
	}
	c.to = append(c.to, to)
	return nil
}

func (c *session) Data(r io.Reader) error {
	raw, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	c.s.mu.Lock()
	c.s.sent = append(c.s.sent, Sent{From: c.from, To: c.to, Raw: raw})
	if len(c.s.sent) > 100 {
		c.s.sent = c.s.sent[1:]
	}
	c.s.mu.Unlock()
	for _, to := range c.to {
		if strings.HasPrefix(strings.ToLower(to), VanishPrefix) {
			c.conn.Close()
			return errors.New("connection dropped on purpose")
		}
	}
	for _, to := range c.to {
		if strings.EqualFold(to, c.s.opts.Username) {
			if err := c.s.Add("INBOX", string(raw), time.Now()); err != nil {
				return err
			}
			c.s.opts.Log("mail to %s delivered to the fake inbox", to)
		} else {
			c.s.opts.Log("mail to %s recorded only; nothing leaves this machine", to)
		}
	}
	return nil
}

func (c *session) Reset()        { c.from, c.to = "", nil }
func (c *session) Logout() error { return nil }
