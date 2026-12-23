package mail

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	netmail "net/mail"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-message"
	gomail "github.com/emersion/go-message/mail"
	"golang.org/x/net/idna"
)

// Limits for one outgoing mail.
const (
	maxRecipients  = 50
	maxSubject     = 500
	maxText        = 200_000
	maxAttachments = 20 << 20 // bytes, all together
	maxFiles       = 100
)

// messageRef points at a mail in a folder.
type messageRef struct {
	Folder      string `json:"folder"`
	UID         uint32 `json:"uid"`
	UIDValidity uint32 `json:"uidValidity"`
}

func (m *messageRef) valid() bool {
	return m != nil && validSlug(m.Folder) && m.UID != 0 && m.UIDValidity != 0
}

// replyHeader is where a draft remembers which mail it answers. It is only
// ever written to the mailbox's own drafts, never to a mail that is sent.
const replyHeader = "X-Simart-Reply"

func draftHeader(ref *messageRef) string {
	if !ref.valid() {
		return ""
	}
	return fmt.Sprintf("%s: %s;%d;%d\r\n", replyHeader, ref.Folder, ref.UIDValidity, ref.UID)
}

// parseReplyHeader reads draftHeader's value; anything else gives nil.
func parseReplyHeader(v string) *messageRef {
	parts := strings.Split(strings.TrimSpace(v), ";")
	if len(parts) != 3 {
		return nil
	}
	validity, err1 := parseUint32(parts[1])
	uid, err2 := parseUint32(parts[2])
	ref := &messageRef{Folder: parts[0], UID: uid, UIDValidity: validity}
	if err1 != nil || err2 != nil || !ref.valid() {
		return nil
	}
	return ref
}

// outgoing is the `message` field of a send or draft request.
type outgoing struct {
	To         []string    `json:"to"`
	Cc         []string    `json:"cc"`
	Bcc        []string    `json:"bcc"`
	Subject    string      `json:"subject"`
	Text       string      `json:"text"`
	InReplyTo  string      `json:"inReplyTo"`
	References []string    `json:"references"`
	ReplyTo    *messageRef `json:"replyTo"`
	Draft      *messageRef `json:"draft"`

	ForwardAttachments *struct {
		messageRef
		Indexes []int `json:"indexes"`
	} `json:"forwardAttachments"`
}

// envelope is a validated outgoing mail without its files.
type envelope struct {
	from            *netmail.Address
	to, cc, bcc     []*netmail.Address
	halfTo          []string // draft only: entries that are no address yet
	halfCc, halfBcc []string
	subject, text   string
	inReplyTo       string
	references      []string
	messageID       string
	date            time.Time
}

// newEnvelope validates m. Every value that ends up in a header is reduced
// to one line here, and encoded again when it is written, so nothing the
// caller sends can add a header. A draft may have unfinished addresses.
func newEnvelope(m outgoing, from *netmail.Address, draft bool) (*envelope, error) {
	e := &envelope{from: from, subject: oneLine(m.Subject), text: strings.ToValidUTF8(m.Text, "\uFFFD"), date: time.Now().UTC()}
	if utf8.RuneCountInString(e.subject) > maxSubject {
		return nil, invalid(fmt.Sprintf("Mövzu ən çoxu %d simvol ola bilər.", maxSubject))
	}
	if utf8.RuneCountInString(e.text) > maxText {
		return nil, invalid("Məktubun mətni çox uzundur.")
	}
	e.text = strings.ReplaceAll(e.text, "\x00", "")

	total := 0
	for _, f := range []struct {
		in   []string
		out  *[]*netmail.Address
		half *[]string
	}{{m.To, &e.to, &e.halfTo}, {m.Cc, &e.cc, &e.halfCc}, {m.Bcc, &e.bcc, &e.halfBcc}} {
		if len(f.in) > maxRecipients {
			return nil, invalid(fmt.Sprintf("Ən çoxu %d alıcı ola bilər.", maxRecipients))
		}
		for _, entry := range f.in {
			for _, item := range splitAddresses(oneLine(entry)) {
				if total++; total > maxRecipients {
					return nil, invalid(fmt.Sprintf("Ən çoxu %d alıcı ola bilər.", maxRecipients))
				}
				if a, ok := parseRecipient(item); ok {
					*f.out = append(*f.out, a)
				} else if draft {
					if r := []rune(item); len(r) > 200 {
						item = string(r[:200])
					}
					*f.half = append(*f.half, item)
				} else {
					return nil, invalid("E-poçt ünvanı yanlışdır: " + item)
				}
			}
		}
	}
	if total == 0 && !draft {
		return nil, invalid("Ən azı bir alıcı yazın.")
	}

	if ids := messageIDs("<" + strings.Trim(oneLine(m.InReplyTo), "<> ") + ">"); len(ids) > 0 {
		e.inReplyTo = ids[0]
	}
	for _, ref := range m.References {
		e.references = append(e.references, messageIDs("<"+strings.Trim(oneLine(ref), "<> ")+">")...)
	}
	if n := len(e.references); n > 50 {
		e.references = e.references[n-50:]
	}

	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	_, domain, _ := strings.Cut(from.Address, "@")
	e.messageID = hex.EncodeToString(b) + "@" + domain
	return e, nil
}

