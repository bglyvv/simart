package mail

import (
	"bufio"
	"io"
	"net/http"
	"strings"

	"github.com/emersion/go-message/textproto"
)

// Limits for one displayed mail.
const (
	maxMessageRead  = 64 << 20 // of the raw mail; the rest is ignored
	maxTextShown    = 1 << 20
	maxHTMLShown    = 2 << 20
	maxInlineImages = 2 << 20
	maxDepth        = 20
	maxParts        = 1000
)

// Attachment is one file of a mail. Index counts every file part in the mail,
// also inline images the page doesn't list, so it stays the same however the
// mail is read.
type Attachment struct {
	Index       int    `json:"index"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`

	cid string
}

// parsedMail is a mail read for display.
type parsedMail struct {
	header      textproto.Header
	text        string
	html        *string
	remote      bool
	attachments []Attachment
}

// parseMail reads a mail as a stream: only the text parts and small inline
// images are kept in memory. Damaged mails give as much as can be read.
func parseMail(r io.Reader) parsedMail {
	w := &walker{textLeft: maxTextShown, htmlLeft: maxHTMLShown, imagesLeft: maxInlineImages,
		images: map[string]inlineImage{}, attachments: []Attachment{}}
	br := bufio.NewReaderSize(r, 64<<10)
	h := readHeader(br)
	body := w.walk(h, br, 0, false)

	m := parsedMail{header: h, text: body.text, attachments: w.attachments}
	if body.isHTML {
		out, remote, used := rewriteHTML(body.html, w.images)
		m.html, m.remote = &out, remote
		if strings.TrimSpace(m.text) == "" {
			m.text = htmlToText(body.html)
		}
		// Images shown inside the mail aren't listed as files.
		m.attachments = []Attachment{}
		for _, a := range w.attachments {
			if a.cid == "" || !used[a.cid] {
				m.attachments = append(m.attachments, a)
			}
		}
	}
	return m
}

// readAttachments streams the files with a wanted index to sink, in mail
// order, and returns how many it found.
func readAttachments(r io.Reader, want map[int]bool, sink func(Attachment, io.Reader) error) (int, error) {
	w := &walker{want: want, sink: sink}
	br := bufio.NewReaderSize(r, 64<<10)
	w.walk(readHeader(br), br, 0, false)
	return w.found, w.err
}

type walker struct {
	// display
	textLeft, htmlLeft, imagesLeft int64
	images                         map[string]inlineImage
	attachments                    []Attachment

	// attachment download (sink set)
	want  map[int]bool
	sink  func(Attachment, io.Reader) error
	found int
	err   error

	parts, files int
}

// block is the readable content of a part.
type block struct {
	text   string
	html   string // sanitised
	isHTML bool
}

func (w *walker) walk(h textproto.Header, body io.Reader, depth int, nested bool) block {
	if w.parts++; w.parts > maxParts || depth > maxDepth || w.err != nil {
		return block{}
	}
	ct := h.Get("Content-Type")
	t, params := mediaType(ct)
	if !strings.Contains(t, "/") {
		t = "text/plain"
		if nested && ct != "" {
			t = "application/octet-stream"
		}
	}
	if strings.HasPrefix(t, "multipart/") {
		if params["boundary"] != "" {
			return w.multipart(t, params["boundary"], body, depth)
		}
		t = "text/plain"
	}

	disp, dispParams := mediaType(h.Get("Content-Disposition"))
	name := dispParams["filename"]
	if name == "" {
		name = params["name"]
	}
	content := decodeTransfer(h.Get("Content-Transfer-Encoding"), body)
	if isBodyText(t, disp, name) {
		if w.sink != nil {
			return block{}
		}
		return w.readText(t, params["charset"], content)
	}

	a := Attachment{Index: w.files, Filename: safeFilename(name, t), ContentType: t}
	w.files++
	if w.sink != nil {
		if w.want[a.Index] {
			w.found++
			w.err = w.sink(a, content)
		}
		return block{}
	}
	cid := strings.ToLower(strings.Trim(strings.TrimSpace(h.Get("Content-Id")), "<>"))
	if cid != "" && strings.HasPrefix(t, "image/") {
		a.cid = cid
		data, _ := io.ReadAll(io.LimitReader(content, w.imagesLeft+1))
		a.Size = int64(len(data))
		if sniffed, ok := safeImage(data); ok && a.Size <= w.imagesLeft {
			w.imagesLeft -= a.Size
			w.images[cid] = inlineImage{sniffed, data}
		}
	}
	n, _ := io.Copy(io.Discard, content)
	a.Size += n
	w.attachments = append(w.attachments, a)
	return block{}
}

// isBodyText reports whether a part is the mail's own text, not a file.
func isBodyText(t, disp, filename string) bool {
	return (t == "text/plain" || t == "text/html") && disp != "attachment" && filename == ""
}

// safeImage checks an inline image by its bytes, not its label. SVG is never
// accepted.
func safeImage(data []byte) (string, bool) {
	switch t := http.DetectContentType(data); t {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return t, true
	}
	return "", false
}

func (w *walker) readText(t, charset string, content io.Reader) block {
	left := &w.textLeft
	if t == "text/html" {
		left = &w.htmlLeft
	}
	raw, _ := io.ReadAll(io.LimitReader(content, *left))
	*left -= int64(len(raw))
	_, _ = io.Copy(io.Discard, content)
	s := strings.ReplaceAll(toUTF8(raw, charset), "\x00", "")
	if t == "text/html" {
		return block{html: sanitizeHTML(s), isHTML: true}
	}
	return block{text: strings.ReplaceAll(s, "\r\n", "\n")}
}

func (w *walker) multipart(t, boundary string, body io.Reader, depth int) block {
	mr := textproto.NewMultipartReader(body, boundary)
	var blocks []block
	for w.err == nil && w.parts <= maxParts {
		p, err := mr.NextPart()
		if err != nil {
			break // the end, or damage: keep what was read
		}
		if b := w.walk(p.Header, p, depth+1, true); b.isHTML || b.text != "" {
			blocks = append(blocks, b)
		}
	}
	_, _ = io.Copy(io.Discard, body)

	var out block
	if t == "multipart/alternative" {
		// The same content in several forms: the plain one and the best HTML.
		for _, b := range blocks {
			if out.text == "" {
				out.text = b.text
			}
			if b.isHTML {
				out.html, out.isHTML = b.html, true
			}
		}
		return out
	}
	for _, b := range blocks {
		out.isHTML = out.isHTML || b.isHTML
	}
	var texts []string
	for _, b := range blocks {
		if b.isHTML {
			out.html += b.html
			if b.text == "" {
				b.text = htmlToText(b.html)
			}
		} else if out.isHTML {
			out.html += textToHTML(b.text)
		}
		texts = append(texts, b.text)
	}
	out.text = strings.Join(texts, "\n")
	return out
}
