package mail

import (
	"github.com/emersion/go-imap/v2/imapclient"
	"os"
	"path/filepath"
	"regexp"

	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	netmail "net/mail"
	"net/textproto"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/google/uuid"

	"simart/internal/mail/devserver"
	"simart/internal/platform/auth"
	"simart/internal/platform/ratelimit"
)

const (
	testUser = "info@simart.test"
	testPass = "devmail"
	png      = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)

type env struct {
	t     *testing.T
	dev   *devserver.Server
	svc   *Service
	h     http.Handler
	admin string
	tok   *auth.Tokens
	db    *fakeDB
}

func newEnv(t *testing.T, change func(*devserver.Options, *Config)) *env {
	t.Helper()
	opts := devserver.Options{Username: testUser, Password: testPass, Folders: []string{"Sent"}}
	cfg := Config{Username: testUser, Password: testPass, FromName: "SİMART", FromAddress: testUser, InsecureLocal: true}
	if change != nil {
		change(&opts, &cfg)
	}
	dev, err := devserver.Start(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(dev.Close)
	if cfg.IMAPAddr == "" {
		cfg.IMAPAddr = dev.IMAPAddr
	}
	if cfg.SMTPAddr == "" {
		cfg.SMTPAddr = dev.SMTPAddr
	}
	tok, err := auth.NewTokens(strings.Repeat("k", 40), "SimartBackend", "SimartFrontend")
	if err != nil {
		t.Fatal(err)
	}
	db := &fakeDB{}
	t.Cleanup(func() {
		// Every test of the inbox also checks this.
		if n := db.calls.Load(); n != 0 && !db.expected {
			t.Errorf("the inbox made %d database calls", n)
		}
	})
	svc, err := New(cfg, tok, db)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := tok.IssueAdmin(uuid.New(), "admin@simart.test")
	if err != nil {
		t.Fatal(err)
	}
	return &env{t: t, dev: dev, svc: svc, h: svc.Routes(), admin: admin, tok: tok, db: db}
}

func (e *env) add(folder, raw string, flags ...imap.Flag) {
	e.t.Helper()
	if err := e.dev.Add(folder, raw, time.Now(), flags...); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) request(method, path, contentType, token string, body io.Reader) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, body)
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	e.h.ServeHTTP(w, r)
	return w
}

func (e *env) get(path string, want int, out any) *httptest.ResponseRecorder {
	e.t.Helper()
	w := e.request("GET", path, "", e.admin, nil)
	e.check(w, want, out)
	return w
}

func (e *env) post(path string, body any, want int, out any) {
	e.t.Helper()
	b, _ := json.Marshal(body)
	e.check(e.request("POST", path, "application/json", e.admin, bytes.NewReader(b)), want, out)
}

func (e *env) check(w *httptest.ResponseRecorder, want int, out any) {
	e.t.Helper()
	if w.Code != want {
		e.t.Fatalf("status %d, want %d: %.300s", w.Code, want, w.Body)
	}
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			e.t.Fatalf("%v in %.300s", err, w.Body)
		}
	}
}

type upload struct{ name, contentType, data string }

func (e *env) compose(path string, msg any, files []upload, want int, out any) {
	e.t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	j, _ := json.Marshal(msg)
	_ = mw.WriteField("message", string(j))
	for _, f := range files {
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": "attachments", "filename": f.name}))
		h.Set("Content-Type", f.contentType)
		p, _ := mw.CreatePart(h)
		_, _ = io.WriteString(p, f.data)
	}
	_ = mw.Close()
	e.check(e.request("POST", path, mw.FormDataContentType(), e.admin, &b), want, out)
}

type apiErr struct{ Error, Code string }

func (e *env) list(folder, query string) messageList {
	e.t.Helper()
	var l messageList
	e.get("/api/mail/folders/"+folder+"/messages"+query, 200, &l)
	return l
}

func (e *env) open(folder string, uid, validity uint32) messageDetail {
	e.t.Helper()
	var d messageDetail
	e.get(fmt.Sprintf("/api/mail/folders/%s/messages/%d?uidValidity=%d", folder, uid, validity), 200, &d)
	return d
}

func (e *env) only(folder string) messageDetail {
	e.t.Helper()
	l := e.list(folder, "")
	if len(l.Messages) != 1 {
		e.t.Fatalf("%s has %d messages, want 1", folder, len(l.Messages))
	}
	return e.open(folder, l.Messages[0].UID, l.UIDValidity)
}

func plain(subject, body string) string {
	return "From: Ali <ali@example.com>\nTo: info@simart.test\nSubject: " + subject +
		"\nDate: Tue, 22 Dec 2026 10:00:00 +0400\nMessage-ID: <" + strings.ReplaceAll(subject, " ", "-") + "@example.com>\nContent-Type: text/plain; charset=utf-8\n\n" + body + "\n"
}

func TestAccess(t *testing.T) {
	e := newEnv(t, nil)
	paths := []string{"GET /api/mail/folders", "GET /api/mail/folders/inbox/messages", "GET /api/mail/folders/inbox/messages/1?uidValidity=1",
		"GET /api/mail/folders/inbox/messages/1/attachments/0?uidValidity=1", "POST /api/mail/folders/inbox/messages/flags",
		"POST /api/mail/folders/inbox/messages/move", "POST /api/mail/folders/trash/messages/delete", "POST /api/mail/send", "POST /api/mail/drafts"}
	family, err := e.tok.IssueFamily(uuid.New(), uuid.New(), "p@example.com")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range paths {
		method, path, _ := strings.Cut(p, " ")
		if w := e.request(method, path, "", "", nil); w.Code != 401 {
			t.Errorf("%s without a token: %d", p, w.Code)
		}
		if w := e.request(method, path, "", family, nil); w.Code != 403 {
			t.Errorf("%s with a family token: %d", p, w.Code)
		}
	}
	if w := e.request("GET", "/healthz", "", "", nil); w.Code != 200 {
		t.Errorf("healthz: %d", w.Code)
	}
	if _, total := e.dev.Connections(); total != 0 {
		t.Errorf("refused calls and healthz opened %d mail connections", total)
	}
}