// parseRecipient accepts "a@b.az" or "Name <a@b.az>". International domains
// are converted to their ASCII form; the part before @ must be ASCII, which
// is all that servers without SMTPUTF8 can deliver to.
func parseRecipient(s string) (*netmail.Address, bool) {
	a, err := netmail.ParseAddress(s)
	if i := strings.LastIndex(s, "<"); i > 0 && strings.HasSuffix(s, ">") && (err != nil || s[0] != '"') {
		// Names people type don't follow the grammar: "Əli (Bakı) <a@b.az>",
		// "a@b.az <a@b.az>". Take everything before the address as it is.
		name := strings.Trim(decodeText(s[:i]), `" `)
		if a, err = netmail.ParseAddress(s[i:]); err == nil {
			a.Name = name
		}
	}
	if err != nil {
		return nil, false
	}
	if r := []rune(a.Name); len(r) > 200 {
		a.Name = string(r[:200])
	}
	at := strings.LastIndex(a.Address, "@")
	local, domain := a.Address[:at], a.Address[at+1:]
	domain, err = idna.Lookup.ToASCII(domain)
	if err != nil || !strings.Contains(domain, ".") || !isASCII(local) ||
		strings.ContainsAny(local, " \t<>\"\\(),:;") || len(local) > 64 || len(domain) > 253 {
		return nil, false
	}
	return &netmail.Address{Name: oneLine(a.Name), Address: local + "@" + domain}, true
}

// recipients are the addresses the mail is delivered to, each once.
func (e *envelope) recipients() []string {
	var out []string
	seen := map[string]bool{}
	for _, list := range [][]*netmail.Address{e.to, e.cc, e.bcc} {
		for _, a := range list {
			if k := strings.ToLower(a.Address); !seen[k] {
				seen[k] = true
				out = append(out, a.Address)
			}
		}
	}
	return out
}

// encodeText encodes a header text as RFC 2047 words when it needs it. The
// words are short enough to follow "Subject: " on a line of 76 characters.
func encodeText(s string) string {
	plain := !strings.Contains(s, "=?") && !strings.Contains(s, "  ")
	word := 0
	for _, r := range s {
		if word++; r == ' ' {
			word = 0
		}
		if r < ' ' || r > '~' || word > 60 {
			plain = false
		}
	}
	if plain {
		return s
	}
	var out []string
	chunk := ""
	add := func() {
		out = append(out, "=?utf-8?B?"+base64.StdEncoding.EncodeToString([]byte(chunk))+"?=")
		chunk = ""
	}
	for _, r := range s { // whole characters only
		if len(chunk)+utf8.RuneLen(r) > 39 {
			add()
		}
		chunk += string(r)
	}
	if chunk != "" {
		add()
	}
	return strings.Join(out, " ")
}

func formatAddress(a *netmail.Address) string {
	if enc := encodeText(a.Name); enc != a.Name {
		return enc + " <" + a.Address + ">"
	}
	return a.String()
}

// headerLine is a whole header field, folded at spaces to at most 76
// characters a line where the text allows it.
func headerLine(key, value string) string {
	var b strings.Builder
	b.WriteString(key + ":")
	n := len(key) + 1
	for i, word := range strings.Split(value, " ") {
		if i > 0 && n+1+len(word) > 76 {
			b.WriteString("\r\n")
			n = 0
		}
		b.WriteString(" " + word)
		n += 1 + len(word)
	}
	b.WriteString("\r\n")
	return b.String()
}

func addressHeader(list []*netmail.Address, half []string) string {
	parts := make([]string, 0, len(list)+len(half))
	for _, a := range list {
		parts = append(parts, formatAddress(a))
	}
	for _, h := range half {
		parts = append(parts, encodeText(h))
	}
	return strings.Join(parts, ", ")
}

