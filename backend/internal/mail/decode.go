package mail

import (
	"bufio"
	"bytes"
	"io"
	"mime"
	netmail "net/mail"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/emersion/go-message/charset"
	"github.com/emersion/go-message/textproto"
	"golang.org/x/text/encoding/charmap"
)

// Address is one mail address as the page sees it.
type Address struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

var words = &mime.WordDecoder{CharsetReader: charset.Reader}

// decodeText decodes RFC 2047 words and makes the result safe one-line UTF-8.
func decodeText(s string) string {
	s = toUTF8([]byte(s), "")
	if dec, err := words.DecodeHeader(s); err == nil {
		s = dec
	}
	return oneLine(s)
}

// oneLine replaces control characters (line breaks included) by spaces and
// drops invisible direction overrides, which can disguise names.
func oneLine(s string) string {
	s = strings.ToValidUTF8(s, "\uFFFD")
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\u2028' || r == '\u2029' || unicode.IsControl(r):
			return ' '
		case r >= '\u202a' && r <= '\u202e', r >= '\u2066' && r <= '\u2069':
			return -1
		}
		return r
	}, s)
	return strings.TrimSpace(s)
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

// toUTF8 converts text in the given charset. Mails lie about charsets, so a
// missing, unknown or wrong one falls back to UTF-8, then to Windows-1254
// (Turkish/Azerbaijani Latin, a superset of Latin-1 for most purposes).
func toUTF8(b []byte, cs string) string {
	cs = strings.ToLower(strings.Trim(strings.TrimSpace(cs), `"'`))
	switch cs {
	case "", "utf-8", "utf8", "us-ascii", "ascii":
	default:
		if r, err := charset.Reader(cs, bytes.NewReader(b)); err == nil {
			if out, err := io.ReadAll(r); err == nil {
				return strings.ToValidUTF8(string(out), "\uFFFD")
			}
		}
	}
	if utf8.Valid(b) {
		return string(b)
	}
	// Text cut at the size limit may end inside a character.
	for i := 1; i < utf8.UTFMax && i < len(b); i++ {
		if utf8.Valid(b[:len(b)-i]) {
			return string(b[:len(b)-i])
		}
	}
	out, err := charmap.Windows1254.NewDecoder().Bytes(b)
	if err != nil {
		return strings.ToValidUTF8(string(b), "\uFFFD")
	}
	return string(out)
}

// maxHeader is how much of one header block is looked at.
const maxHeader = 256 << 10

// readHeader reads a header block, skipping lines that aren't valid fields
// instead of giving up on the mail.
func readHeader(br *bufio.Reader) textproto.Header {
	var clean bytes.Buffer
	keep := false // the last field was kept, so its continuation lines are too
	for {
		line, more, err := br.ReadLine() // more: the rest of a very long line
		first := line
		if more {
			first = bytes.Clone(line)
		}
		for more && err == nil {
			_, more, err = br.ReadLine()
		}
		if len(first) == 0 && err == nil {
			break // end of the header
		}
		if len(first) > 0 && clean.Len()+len(first) < maxHeader {
			switch {
			case first[0] == ' ' || first[0] == '\t':
				if keep && len(bytes.TrimSpace(first)) > 0 {
					clean.Write(first)
					clean.WriteString("\r\n")
				}
			default:
				key, value, ok := bytes.Cut(first, []byte(":"))
				key = bytes.TrimRight(key, " \t")
				keep = ok && validKey(key)
				if keep {
					clean.Write(key)
					clean.WriteByte(':')
					clean.Write(value)
					clean.WriteString("\r\n")
				}
			}
		} else {
			keep = false
		}
		if err != nil {
			break
		}
	}
	clean.WriteString("\r\n")
	h, err := textproto.ReadHeader(bufio.NewReader(&clean))
	if err != nil {
		return textproto.Header{}
	}
	return h
}

func validKey(k []byte) bool {
	if len(k) == 0 {
		return false
	}
	for _, c := range k {
		if c <= ' ' || c >= 127 {
			return false
		}
	}
	return true
}