func TestNotConfigured(t *testing.T) {
	e := newEnv(t, func(_ *devserver.Options, c *Config) { *c = Config{} })
	var a apiErr
	e.get("/api/mail/folders", 503, &a)
	if a.Code != "not_configured" || a.Error == "" {
		t.Errorf("%+v", a)
	}
	e.compose("/api/mail/send", outgoing{}, nil, 503, &a)
}

func TestInsecureOnlyOnLoopback(t *testing.T) {
	_, err := New(Config{IMAPAddr: "mail.example.com:143", SMTPAddr: "127.0.0.1:25", Username: "a@example.com", Password: "x", InsecureLocal: true}, nil, nil)
	if err == nil {
		t.Error("insecure mode was accepted for a remote host")
	}
}

func TestWrongPasswordAndNoServer(t *testing.T) {
	e := newEnv(t, func(_ *devserver.Options, c *Config) { c.Password = "secret-wrong" })
	var a apiErr
	w := e.get("/api/mail/folders", 502, &a)
	if a.Code != "mail_auth_failed" || strings.Contains(w.Body.String(), "secret") {
		t.Errorf("%s", w.Body)
	}
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"}, "text": "x"}, nil, 502, &a)
	if a.Code != "mail_auth_failed" {
		t.Errorf("send: %+v", a)
	}

	e = newEnv(t, func(_ *devserver.Options, c *Config) { c.IMAPAddr, c.SMTPAddr = "127.0.0.1:1", "127.0.0.1:1" })
	e.get("/api/mail/folders", 502, &a)
	if a.Code != "mail_unavailable" {
		t.Errorf("%+v", a)
	}
}

func TestFoldersAndList(t *testing.T) {
	e := newEnv(t, nil)
	for i := 1; i <= 7; i++ {
		var flags []imap.Flag
		if i <= 3 {
			flags = []imap.Flag{imap.FlagSeen}
		}
		e.add("INBOX", plain(fmt.Sprintf("Mail %d", i), "salam"), flags...)
	}
	var f struct {
		Address, FromName string
		Folders           []folderInfo
	}
	e.get("/api/mail/folders", 200, &f)
	if f.Address != testUser || f.FromName != "SİMART" || len(f.Folders) != 5 {
		t.Fatalf("%+v", f)
	}
	if f.Folders[0] != (folderInfo{"inbox", 7, 4}) || f.Folders[2] != (folderInfo{"drafts", 0, 0}) {
		t.Errorf("%+v", f.Folders)
	}

	// Pages, newest first.
	var got []string
	q := "?limit=3"
	for range 5 {
		l := e.list("inbox", q)
		if l.Total != 7 || l.UIDValidity == 0 {
			t.Fatalf("%+v", l)
		}
		for _, m := range l.Messages {
			got = append(got, m.Subject)
		}
		if l.NextBefore == nil {
			break
		}
		q = fmt.Sprintf("?limit=3&before=%d", *l.NextBefore)
	}
	if s := strings.Join(got, ","); s != "Mail 7,Mail 6,Mail 5,Mail 4,Mail 3,Mail 2,Mail 1" {
		t.Error(s)
	}
	m := e.list("inbox", "?limit=1").Messages[0]
	if m.From == nil || *m.From != (Address{"Ali", "ali@example.com"}) || m.Seen || m.HasAttachments ||
		!m.Date.Equal(time.Date(2026, 12, 22, 6, 0, 0, 0, time.UTC)) || len(m.To) != 1 {
		t.Errorf("%+v", m)
	}
	if l := e.list("inbox", "?unread=1"); l.Total != 4 || len(l.Messages) != 4 {
		t.Errorf("unread: %+v", l)
	}
	if l := e.list("drafts", ""); l.Total != 0 || l.Messages == nil || l.NextBefore != nil {
		t.Errorf("missing folder: %+v", l)
	}

	var a apiErr
	for path, want := range map[string]int{
		"/api/mail/folders/nope/messages":                                                                 404,
		"/api/mail/folders/inbox/messages?limit=0":                                                        400,
		"/api/mail/folders/inbox/messages?limit=51":                                                       400,
		"/api/mail/folders/inbox/messages?before=x":                                                       400,
		"/api/mail/folders/inbox/messages/1":                                                              400, // no uidValidity
		"/api/mail/folders/inbox/messages/999?uidValidity=" + fmt.Sprint(e.list("inbox", "").UIDValidity): 404,
		"/api/mail/folders/inbox/messages/1?uidValidity=99":                                               409,
	} {
		e.get(path, want, &a)
		if a.Code == "" || a.Error == "" {
			t.Errorf("%s: %+v", path, a)
		}
	}
}

func TestSearch(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", plain("Kitab", "adi mətn"))
	e.add("INBOX", plain("Other", "burada şəkərbura var"))
	e.add("INBOX", strings.Replace(plain("Third", "x"), "Ali <ali@", "Vali <vali@", 1))
	for q, want := range map[string]string{"kitab": "Kitab", "%C5%9F%C9%99k%C9%99rbura": "Other", "vali%40example": "Third"} {
		if l := e.list("inbox", "?q="+q); l.Total != 1 || l.Messages[0].Subject != want {
			t.Errorf("%s: %+v", q, l)
		}
	}
	if l := e.list("inbox", "?q=yoxdur"); l.Total != 0 || len(l.Messages) != 0 {
		t.Errorf("%+v", l)
	}
	// Protocol characters are data, not commands.
	if l := e.list("inbox", "?q=%22%29%0D%0AA1+DELETE+INBOX%0D%0A"); l.Total != 0 {
		t.Errorf("%+v", l)
	}
	if l := e.list("inbox", ""); l.Total != 3 {
		t.Errorf("%+v", l)
	}
}

