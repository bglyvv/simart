package mail

import (
	"context"
	"crypto/tls"
	"errors"
	"log/slog"
	"mime"
	"net"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/charset"
)

const (
	maxIMAPConns = 3                // connections to the mailbox at once
	loginTimeout = 20 * time.Second // connect + TLS + login
	probeTimeout = 5 * time.Second  // NOOP on a connection that sat idle
	probeAfter   = 5 * time.Second
	idleTTL      = 3 * time.Minute // unused connections are closed after this
	// After a refused login, don't try again for a while: repeated failures
	// can get the server's address blocked by the mail host.
	authBackoff = time.Minute
)

// pool keeps a few logged-in IMAP connections. A connection serves one
// request at a time. If the request's context ends while it is in use, or it
// fails in any way other than a clean "NO" answer, it is closed and never
// reused, so an interrupted request can't leave half-read data for the next.
type pool struct {
	cfg     Config
	slots   chan struct{}
	idleTTL time.Duration

	mu         sync.Mutex
	idle       []*imapConn // oldest first
	reaper     *time.Timer
	authFailed time.Time
}

type imapConn struct {
	*imapclient.Client
	raw      net.Conn
	lastUsed time.Time
}

func newPool(cfg Config) *pool {
	return &pool{cfg: cfg, slots: make(chan struct{}, maxIMAPConns), idleTTL: idleTTL}
}

// do runs fn with a logged-in connection. fn must read every command it starts
// to its end. With retry (only for operations that are safe to repeat), a
// reused connection that turns out to be dead is replaced once.
func (p *pool) do(ctx context.Context, retry bool, fn func(*imapclient.Client) error) error {
	select {
	case p.slots <- struct{}{}:
		defer func() { <-p.slots }()
	case <-ctx.Done():
		return ctx.Err()
	}

	// A write can't be repeated blindly, so always probe before one.
	cn, reused, err := p.get(ctx, !retry)
	if err != nil {
		return err
	}
	err, ok := p.run(ctx, cn, fn)
	if !ok && retry && reused && ctx.Err() == nil {
		// Its siblings have most likely been dropped too: start afresh.
		if cn, err = p.dial(ctx); err != nil {
			return err
		}
		err, _ = p.run(ctx, cn, fn)
	}
	return err
}

// run calls fn and puts the connection back or closes it. ok is false when
// the connection broke.
func (p *pool) run(ctx context.Context, cn *imapConn, fn func(*imapclient.Client) error) (err error, ok bool) {
	stop := context.AfterFunc(ctx, func() { cn.raw.Close() })
	defer func() {
		if v := recover(); v != nil {
			stop()
			cn.drop()
			panic(v)
		}
	}()
	err = fn(cn.Client)
	if !stop() {
		cn.drop()
		if err == nil {
			return nil, true // finished just before the deadline
		}
		return errors.Join(ctx.Err(), err), false
	}
	var refused *imap.Error
	var ae *apiError
	if err != nil && !errors.As(err, &refused) && !errors.As(err, &ae) {
		cn.drop()
		return err, false
	}
	p.put(cn)
	return err, true
}

func (p *pool) get(ctx context.Context, probe bool) (cn *imapConn, reused bool, err error) {
	for {
		p.mu.Lock()
		n := len(p.idle)
		if n == 0 {
			p.mu.Unlock()
			cn, err = p.dial(ctx)
			return cn, false, err
		}
		cn = p.idle[n-1]
		p.idle = p.idle[:n-1]
		p.mu.Unlock()

		select {
		case <-cn.Closed():
			cn.drop()
			continue
		default:
		}
		if (probe || time.Since(cn.lastUsed) > probeAfter) && !cn.alive(ctx) {
			cn.drop()
			if ctx.Err() != nil {
				return nil, false, ctx.Err()
			}
			continue
		}
		return cn, true, nil
	}
}

func (p *pool) put(cn *imapConn) {
	cn.lastUsed = time.Now()
	p.mu.Lock()
	defer p.mu.Unlock()
	p.idle = append(p.idle, cn)
	if p.reaper == nil {
		p.reaper = time.AfterFunc(p.idleTTL, p.reap)
	}
}

// reap closes connections nobody used for idleTTL. The timer only exists while
// there are idle connections.
func (p *pool) reap() {
	p.mu.Lock()
	defer p.mu.Unlock()
	keep := p.idle[:0]
	next := p.idleTTL
	for _, cn := range p.idle {
		left := p.idleTTL - time.Since(cn.lastUsed)
		if left <= 0 {
			go cn.logout()
			continue
		}
		next = min(next, left)
		keep = append(keep, cn)
	}
	clear(p.idle[len(keep):])
	p.idle = keep
	p.reaper = nil
	if len(keep) > 0 {
		p.reaper = time.AfterFunc(next, p.reap)
	}
}

func (p *pool) dial(ctx context.Context) (*imapConn, error) {
	p.mu.Lock()
	blocked := !p.authFailed.IsZero() && time.Since(p.authFailed) < authBackoff
	p.mu.Unlock()
	if blocked {
		return nil, errAuthFailed
	}

	ctx, cancel := context.WithTimeout(ctx, loginTimeout)
	defer cancel()
	raw, err := (&net.Dialer{}).DialContext(ctx, "tcp", p.cfg.IMAPAddr)
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { raw.Close() })
	defer stop()

	opts := &imapclient.Options{WordDecoder: &mime.WordDecoder{CharsetReader: charset.Reader}}
	var c *imapclient.Client
	_, port, _ := net.SplitHostPort(p.cfg.IMAPAddr)
	switch {
	case p.cfg.InsecureLocal:
		c = imapclient.New(raw, opts)
	case port == "143":
		opts.TLSConfig = p.cfg.tlsFor(p.cfg.IMAPAddr)
		if c, err = imapclient.NewStartTLS(raw, opts); err != nil {
			raw.Close()
			return nil, err
		}
	default:
		tc := tls.Client(raw, p.cfg.tlsFor(p.cfg.IMAPAddr))
		if err := tc.HandshakeContext(ctx); err != nil {
			raw.Close()
			return nil, err
		}
		c = imapclient.New(tc, opts)
	}
	cn := &imapConn{Client: c, raw: raw, lastUsed: time.Now()}
	if err := c.WaitGreeting(); err != nil {
		cn.drop()
		return nil, err
	}
	if err := c.Login(p.cfg.Username, p.cfg.Password).Wait(); err != nil {
		cn.drop()
		var refused *imap.Error
		if errors.As(err, &refused) && refused.Type == imap.StatusResponseTypeNo && refused.Code != imap.ResponseCodeUnavailable {
			slog.Error("the mail server refused the mailbox login", "code", string(refused.Code))
			p.mu.Lock()
			p.authFailed = time.Now()
			p.mu.Unlock()
			return nil, errAuthFailed
		}
		return nil, err
	}
	return cn, nil
}

func (cn *imapConn) alive(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { cn.raw.Close() })
	err := cn.Noop().Wait()
	return stop() && err == nil
}

// drop closes the connection without waiting for the client's reader.
func (cn *imapConn) drop() {
	cn.raw.Close()
	go cn.Client.Close()
}

func (cn *imapConn) logout() {
	t := time.AfterFunc(probeTimeout, func() { cn.raw.Close() })
	defer t.Stop()
	_ = cn.Logout().Wait()
	cn.drop()
}