// bccHeader is the Bcc line for the mailbox's own copies (Sent, Drafts). It
// is never part of what is sent out.
func (e *envelope) bccHeader() string {
	if len(e.bcc)+len(e.halfBcc) == 0 {
		return ""
	}
	return headerLine("Bcc", addressHeader(e.bcc, e.halfBcc))
}

// attach adds one file to the mail being written.
type attach func(filename, contentType string, r io.Reader) error

// write writes the mail, without any Bcc header. files adds the attachments;
// nil means none.
func (e *envelope) write(w io.Writer, files func(attach) error) error {
	var h gomail.Header
	h.SetDate(e.date)
	// Raw: the library doesn't fold long encoded words. Every value is one line
	// (see newEnvelope).
	h.AddRaw([]byte(headerLine("From", formatAddress(e.from))))
	if v := addressHeader(e.to, e.halfTo); v != "" {
		h.AddRaw([]byte(headerLine("To", v)))
	}
	if v := addressHeader(e.cc, e.halfCc); v != "" {
		h.AddRaw([]byte(headerLine("Cc", v)))
	}
	h.AddRaw([]byte(headerLine("Subject", encodeText(e.subject))))
	h.SetMessageID(e.messageID)
	if e.inReplyTo != "" {
		h.SetMsgIDList("In-Reply-To", []string{e.inReplyTo})
	}
	h.SetMsgIDList("References", e.references)
	h.Set("MIME-Version", "1.0")

	if files == nil {
		alt, err := gomail.CreateInlineWriter(w, h)
		if err != nil {
			return err
		}
		return e.writeBody(alt)
	}
	mw, err := gomail.CreateWriter(w, h)
	if err != nil {
		return err
	}
	alt, err := mw.CreateInline()
	if err != nil {
		return err
	}
	if err := e.writeBody(alt); err != nil {
		return err
	}
	err = files(func(filename, contentType string, r io.Reader) error {
		var ah gomail.AttachmentHeader
		filename = safeFilename(filename, contentType)
		ah.Set("Content-Type", mime.FormatMediaType(attachmentType(contentType), map[string]string{"name": mime.QEncoding.Encode("utf-8", filename)}))
		ah.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
		pw, err := mw.CreateAttachment(ah)
		if err != nil {
			return err
		}
		if _, err := io.Copy(pw, r); err != nil {
			return err
		}
		return pw.Close()
	})
	if err != nil {
		return err
	}
	return mw.Close()
}

func (e *envelope) writeBody(alt *gomail.InlineWriter) error {
	for _, p := range []struct{ t, body string }{{"text/plain", e.text}, {"text/html", textToHTML(e.text)}} {
		h := gomail.InlineHeader{Header: message.Header{}}
		h.SetContentType(p.t, map[string]string{"charset": "utf-8"})
		pw, err := alt.CreatePart(h)
		if err != nil {
			return err
		}
		if _, err := io.WriteString(pw, p.body); err != nil {
			return err
		}
		if err := pw.Close(); err != nil {
			return err
		}
	}
	return alt.Close()
}

// attachmentType is a declared type if it is well-formed and may be sent
// base64-encoded; anything else is plain bytes.
func attachmentType(declared string) string {
	t, _, err := mime.ParseMediaType(declared)
	if err != nil || !strings.Contains(t, "/") || strings.HasPrefix(t, "multipart/") || strings.HasPrefix(t, "message/") {
		return "application/octet-stream"
	}
	return t
}

// tempFile is a scratch file, so big mails and attachments don't sit in
// memory. Close removes it.
type tempFile struct{ *os.File }

const (
	tempPrefix = "simart-mail-"
	// No request lives nearly this long, so an older file is a crash's leftover,
	// not another running process's.
	tempMaxAge = 2 * time.Hour
)

// cleanTempFiles removes files a killed process left behind.
func cleanTempFiles(dir string, now time.Time) {
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), tempPrefix) || !entry.Type().IsRegular() {
			continue
		}
		if info, err := entry.Info(); err == nil && now.Sub(info.ModTime()) > tempMaxAge {
			_ = os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}

func newTempFile() (*tempFile, error) {
	f, err := os.CreateTemp("", tempPrefix+"*")
	if err != nil {
		return nil, err
	}
	return &tempFile{f}, nil
}

func (t *tempFile) Close() error {
	err := t.File.Close()
	_ = os.Remove(t.Name())
	return err
}

func (t *tempFile) size() (int64, error) {
	st, err := t.Stat()
	if err != nil {
		return 0, err
	}
	return st.Size(), nil
}

// reader reads the file from its start, independently of other readers.
func (t *tempFile) reader(size int64) io.Reader { return io.NewSectionReader(t.File, 0, size) }