const richMail = `From: =?utf-8?B?R8O8bmVsIMaPbGl5ZXZh?= <g@example.com>
To: info@simart.test, "Second, Person" <s@example.com>
Cc: c@example.com
Reply-To: r@example.com
Subject: =?utf-8?B?TcO8cWF2aWzJmQ==?=
Date: Tue, 22 Dec 2026 10:00:00 +0400
Message-ID: <rich@example.com>
In-Reply-To: <b@example.com>
References: <a@example.com>
 <b@example.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary=mix

--mix
Content-Type: multipart/alternative; boundary=alt

--alt
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

D=C3=BCz m=C9=99tn
--alt
Content-Type: multipart/related; boundary=rel

--rel
Content-Type: text/html; charset=utf-8

<body onload="x()"><script>evil()</script><p style="color:red;background:url(https://t.example/a)">Salam</p>
<img src="cid:logo@x"><img src="https://t.example/p.gif" onerror="evil()"><a href="javascript:evil()">bad</a>
--rel
Content-Type: image/png; name=logo.png
Content-ID: <logo@x>
Content-Transfer-Encoding: base64

` + png + `
--rel--
--alt--
--mix
Content-Type: text/html; name="../../evil\\name.html"
Content-Disposition: attachment; filename="../../evil.html"

<script>1</script>
--mix
Content-Type: application/pdf
Content-Disposition: attachment; filename*=utf-8''M%C3%BCqavil%C9%99.pdf
Content-Transfer-Encoding: base64

SGVsbG8gUERG
--mix--
`

func TestDetailAndAttachments(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", richMail)
	l := e.list("inbox", "")
	if m := l.Messages[0]; !m.HasAttachments || m.Subject != "Müqavilə" || m.From.Name != "Günel Əliyeva" || m.To[1].Name != "Second, Person" {
		t.Errorf("%+v", m)
	}
	d := e.open("inbox", l.Messages[0].UID, l.UIDValidity)
	if d.Text != "Düz mətn" || d.MessageID != "rich@example.com" || d.InReplyTo != "b@example.com" ||
		strings.Join(d.References, " ") != "a@example.com b@example.com" || d.Cc[0].Email != "c@example.com" || d.ReplyTo[0].Email != "r@example.com" {
		t.Errorf("%+v", d)
	}
	if d.HTML == nil || !d.HasRemoteImages {
		t.Fatalf("%+v", d)
	}
	for _, bad := range []string{"script", "onload", "onerror", "evil", "url(", ` src="http`, "cid:"} {
		if strings.Contains(*d.HTML, bad) {
			t.Errorf("html contains %q: %s", bad, *d.HTML)
		}
	}
	for _, want := range []string{"color: red", "data:image/png;base64," + png, `data-remote-src="https://t.example/p.gif"`} {
		if !strings.Contains(*d.HTML, want) {
			t.Errorf("html misses %q: %s", want, *d.HTML)
		}
	}
	// The inline logo (index 0) is shown, so it isn't listed.
	if len(d.Attachments) != 2 || d.Attachments[0].Index != 1 || d.Attachments[0].Filename != "evil.html" ||
		d.Attachments[1].Filename != "Müqavilə.pdf" || d.Attachments[1].Size != 9 {
		t.Fatalf("%+v", d.Attachments)
	}
	if e.list("inbox", "").Messages[0].Seen {
		t.Error("opening a mail marked it as read")
	}

	base := fmt.Sprintf("/api/mail/folders/inbox/messages/%d/attachments/", d.UID)
	v := fmt.Sprintf("?uidValidity=%d", d.UIDValidity)
	w := e.get(base+"2"+v, 200, nil)
	if w.Body.String() != "Hello PDF" || w.Header().Get("Content-Type") != "application/pdf" || w.Header().Get("X-Content-Type-Options") != "nosniff" ||
		w.Header().Get("Content-Length") != "9" {
		t.Errorf("%q %v", w.Body, w.Header())
	}
	if _, p, err := mime.ParseMediaType(strings.Replace(w.Header().Get("Content-Disposition"), `filename="M_qavil_.pdf"; `, "", 1)); err != nil || p["filename"] != "Müqavilə.pdf" {
		t.Errorf("%s: %v", w.Header().Get("Content-Disposition"), err)
	}
	w = e.get(base+"1"+v, 200, nil)
	if w.Header().Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment") {
		t.Errorf("an HTML attachment is served as %v", w.Header())
	}
	var a apiErr
	e.get(base+"9"+v, 404, &a)
	e.get(base+"x"+v, 404, &a)
	e.get(base+"1?uidValidity=77", 409, &a)
}

func TestBrokenMailsDontBreakTheList(t *testing.T) {
	e := newEnv(t, nil)
	broken := []string{
		"no headers at all",
		"\n",
		"Subject: =?utf-8?B?broken\nFrom: <<<>>>,,\nDate: tomorrow\nContent-Type: multipart/mixed\n\nbody",
		"Subject: cut\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain; charset=nope\nContent-Transfer-Encoding: base64\n\nU2Fs*YW0h",
		"From: \xfd\xfe\xff <x@example.com>\nSubject: \xdeah\n\n\xde\xfd",
		"Subject: weird type\nContent-Type: ;;;=\nContent-Transfer-Encoding: x-unknown\n\nstill text",
	}
	for _, raw := range broken {
		e.add("INBOX", raw)
	}
	e.add("INBOX", plain("Good", "fine"))
	l := e.list("inbox", "")
	if len(l.Messages) != len(broken)+1 {
		t.Fatalf("%d messages", len(l.Messages))
	}
	for _, m := range l.Messages {
		d := e.open("inbox", m.UID, l.UIDValidity)
		if d.Date.IsZero() || d.Attachments == nil || d.References == nil || d.Cc == nil {
			t.Errorf("%+v", d)
		}
	}
	if d := e.open("inbox", l.Messages[3].UID, l.UIDValidity); d.Text != "Salam!" {
		t.Errorf("cut mail: %q", d.Text)
	}
	if l.Messages[2].Subject != "Şah" {
		t.Errorf("windows-1254 subject: %q", l.Messages[2].Subject)
	}
}