// mediaType parses a Content-Type or Content-Disposition value, accepting the
// malformed ones the standard parser refuses.
func mediaType(v string) (string, map[string]string) {
	v = toUTF8([]byte(v), "")
	t, params, err := mime.ParseMediaType(v)
	if err != nil {
		parts := strings.Split(v, ";")
		t, params = strings.ToLower(strings.TrimSpace(parts[0])), map[string]string{}
		for _, p := range parts[1:] {
			if k, val, ok := strings.Cut(p, "="); ok {
				params[strings.ToLower(strings.TrimSpace(k))] = strings.Trim(strings.TrimSpace(val), `"`)
			}
		}
	}
	return t, params
}

var fileExtensions = map[string]string{
	"message/rfc822": ".eml", "text/calendar": ".ics", "text/plain": ".txt", "text/html": ".html", "text/csv": ".csv",
	"image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp", "application/pdf": ".pdf",
}

// safeFilename makes a name from a mail (or upload) harmless: no path, no
// control characters, a sensible length.
func safeFilename(name, contentType string) string {
	name = decodeText(name)
	name = path.Base(strings.ReplaceAll(name, `\`, "/"))
	name = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`<>:"|?*`, r) {
			return '_'
		}
		return r
	}, name)
	name = strings.Trim(name, " .")
	if name == "" || name == "/" {
		return "fayl" + fileExtensions[contentType]
	}
	if r := []rune(name); len(r) > 120 {
		ext := []rune(path.Ext(name))
		if len(ext) > 12 {
			ext = nil
		}
		name = string(r[:120-len(ext)]) + string(ext)
	}
	return name
}

var messageID = regexp.MustCompile(`<([^<>\s]+)>`)

// messageIDs lists the ids in a Message-ID, In-Reply-To or References value,
// without their angle brackets.
func messageIDs(v string) []string {
	ids := []string{}
	for _, m := range messageID.FindAllStringSubmatch(v, -1) {
		if id := oneLine(m[1]); isASCII(id) && len(id) <= 500 {
			ids = append(ids, id)
		}
	}
	if len(ids) > 100 {
		ids = ids[len(ids)-100:]
	}
	return ids
}

// parseDate returns the Date header, or fallback when it is missing or broken.
func parseDate(v string, fallback time.Time) time.Time {
	t, err := netmail.ParseDate(v)
	if err != nil || t.Year() < 1970 || t.Year() > 9999 {
		t = fallback
	}
	return t.UTC().Truncate(time.Second)
}

const maxAddresses = 500

// parseAddresses reads an address header. When it isn't valid as a whole,
// each entry is read as well as possible; an entry that is no address at all
// (a half-typed one in a draft) is kept as the email.
func parseAddresses(v string) []Address {
	out := []Address{}
	v = toUTF8([]byte(v), "")
	if strings.TrimSpace(v) == "" {
		return out
	}
	parser := netmail.AddressParser{WordDecoder: words}
	if list, err := parser.ParseList(v); err == nil {
		for _, a := range list[:min(len(list), maxAddresses)] {
			out = append(out, Address{oneLine(a.Name), oneLine(a.Address)})
		}
		return out
	}
	for _, item := range splitAddresses(v) {
		if len(out) == maxAddresses {
			break
		}
		if a, err := parser.Parse(item); err == nil {
			out = append(out, Address{oneLine(a.Name), oneLine(a.Address)})
			continue
		}
		name, email := "", decodeText(item)
		if i, j := strings.LastIndex(item, "<"), strings.LastIndex(item, ">"); i >= 0 && j > i {
			name = strings.Trim(decodeText(item[:i]), `" `)
			email = decodeText(item[i+1 : j])
		}
		if strings.HasSuffix(email, ":;") || (name == "" && email == "") {
			continue // "undisclosed-recipients:;"
		}
		out = append(out, Address{name, email})
	}
	return out
}