func TestFlagsMoveDelete(t *testing.T) {
	for _, basic := range []bool{false, true} { // with and without MOVE/UIDPLUS
		e := newEnv(t, func(o *devserver.Options, _ *Config) { o.Basic = basic })
		for i := 1; i <= 3; i++ {
			e.add("INBOX", plain(fmt.Sprintf("M%d", i), "x"))
		}
		l := e.list("inbox", "")
		u, v := l.Messages[0].UID, l.UIDValidity
		sel := func(extra map[string]any) map[string]any {
			m := map[string]any{"uidValidity": v, "uids": []uint32{u}}
			for k, x := range extra {
				m[k] = x
			}
			return m
		}
		in := "/api/mail/folders/inbox/messages/"
		e.post(in+"flags", sel(map[string]any{"seen": true, "flagged": true}), 204, nil)
		if m := e.list("inbox", "").Messages[0]; !m.Seen || !m.Flagged {
			t.Errorf("%+v", m)
		}
		e.post(in+"flags", sel(map[string]any{"seen": false}), 204, nil)
		if m := e.list("inbox", "").Messages[0]; m.Seen || !m.Flagged {
			t.Errorf("%+v", m)
		}
		var a apiErr
		e.post(in+"flags", sel(nil), 400, &a)
		e.post(in+"flags", map[string]any{"uidValidity": v, "uids": []int{}, "seen": true}, 400, &a)
		e.post(in+"flags", map[string]any{"uidValidity": v, "uids": make([]int, 101), "seen": true}, 400, &a)
		e.post(in+"flags", map[string]any{"uidValidity": v + 5, "uids": []uint32{u}, "seen": true}, 409, &a)
		if a.Code != "stale" {
			t.Errorf("%+v", a)
		}
		e.post(in+"move", sel(map[string]any{"to": "inbox"}), 400, &a)
		e.post(in+"move", sel(map[string]any{"to": "nope"}), 400, &a)
		e.post(in+"delete", sel(nil), 400, &a)

		// The trash folder doesn't exist yet.
		e.post(in+"move", sel(map[string]any{"to": "trash"}), 204, nil)
		if l := e.list("inbox", ""); l.Total != 2 {
			t.Errorf("basic=%v: %+v", basic, l)
		}
		tr := e.list("trash", "")
		if tr.Total != 1 || tr.Messages[0].Subject != "M3" {
			t.Fatalf("basic=%v: %+v", basic, tr)
		}
		e.post("/api/mail/folders/trash/messages/delete", map[string]any{"uidValidity": tr.UIDValidity, "uids": []uint32{tr.Messages[0].UID}}, 204, nil)
		if l := e.list("trash", ""); l.Total != 0 {
			t.Errorf("%+v", l)
		}
	}
}

func TestSend(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", plain("Sual", "?"))
	in := e.list("inbox", "")
	orig := in.Messages[0]

	var draft map[string]uint32
	e.compose("/api/mail/drafts", map[string]any{"to": []string{"ali@example.com"}, "text": "yarımçıq"}, nil, 200, &draft)

	var res struct{ SavedToSent bool }
	e.compose("/api/mail/send", map[string]any{
		"to": []string{"Əli <ali@example.com>", testUser}, "cc": []string{"c@example.com"}, "bcc": []string{"gizli@example.com", "ALI@example.com"},
		"subject": "Cavab: şəkil\r\nBcc: evil@example.com", "text": "Salam <b>dünya</b>\n.\nson",
		"inReplyTo": "Sual@example.com", "references": []string{"<x@example.com>", "Sual@example.com\r\nX-Evil: 1"},
		"replyTo": map[string]any{"folder": "inbox", "uid": orig.UID, "uidValidity": in.UIDValidity},
		"draft":   draft,
	}, []upload{{"../Şəkil\r\nX-Evil: 2.png", "image/png", "PNGDATA"}, {"a.eml", "message/rfc822", "Subject: x\n\ny"}}, 200, &res)
	if !res.SavedToSent {
		t.Error("not saved to Sent")
	}
	sent := e.dev.Sent()
	if len(sent) != 1 || sent[0].From != testUser || strings.Join(sent[0].To, ",") != "ali@example.com,"+testUser+",c@example.com,gizli@example.com" {
		t.Fatalf("%+v", sent)
	}
	raw := string(sent[0].Raw)
	if strings.Contains(raw, "gizli") {
		t.Error("the Bcc address leaked into the mail")
	}
	msg, err := netmail.ReadMessage(strings.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"Bcc", "X-Evil"} {
		if msg.Header.Get(k) != "" || strings.Contains(raw, "\n"+k+":") {
			t.Errorf("a %s header got in", k)
		}
	}
	if msg.Header.Get("In-Reply-To") != "<Sual@example.com>" || !strings.HasSuffix(msg.Header.Get("Message-Id"), "@simart.test>") {
		t.Errorf("%v", msg.Header)
	}

	s := e.only("sent")
	if len(s.Bcc) != 2 || s.Bcc[0].Email != "gizli@example.com" || !s.Seen || s.From.Name != "SİMART" || s.To[0].Name != "Əli" ||
		s.Text != "Salam <b>dünya</b>\n.\nson" || s.HTML == nil || !strings.Contains(*s.HTML, "&lt;b&gt;") {
		t.Errorf("%+v", s)
	}
	if len(s.Attachments) != 2 || s.Attachments[0].Size != 7 || strings.ContainsAny(s.Attachments[0].Filename, "/\r\n:") || !strings.Contains(s.Attachments[0].Filename, "Şəkil") {
		t.Errorf("%+v", s.Attachments)
	}
	// It came back to our own inbox, the original is answered, the draft gone.
	in = e.list("inbox", "")
	if in.Total != 2 || !in.Messages[1].Answered || in.Messages[0].Answered {
		t.Errorf("%+v", in)
	}
	if d := e.open("inbox", in.Messages[0].UID, in.UIDValidity); len(d.Bcc) != 0 {
		t.Errorf("a recipient sees Bcc: %+v", d.Bcc)
	}
	if l := e.list("drafts", ""); l.Total != 0 {
		t.Errorf("the draft is still there: %+v", l)
	}
}

func TestSendRefusals(t *testing.T) {
	e := newEnv(t, nil)
	to := []string{"a@example.com"}
	many := make([]string, 51)
	for i := range many {
		many[i] = fmt.Sprintf("u%d@example.com", i)
	}
	for name, m := range map[string]map[string]any{
		"nobody":     {"text": "x"},
		"bad":        {"to": []string{"not an address"}},
		"no domain":  {"to": []string{"a@localhost"}},
		"51":         {"to": many},
		"subject":    {"to": to, "subject": strings.Repeat("ş", 501)},
		"text":       {"to": to, "text": strings.Repeat("a", maxText+1)},
		"wrong type": {"to": "a@example.com"},
	} {
		var a apiErr
		e.compose("/api/mail/send", m, nil, 400, &a)
		if a.Code != "invalid" || a.Error == "" {
			t.Errorf("%s: %+v", name, a)
		}
	}
	var a apiErr
	var refused struct {
		apiErr
		Recipients []string
	}
	e.compose("/api/mail/send", map[string]any{"to": []string{"reject@example.com", "ok@example.com"}, "bcc": []string{"reject2@example.com"}}, nil, 502, &refused)
	if refused.Code != "recipient_refused" || strings.Join(refused.Recipients, ",") != "reject@example.com,reject2@example.com" {
		t.Errorf("%+v", refused)
	}
	e.compose("/api/mail/send", map[string]any{"to": to}, []upload{{"a.bin", "", strings.Repeat("a", maxAttachments+1)}}, 413, &a)
	if a.Code != "too_large" {
		t.Errorf("%+v", a)
	}
	e.compose("/api/mail/send", map[string]any{"to": to}, []upload{{"a.bin", "", strings.Repeat("a", maxUpload+1)}}, 413, &a)
	if n := len(e.dev.Sent()); n != 0 {
		t.Errorf("%d mails were sent", n)
	}
	e.check(e.request("POST", "/api/mail/send", "application/json", e.admin, strings.NewReader("{}")), 400, &a)

	// Failures don't use up the limit.
	e.svc.sends = ratelimit.New(1, time.Hour)
	for range 3 {
		e.compose("/api/mail/send", map[string]any{"to": []string{"reject@example.com"}}, nil, 502, nil)
		e.compose("/api/mail/send", map[string]any{"to": to,
			"forwardAttachments": map[string]any{"folder": "inbox", "uid": 1, "uidValidity": 99, "indexes": []int{1}}}, nil, 409, nil)
	}
	e.compose("/api/mail/send", map[string]any{"to": to}, nil, 200, nil)
	e.compose("/api/mail/send", map[string]any{"to": to}, nil, 429, &a)
	if a.Code != "rate_limited" {
		t.Errorf("%+v", a)
	}
}

func TestForwardAttachments(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", richMail)
	l := e.list("inbox", "")
	fwd := func(idx ...int) map[string]any {
		return map[string]any{"to": []string{"z@example.com"}, "subject": "Fwd", "text": "bax",
			"forwardAttachments": map[string]any{"folder": "inbox", "uid": l.Messages[0].UID, "uidValidity": l.UIDValidity, "indexes": idx}}
	}
	e.compose("/api/mail/send", fwd(2), []upload{{"new.txt", "text/plain", "yeni"}}, 200, nil)
	s := e.only("sent")
	if len(s.Attachments) != 2 || s.Attachments[0].Filename != "Müqavilə.pdf" || s.Attachments[0].Size != 9 || s.Attachments[1].Filename != "new.txt" {
		t.Errorf("%+v", s.Attachments)
	}
	var a apiErr
	e.compose("/api/mail/send", fwd(2, 8), nil, 404, &a)
	e.compose("/api/mail/send", map[string]any{"to": []string{"z@example.com"},
		"forwardAttachments": map[string]any{"folder": "inbox", "uid": 1, "uidValidity": 99, "indexes": []int{1}}}, nil, 409, &a)
	if n := len(e.dev.Sent()); n != 1 {
		t.Errorf("%d mails were sent", n)
	}
}

func TestDrafts(t *testing.T) {
	for _, basic := range []bool{false, true} {
		e := newEnv(t, func(o *devserver.Options, _ *Config) { o.Basic = basic })
		var d1, d2 map[string]uint32
		e.compose("/api/mail/drafts", map[string]any{"to": []string{"ali@example.com", "yarım"}, "bcc": []string{"g@example.com"}, "subject": "Bir", "text": "1"}, nil, 200, &d1)
		if d1["uid"] == 0 || d1["uidValidity"] == 0 {
			t.Fatalf("basic=%v: %v", basic, d1)
		}
		d := e.open("drafts", d1["uid"], d1["uidValidity"])
		if len(d.To) != 2 || d.To[1].Email != "yarım" || d.Bcc[0].Email != "g@example.com" || !d.Seen || d.Text != "1" {
			t.Errorf("%+v", d)
		}
		e.compose("/api/mail/drafts", map[string]any{"subject": "İki", "text": "2", "draft": d1}, []upload{{"a.txt", "text/plain", "z"}}, 200, &d2)
		only := e.only("drafts")
		if only.UID != d2["uid"] || only.Subject != "İki" || len(only.Attachments) != 1 {
			t.Errorf("%+v, saved as %v", only, d2)
		}
		// Replacing with a wrong uidValidity must not delete anything.
		e.compose("/api/mail/drafts", map[string]any{"subject": "Üç", "draft": map[string]uint32{"uid": d2["uid"], "uidValidity": 99}}, nil, 200, nil)
		if l := e.list("drafts", ""); l.Total != 2 {
			t.Errorf("%+v", l)
		}
		// An empty draft can be saved as well.
		e.compose("/api/mail/drafts", map[string]any{}, nil, 200, nil)
	}
}