// splitAddresses splits at commas and semicolons outside quotes and <>,
// dropping empty entries.
func splitAddresses(v string) []string {
	var out []string
	quoted, angle, start := false, false, 0
	add := func(end int) {
		if s := strings.TrimSpace(v[start:end]); s != "" {
			out = append(out, s)
		}
		start = end + 1
	}
	for i := 0; i < len(v); i++ {
		switch c := v[i]; {
		case c == '\\' && quoted:
			i++
		case c == '"':
			quoted = !quoted
		case quoted:
		case c == '<':
			angle = true
		case c == '>':
			angle = false
		case (c == ',' || c == ';') && !angle:
			if c == ';' && strings.HasSuffix(strings.TrimSpace(v[start:i]), ":") {
				start = i + 1 // an empty group
				continue
			}
			add(i)
		}
	}
	if start < len(v) {
		add(len(v))
	}
	return out
}

// decodeTransfer undoes a Content-Transfer-Encoding, tolerating damage
// instead of failing.
func decodeTransfer(enc string, r io.Reader) io.Reader {
	switch strings.ToLower(strings.TrimSpace(enc)) {
	case "base64":
		return &base64Reader{r: bufio.NewReader(r)}
	case "quoted-printable":
		return &qpReader{r: bufio.NewReader(r)}
	}
	return r
}

// base64Reader skips anything outside the alphabet and accepts missing or
// early padding.
type base64Reader struct {
	r       *bufio.Reader
	acc     uint32
	n       int // characters in acc
	pending []byte
	buf     [3]byte
	err     error
}

func (b *base64Reader) Read(p []byte) (int, error) {
	n := 0
	for n < len(p) {
		if len(b.pending) > 0 {
			c := copy(p[n:], b.pending)
			b.pending = b.pending[c:]
			n += c
			continue
		}
		if b.err != nil {
			break
		}
		c, err := b.r.ReadByte()
		if err != nil {
			b.err = err
			b.flush()
			continue
		}
		var v byte
		switch {
		case c >= 'A' && c <= 'Z':
			v = c - 'A'
		case c >= 'a' && c <= 'z':
			v = c - 'a' + 26
		case c >= '0' && c <= '9':
			v = c - '0' + 52
		case c == '+' || c == '-':
			v = 62
		case c == '/' || c == '_':
			v = 63
		case c == '=':
			b.flush()
			continue
		default:
			continue
		}
		b.acc = b.acc<<6 | uint32(v)
		if b.n++; b.n == 4 {
			b.flush()
		}
	}
	if n == 0 && len(p) > 0 {
		return 0, b.err
	}
	return n, nil
}

func (b *base64Reader) flush() {
	acc := b.acc << (6 * (4 - b.n))
	b.buf = [3]byte{byte(acc >> 16), byte(acc >> 8), byte(acc)}
	b.pending = b.buf[:max(b.n-1, 0)]
	b.acc, b.n = 0, 0
}

// qpReader decodes quoted-printable, passing broken escapes through.
type qpReader struct{ r *bufio.Reader }

func (q *qpReader) Read(p []byte) (int, error) {
	for n := range p {
		c, err := q.next()
		if err != nil {
			if n > 0 {
				err = nil
			}
			return n, err
		}
		p[n] = c
	}
	return len(p), nil
}

func (q *qpReader) next() (byte, error) {
	for {
		c, err := q.r.ReadByte()
		if err != nil || c != '=' {
			return c, err
		}
		next, _ := q.r.Peek(2)
		switch {
		case len(next) == 2 && isHex(next[0]) && isHex(next[1]):
			_, _ = q.r.Discard(2)
			return unhex(next[0])<<4 | unhex(next[1]), nil
		case len(next) == 2 && next[0] == '\r' && next[1] == '\n':
			_, _ = q.r.Discard(2)
		case len(next) > 0 && next[0] == '\n':
			_, _ = q.r.Discard(1)
		case len(next) == 0:
			// "=" at the very end: a soft break with nothing after it
		default:
			return c, nil
		}
	}
}

func isHex(c byte) bool {
	return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
}

func unhex(c byte) byte {
	switch {
	case c <= '9':
		return c - '0'
	case c >= 'a':
		return c - 'a' + 10
	}
	return c - 'A' + 10
}