func TestReconnectAndReuse(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", plain("A", "x"))
	for range 5 {
		e.list("inbox", "")
	}
	if _, total := e.dev.Connections(); total != 1 {
		t.Errorf("5 lists used %d connections", total)
	}
	e.dev.DropConnections()
	if l := e.list("inbox", ""); l.Total != 1 {
		t.Errorf("%+v", l)
	}
	e.dev.DropConnections()
	l := e.list("inbox", "")
	e.dev.DropConnections()
	e.post("/api/mail/folders/inbox/messages/move", map[string]any{"uidValidity": l.UIDValidity, "uids": []uint32{l.Messages[0].UID}, "to": "spam"}, 204, nil)
	if e.list("spam", "").Total != 1 {
		t.Error("not moved")
	}
}

func TestParallelUse(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", richMail)
	e.add("Sent", plain("S", "x"))
	in, se := e.list("inbox", ""), e.list("sent", "")
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			folder, l, subject := "inbox", in, "Müqavilə"
			if i%2 == 0 {
				folder, l, subject = "sent", se, "S"
			}
			w := e.request("GET", fmt.Sprintf("/api/mail/folders/%s/messages/%d?uidValidity=%d", folder, l.Messages[0].UID, l.UIDValidity), "", e.admin, nil)
			if w.Code != 200 || !strings.Contains(w.Body.String(), `"subject":"`+subject+`"`) {
				t.Errorf("%s: %d %.200s", folder, w.Code, w.Body)
			}
		}()
	}
	wg.Wait()
	if _, total := e.dev.Connections(); total > maxIMAPConns {
		t.Errorf("%d connections", total)
	}
}

func TestSanitize(t *testing.T) {
	for _, in := range []string{
		`<script>evil()</script>`, `<img src=x onerror=evil()>`, `<a href="javascript:evil()">x</a>`, `<a href=" jAvAsCrIpT:evil()">x</a>`,
		`<a href="java&#10;script:evil()">x</a>`, `<a href="data:text/html,evil">x</a>`, `<div style="background:url(//evil)">x</div>`,
		`<div style="background:u\72l(//evil)">x</div>`, `<div style="background:&#117;rl(//evil)">x</div>`, `<div style="background-image:url(evil)">x</div>`,
		`<div style="width:expression(evil())">x</div>`, `<style>@import "evil"</style>`, `<svg><script>evil()</script></svg>`, `<svg onload=evil()>`,
		`<meta http-equiv=refresh content="0;url=evil">`, `<base href="//evil">`, `<form action="//evil"><input name=evil></form>`,
		`<iframe src="//evil"></iframe>`, `<object data=evil></object>`, `<embed src=evil>`, `<link rel=stylesheet href="//evil">`,
		`<math><mtext><style><img src=x onerror=evil()></style></mtext></math>`, `<noscript><p title="</noscript><img src=x onerror=evil()>">`,
		`<img src="//evil/a.png">`, `<table background="//evil">`, `<video src=evil poster=evil></video>`, `<p id=evil class=evil>x</p>`,
		`<img srcset="//evil 2x">`, `<textarea><img src=x onerror=evil()></textarea>`, `<!--[if mso]><evil><![endif]-->`, `<img src="cid:evil">`,
		`<a href="cid:evil">x</a>`, `<div style="position:fixed;top:0">evil-ok</div><evil>`,
	} {
		out, _, _ := rewriteHTML(sanitizeHTML(in), nil)
		if strings.Contains(strings.ReplaceAll(out, "evil-ok", ""), "evil") || strings.Contains(out, "position") {
			t.Errorf("%s\n -> %s", in, out)
		}
	}
	out, remote, _ := rewriteHTML(sanitizeHTML(`<img src="HTTPS://t.example/a?b=1&amp;c=2"><a href="https://ok.example/">k</a>`), nil)
	if !remote || strings.Contains(out, " src=") || !strings.Contains(out, "data-remote-src=") || !strings.Contains(out, `rel="noopener noreferrer nofollow"`) || !strings.Contains(out, `target="_blank"`) {
		t.Error(out)
	}
}

func TestMapFolders(t *testing.T) {
	m := mapFolders([]*imap.ListData{
		{Mailbox: "INBOX", Delim: '.'},
		{Mailbox: "INBOX.Sent", Delim: '.'},
		{Mailbox: "INBOX.Gesendet", Delim: '.', Attrs: []imap.MailboxAttr{imap.MailboxAttrSent}},
		{Mailbox: "INBOX.spambucket", Delim: '.'},
		{Mailbox: "INBOX.Drafts", Delim: '.'},
	})
	want := map[string]string{"inbox": "INBOX", "sent": "INBOX.Gesendet", "spam": "INBOX.spambucket", "drafts": "INBOX.Drafts", "trash": ""}
	for slug, name := range want {
		if m.names[slug] != name {
			t.Errorf("%s = %q, want %q", slug, m.names[slug], name)
		}
	}
}

func TestDecoders(t *testing.T) {
	for in, want := range map[string]string{
		"../../etc/passwd": "passwd", `C:\x\a.exe`: "a.exe", "": "fayl.pdf", "...": "fayl.pdf", "a\r\nb.txt": "a  b.txt", "x\u202Egpj.exe": "xgpj.exe",
		"=?utf-8?B?xZ/JmWtpbC5wbmc=?=": "şəkil.png",
	} {
		if got := safeFilename(in, "application/pdf"); got != want {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
	for enc, in := range map[string]string{"base64": "U2Fs\r\nYW0h IQ==", "quoted-printable": "Sal=\r\nam=21!", "8bit": "Salam!!"} {
		b, err := io.ReadAll(decodeTransfer(enc, strings.NewReader(in)))
		if err != nil || string(b) != "Salam!!" {
			t.Errorf("%s: %q %v", enc, b, err)
		}
	}
	big := bytes.Repeat([]byte{0, 1, 2, 250}, 50_001)
	b, _ := io.ReadAll(decodeTransfer("base64", strings.NewReader(base64.StdEncoding.EncodeToString(big))))
	if !bytes.Equal(b, big) {
		t.Error("base64 round trip")
	}
}

func TestSeededMailbox(t *testing.T) {
	e := newEnv(t, func(o *devserver.Options, _ *Config) { o.Folders = []string{"Sent", "spambucket"} })
	if err := e.dev.Seed(); err != nil {
		t.Fatal(err)
	}
	l := e.list("inbox", "?limit=50")
	for _, m := range l.Messages {
		e.open("inbox", m.UID, l.UIDValidity)
	}
	if l.Total < 45 || e.list("spam", "").Total != 1 {
		t.Errorf("%d", l.Total)
	}
}

func TestTLS(t *testing.T) {
	ts := httptest.NewTLSServer(http.NotFoundHandler()) // only for its certificate
	defer ts.Close()
	roots := ts.Client().Transport.(*http.Transport).TLSClientConfig
	server := func(o *devserver.Options, c *Config) {
		o.TLS = &tls.Config{Certificates: ts.TLS.Certificates}
		c.InsecureLocal = false
	}
	e := newEnv(t, func(o *devserver.Options, c *Config) { server(o, c); c.TLS = roots })
	e.add("INBOX", plain("A", "x"))
	if e.list("inbox", "").Total != 1 {
		t.Error("list over TLS")
	}
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"}}, nil, 200, nil)

	// A certificate nobody vouches for is refused, before any password is sent.
	e = newEnv(t, server)
	var a apiErr
	e.get("/api/mail/folders", 502, &a)
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"}}, nil, 502, &a)
	if a.Code != "mail_unavailable" || len(e.dev.Sent()) != 0 {
		t.Errorf("%+v", a)
	}

	// A server that offers no TLS gets no password either.
	e = newEnv(t, func(_ *devserver.Options, c *Config) { c.InsecureLocal = false })
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"}}, nil, 502, &a)
	if len(e.dev.Sent()) != 0 {
		t.Error("sent without TLS")
	}
}

func TestInterruptedRequests(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", "Subject: big\nContent-Type: multipart/mixed; boundary=b\n\n--b\n\nhi\n--b\nContent-Type: application/zip\nContent-Disposition: attachment; filename=a.zip\n\n"+
		strings.Repeat(strings.Repeat("x", 99)+"\n", 60_000)+"\n--b--\n")
	l := e.list("inbox", "")
	path := fmt.Sprintf("/api/mail/folders/inbox/messages/%d?uidValidity=%d", l.Messages[0].UID, l.UIDValidity)
	for i := range 15 { // give up at different moments
		ctx, cancel := context.WithTimeout(context.Background(), time.Duration(i*i)*200*time.Microsecond)
		r := httptest.NewRequest("GET", path, nil).WithContext(ctx)
		r.Header.Set("Authorization", "Bearer "+e.admin)
		e.h.ServeHTTP(httptest.NewRecorder(), r)
		cancel()
		if l := e.list("inbox", ""); l.Total != 1 || l.Messages[0].Subject != "big" {
			t.Fatalf("after an interrupted request: %+v", l)
		}
	}

	// A forward that stops in the middle of the file.
	var a apiErr
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"},
		"forwardAttachments": map[string]any{"folder": "inbox", "uid": l.Messages[0].UID, "uidValidity": l.UIDValidity, "indexes": []int{0}}},
		[]upload{{"b.bin", "", strings.Repeat("b", maxAttachments-1<<20)}}, 413, &a)
	if e.list("inbox", "").Total != 1 || len(e.dev.Sent()) != 0 {
		t.Error("the mailbox is unusable after an interrupted forward")
	}
}

// The in-memory server hides mails with invalid header lines, so this one is
// checked without it.
func TestParseDamagedMail(t *testing.T) {
	m := parseMail(strings.NewReader("Subject: Xarab məktub\r\nthis line is not a header\r\nDate: yesterday\r\n" +
		"Content-Type: multipart/mixed; boundary=\"oops\"\r\n\r\n--oops\r\nContent-Type: text/plain; charset=no-such-charset\r\n" +
		"Content-Transfer-Encoding: base64\r\n\r\nU2FsYW0hIEJ1IG3JmWt0dWIga8mZc2lsaWI="))
	if decodeText(m.header.Get("Subject")) != "Xarab məktub" || m.text != "Salam! Bu məktub kəsilib" {
		t.Errorf("%q %q", m.header.Get("Subject"), m.text)
	}
}

func TestMaybeSent(t *testing.T) {
	e := newEnv(t, nil)
	e.svc.sends = ratelimit.New(1, time.Hour)
	var a apiErr
	e.compose("/api/mail/send", map[string]any{"to": []string{"vanish@example.com"}}, nil, 502, &a)
	if a.Code != "maybe_sent" || len(e.dev.Sent()) != 1 {
		t.Errorf("%+v", a)
	}
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"}}, nil, 429, &a) // it counts
}

func TestMoveNeverLosesMail(t *testing.T) {
	e := newEnv(t, func(o *devserver.Options, _ *Config) { o.Basic = true; o.Folders = []string{"Trash"} })
	e.add("INBOX", plain("Qiymətli", "x"))
	l := e.list("inbox", "")
	err := e.svc.pool.do(context.Background(), false, func(c *imapclient.Client) error {
		if _, err := e.svc.open(c, folderInbox, false, l.UIDValidity); err != nil {
			return err
		}
		return move(c, imap.UIDSetNum(imap.UID(l.Messages[0].UID)), "Missing")
	})
	if err == nil {
		t.Error("moving to a missing folder succeeded")
	}
	if l := e.list("inbox", ""); l.Total != 1 {
		t.Fatal("a failed copy lost the mail")
	}
	err = e.svc.pool.do(context.Background(), true, func(c *imapclient.Client) error {
		if _, err := e.svc.open(c, folderInbox, true, 0); err != nil {
			return err
		}
		found, err := c.UIDSearch(&imap.SearchCriteria{Flag: []imap.Flag{imap.FlagDeleted}}, nil).Wait()
		if err == nil && len(found.AllUIDs()) != 0 {
			t.Error("a failed copy left the mail marked as deleted")
		}
		return err
	})
	if err != nil {
		t.Error(err)
	}

	// The target was deleted elsewhere while the service still remembers it.
	e.get("/api/mail/folders", 200, nil)
	if err := e.dev.User().Delete("Trash"); err != nil {
		t.Fatal(err)
	}
	e.post("/api/mail/folders/inbox/messages/move", map[string]any{"uidValidity": l.UIDValidity, "uids": []uint32{l.Messages[0].UID}, "to": "trash"}, 204, nil)
	if e.list("trash", "").Total != 1 || e.list("inbox", "").Total != 0 {
		t.Error("not moved to the new folder")
	}
}

func TestDraftReplyTarget(t *testing.T) {
	e := newEnv(t, nil)
	e.add("INBOX", "X-Simart-Reply: inbox;1;1\n"+plain("Sual", "?"))
	in := e.list("inbox", "")
	target := messageRef{Folder: "inbox", UID: in.Messages[0].UID, UIDValidity: in.UIDValidity}
	if d := e.only("inbox"); d.ReplyTarget != nil {
		t.Error("a received mail has a reply target")
	}
	var saved map[string]uint32
	e.compose("/api/mail/drafts", map[string]any{"to": []string{"a@example.com"}, "replyTo": target}, nil, 200, &saved)
	d := e.only("drafts")
	if d.ReplyTarget == nil || *d.ReplyTarget != target {
		t.Fatalf("%+v", d.ReplyTarget)
	}
	e.compose("/api/mail/send", map[string]any{"to": []string{"a@example.com"}, "replyTo": d.ReplyTarget, "draft": saved}, nil, 200, nil)
	if strings.Contains(strings.ToLower(string(e.dev.Sent()[0].Raw)), "x-simart") {
		t.Error("the reply header was sent out")
	}
	if !e.list("inbox", "").Messages[0].Answered || e.list("drafts", "").Total != 0 {
		t.Error("not marked as answered, or the draft is left")
	}
	for _, bad := range []string{"", "inbox", "inbox;1", "inbox;1;2;3", "nope;1;2", "inbox;0;2", "inbox;1;0", "inbox;1;-2", "inbox;1;99999999999", "INBOX;1;2", "inbox; 1;2", "inbox;1;2\r\nX: y"} {
		if ref := parseReplyHeader(bad); ref != nil {
			t.Errorf("%q -> %+v", bad, ref)
		}
	}
	// A broken target is dropped, not written.
	if draftHeader(&messageRef{Folder: "inbox\r\nX: y", UID: 1, UIDValidity: 1}) != "" {
		t.Error("an invalid folder was written")
	}
}

func TestNamesAndFolding(t *testing.T) {
	e := newEnv(t, nil)
	names := []Address{
		{"Əli Şükürov", "ali@example.com"}, {"Məmmədov, Çingiz", "c@example.com"}, {"Kitab Evi (Bakı)", "k@example.com"},
		{"d@example.com", "d@example.com"}, {`A "B" C`, "q@example.com"}, {strings.Repeat("Uzun ad ığöü ", 12) + "son", "u@example.com"}, {"", "x@example.com"},
	}
	in := []string{"Əli Şükürov <ali@example.com>", `"Məmmədov, Çingiz" <c@example.com>`, "Kitab Evi (Bakı) <k@example.com>",
		"d@example.com <d@example.com>", `"A \"B\" C" <q@example.com>`, names[5].Name + " <u@example.com>", "x@example.com"}
	subjects := []string{strings.Repeat("Çox uzun mövzu ", 30) + "son", strings.Repeat("plain words ", 20) + "end", strings.Repeat("ş", 300),
		strings.Repeat("a", 200), "=?utf-8?Q?raw?=", "iki  boşluq", "two  spaces", "", "qısa 😀"}
	for i, subject := range subjects {
		msg := map[string]any{"to": in, "cc": in, "bcc": in, "subject": subject, "text": "x"}
		var saved map[string]uint32
		e.compose("/api/mail/drafts", msg, nil, 200, &saved)
		msg["draft"] = saved
		draft := e.only("drafts")
		e.compose("/api/mail/send", msg, nil, 200, nil)
		l := e.list("sent", "?limit=1")
		for _, d := range []messageDetail{draft, e.open("sent", l.Messages[0].UID, l.UIDValidity)} {
			if d.Subject != subject {
				t.Errorf("subject %q came back as %q", subject, d.Subject)
			}
			for _, got := range [][]Address{d.To, d.Cc, d.Bcc} {
				if fmt.Sprint(got) != fmt.Sprint(names) {
					t.Errorf("names came back as %q", got)
				}
			}
		}
		head, _, _ := strings.Cut(string(e.dev.Sent()[i].Raw), "\r\n\r\n")
		for _, line := range strings.Split(head, "\r\n") {
			if !strings.HasPrefix(line, "Content-Type") && !strings.HasPrefix(line, "Message-Id") && (len(line) > 76 || strings.TrimSpace(line) == "") {
				t.Errorf("%d characters: %q", len(line), line)
			}
			if regexp.MustCompile(`[^ -~]`).MatchString(strings.TrimLeft(line, "\t")) {
				t.Errorf("not ASCII: %q", line)
			}
		}
	}
}

func TestCleanTempFiles(t *testing.T) {
	dir := t.TempDir()
	for name, age := range map[string]time.Duration{"simart-mail-old": 3 * time.Hour, "simart-mail-new": time.Minute, "other-old": 3 * time.Hour} {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, time.Now().Add(-age), time.Now().Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "simart-mail-dir"), 0o700); err != nil {
		t.Fatal(err)
	}
	cleanTempFiles(dir, time.Now().Add(time.Minute))
	left, _ := filepath.Glob(filepath.Join(dir, "*"))
	if len(left) != 3 {
		t.Errorf("%v", left)
	}
	if _, err := os.Stat(filepath.Join(dir, "simart-mail-old")); err == nil {
		t.Error("the old file is still there")
	}
}
