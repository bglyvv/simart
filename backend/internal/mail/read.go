package mail

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/textproto"

	"simart/internal/platform/httpx"
)

const (
	readTimeout  = 30 * time.Second
	largeTimeout = 90 * time.Second // whole mails and attachments
	// transferTimeout lets big uploads and downloads on slow connections
	// outlive the server's normal 60 s (the gateway allows the same).
	transferTimeout = 5 * time.Minute

	defaultPage = 30
	maxPage     = 50
	maxQuery    = 200
)

type folderInfo struct {
	Slug   string `json:"slug"`
	Total  uint32 `json:"total"`
	Unread uint32 `json:"unread"`
}

func (s *Service) getFolders(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := context.WithTimeout(r.Context(), readTimeout)
	defer cancel()
	var out []folderInfo
	err := s.pool.do(ctx, true, func(c *imapclient.Client) error {
		out = nil
		m, err := s.loadFolders(c)
		if err != nil {
			return err
		}
		cmds := map[string]*imapclient.StatusCommand{}
		for _, slug := range folderSlugs { // sent together, one round trip
			if name := m.names[slug]; name != "" {
				cmds[slug] = c.Status(name, &imap.StatusOptions{NumMessages: true, NumUnseen: true})
			}
		}
		var broken error
		for _, slug := range folderSlugs {
			info := folderInfo{Slug: slug} // a folder that doesn't exist yet is empty
			if cmd := cmds[slug]; cmd != nil {
				data, err := cmd.Wait()
				var refused *imap.Error
				switch {
				case errors.As(err, &refused):
					s.forgetFolders()
				case err != nil:
					broken = err
				default:
					if data.NumMessages != nil {
						info.Total = *data.NumMessages
					}
					if data.NumUnseen != nil {
						info.Unread = *data.NumUnseen
					}
				}
			}
			out = append(out, info)
		}
		return broken
	})
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"address": s.cfg.FromAddress, "fromName": s.cfg.FromName, "folders": out})
	return nil
}

// Summary is one line of a message list.
type Summary struct {
	UID            uint32    `json:"uid"`
	From           *Address  `json:"from"`
	To             []Address `json:"to"`
	Subject        string    `json:"subject"`
	Date           time.Time `json:"date"`
	Seen           bool      `json:"seen"`
	Flagged        bool      `json:"flagged"`
	Answered       bool      `json:"answered"`
	HasAttachments bool      `json:"hasAttachments"`
}

func newSummary(uid imap.UID, flags []imap.Flag, received time.Time, h textproto.Header) Summary {
	sum := Summary{
		UID:      uint32(uid),
		To:       parseAddresses(h.Get("To")),
		Subject:  decodeText(h.Get("Subject")),
		Date:     parseDate(h.Get("Date"), received),
		Seen:     hasFlag(flags, imap.FlagSeen),
		Flagged:  hasFlag(flags, imap.FlagFlagged),
		Answered: hasFlag(flags, imap.FlagAnswered),
	}
	if from := parseAddresses(h.Get("From")); len(from) > 0 {
		sum.From = &from[0]
	}
	return sum
}

type messageList struct {
	UIDValidity uint32    `json:"uidValidity"`
	Total       int       `json:"total"`
	Messages    []Summary `json:"messages"`
	NextBefore  *uint32   `json:"nextBefore"`
}

func (s *Service) listMessages(w http.ResponseWriter, r *http.Request) error {
	slug := r.PathValue("slug")
	if !validSlug(slug) {
		return errNoFolder
	}
	q := r.URL.Query()
	limit, before := defaultPage, uint32(0)
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > maxPage {
			return invalid(fmt.Sprintf("limit 1 ilə %d arasında olmalıdır.", maxPage))
		}
		limit = n
	}
	if v := q.Get("before"); v != "" {
		n, err := parseUint32(v)
		if err != nil {
			return invalid("before yanlışdır.")
		}
		before = n
	}
	search := oneLine(q.Get("q"))
	if len([]rune(search)) > maxQuery {
		return invalid("Axtarış mətni çox uzundur.")
	}

	ctx, cancel := context.WithTimeout(r.Context(), readTimeout)
	defer cancel()
	var out messageList
	fetch := func(structure bool) error {
		return s.pool.do(ctx, true, func(c *imapclient.Client) error {
			out = messageList{Messages: []Summary{}}
			box, err := s.open(c, slug, true, 0)
			if errors.Is(err, errNoFolder) {
				return nil // not created yet: empty
			}
			if err != nil {
				return err
			}
			out.UIDValidity = box.UIDValidity
			if box.NumMessages == 0 {
				return nil
			}
			found, err := c.UIDSearch(searchFor(search, q.Get("unread") == "1"), nil).Wait()
			if err != nil {
				return err
			}
			uids := found.AllUIDs()
			slices.Sort(uids)
			uids = slices.Compact(uids)
			out.Total = len(uids)
			if before != 0 {
				n, _ := slices.BinarySearch(uids, imap.UID(before))
				uids = uids[:n]
			}
			if len(uids) > limit {
				uids = uids[len(uids)-limit:]
				next := uint32(uids[0])
				out.NextBefore = &next
			}
			if len(uids) == 0 {
				return nil
			}
			out.Messages, err = fetchSummaries(c, uids, structure)
			return err
		})
	}
	err := fetch(true)
	var refused *imap.Error
	var ae *apiError
	if err != nil && ctx.Err() == nil && !errors.As(err, &ae) && !errors.As(err, &refused) {
		// One mail with a structure the client can't read breaks the whole
		// answer: list without it (attachment marks are then a guess).
		slog.WarnContext(ctx, "listing mail again without structures", "err", err)
		err = fetch(false)
	}
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

func searchFor(text string, unread bool) *imap.SearchCriteria {
	c := &imap.SearchCriteria{}
	if unread {
		c.NotFlag = []imap.Flag{imap.FlagSeen}
	}
	if text != "" {
		header := func(k string) imap.SearchCriteria {
			return imap.SearchCriteria{Header: []imap.SearchCriteriaHeaderField{{Key: k, Value: text}}}
		}
		c.Or = [][2]imap.SearchCriteria{{
			{Or: [][2]imap.SearchCriteria{{header("From"), header("To")}}},
			{Or: [][2]imap.SearchCriteria{{header("Subject"), {Body: []string{text}}}}},
		}}
	}
	return c
}

// fetchSummaries reads only the headers a list shows, newest first.
func fetchSummaries(c *imapclient.Client, uids []imap.UID, structure bool) ([]Summary, error) {
	opts := &imap.FetchOptions{UID: true, Flags: true, InternalDate: true,
		BodySection: []*imap.FetchItemBodySection{{
			Specifier:    imap.PartSpecifierHeader,
			HeaderFields: []string{"From", "To", "Subject", "Date", "Content-Type"},
			Partial:      &imap.SectionPartial{Size: 64 << 10},
			Peek:         true,
		}},
	}
	if structure {
		opts.BodyStructure = &imap.FetchItemBodyStructure{Extended: true}
	}
	msgs, err := c.Fetch(imap.UIDSetNum(uids...), opts).Collect()
	if err != nil {
		return nil, err
	}
	out := make([]Summary, 0, len(msgs))
	for _, m := range msgs {
		var raw []byte
		if len(m.BodySection) > 0 {
			raw = m.BodySection[0].Bytes
		}
		h := readHeader(bufio.NewReader(bytes.NewReader(raw)))
		sum := newSummary(m.UID, m.Flags, m.InternalDate, h)
		if m.BodyStructure != nil {
			sum.HasAttachments = structureHasFiles(m.BodyStructure)
		} else {
			t, _ := mediaType(h.Get("Content-Type"))
			sum.HasAttachments = t == "multipart/mixed"
		}
		out = append(out, sum)
	}
	slices.SortFunc(out, func(a, b Summary) int { return int(int64(b.UID) - int64(a.UID)) })
	return out, nil
}

// structureHasFiles follows parseMail's rules as far as a structure shows
// them; images with a Content-ID are taken to be shown in the text.
func structureHasFiles(bs imap.BodyStructure) bool {
	found := false
	bs.Walk(func(_ []int, part imap.BodyStructure) bool {
		p, ok := part.(*imap.BodyStructureSinglePart)
		if !ok {
			return true
		}
		disp := ""
		if d := p.Disposition(); d != nil {
			disp = strings.ToLower(d.Value)
		}
		t := p.MediaType()
		inlineImage := strings.HasPrefix(t, "image/") && p.ID != "" && disp != "attachment"
		if !isBodyText(t, disp, p.Filename()) && !inlineImage && p.Type != "" {
			found = true
		}
		return true
	})
	return found
}

// messageDetail is one opened mail.
type messageDetail struct {
	Summary
	UIDValidity     uint32       `json:"uidValidity"`
	Cc              []Address    `json:"cc"`
	Bcc             []Address    `json:"bcc"`
	ReplyTo         []Address    `json:"replyTo"`
	MessageID       string       `json:"messageId"`
	InReplyTo       string       `json:"inReplyTo"`
	References      []string     `json:"references"`
	Text            string       `json:"text"`
	HTML            *string      `json:"html"`
	HasRemoteImages bool         `json:"hasRemoteImages"`
	Attachments     []Attachment `json:"attachments"`
	// ReplyTarget is the mail a draft answers; nil for everything else.
	ReplyTarget *messageRef `json:"replyTarget"`
}

func (s *Service) getMessage(w http.ResponseWriter, r *http.Request) error {
	ref, err := pathRef(r)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(r.Context(), largeTimeout)
	defer cancel()
	var out messageDetail
	err = s.pool.do(ctx, true, func(c *imapclient.Client) error {
		var m parsedMail
		flags, received, err := s.fetchRaw(c, ref, func(raw io.Reader) error {
			m = parseMail(raw)
			return nil
		})
		if err != nil {
			return err
		}
		h := m.header
		out = messageDetail{
			Summary:         newSummary(imap.UID(ref.UID), flags, received, h),
			UIDValidity:     ref.UIDValidity,
			Cc:              parseAddresses(h.Get("Cc")),
			Bcc:             parseAddresses(h.Get("Bcc")),
			ReplyTo:         parseAddresses(h.Get("Reply-To")),
			References:      messageIDs(h.Get("References")),
			Text:            m.text,
			HTML:            m.html,
			HasRemoteImages: m.remote,
			Attachments:     m.attachments,
		}
		if ids := messageIDs(h.Get("Message-Id")); len(ids) > 0 {
			out.MessageID = ids[0]
		}
		if ids := messageIDs(h.Get("In-Reply-To")); len(ids) > 0 {
			out.InReplyTo = ids[0]
		}
		if ref.Folder == folderDrafts {
			out.ReplyTarget = parseReplyHeader(h.Get(replyHeader))
		}
		out.HasAttachments = len(m.attachments) > 0
		return nil
	})
	if err != nil {
		return err
	}
	extendDeadlines(w)
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// fetchRaw streams a whole mail to read, without marking it as read. An error
// from read (such as a full disk) doesn't hurt the connection.
func (s *Service) fetchRaw(c *imapclient.Client, ref messageRef, read func(io.Reader) error) (flags []imap.Flag, received time.Time, err error) {
	if _, err := s.open(c, ref.Folder, true, ref.UIDValidity); err != nil {
		if errors.Is(err, errNoFolder) {
			err = errNotFound
		}
		return nil, received, err
	}
	cmd := c.Fetch(imap.UIDSetNum(imap.UID(ref.UID)), &imap.FetchOptions{UID: true, Flags: true, InternalDate: true,
		BodySection: []*imap.FetchItemBodySection{{Peek: true, Partial: &imap.SectionPartial{Size: maxMessageRead}}}})
	defer cmd.Close() // always read to the end
	got, readErr := false, error(nil)
	for m := cmd.Next(); m != nil; m = cmd.Next() {
		for item := m.Next(); item != nil; item = m.Next() {
			switch item := item.(type) {
			case imapclient.FetchItemDataFlags:
				flags = item.Flags
			case imapclient.FetchItemDataInternalDate:
				received = item.Time
			case imapclient.FetchItemDataBodySection:
				got = true
				var body io.Reader = strings.NewReader("")
				if item.Literal != nil {
					body = item.Literal
				}
				readErr = read(body)
			}
		}
	}
	if err := cmd.Close(); err != nil {
		return nil, received, err
	}
	if readErr != nil {
		return nil, received, readErr
	}
	if !got {
		return nil, received, errNotFound
	}
	return flags, received, nil
}

func (s *Service) getAttachment(w http.ResponseWriter, r *http.Request) error {
	ref, err := pathRef(r)
	if err != nil {
		return err
	}
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		return errNoAttachment
	}
	ctx, cancel := context.WithTimeout(r.Context(), largeTimeout)
	defer cancel()

	// Through a file: the mail server's connection is free again before a slow
	// download starts, and the size is known.
	f, err := newTempFile()
	if err != nil {
		return err
	}
	defer f.Close()
	var meta Attachment
	err = s.pool.do(ctx, true, func(c *imapclient.Client) error {
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return err
		}
		if err := f.Truncate(0); err != nil {
			return err
		}
		n := 0
		_, _, err := s.fetchRaw(c, ref, func(raw io.Reader) (err error) {
			n, err = readAttachments(raw, map[int]bool{index: true}, func(a Attachment, content io.Reader) error {
				meta = a
				_, err := io.Copy(f, content)
				return err
			})
			return err
		})
		if err == nil && n == 0 {
			err = errNoAttachment
		}
		return err
	})
	if err != nil {
		return err
	}
	size, err := f.size()
	if err != nil {
		return err
	}
	extendDeadlines(w)
	h := w.Header()
	h.Set("Content-Type", downloadType(meta.ContentType))
	h.Set("Content-Disposition", contentDisposition(meta.Filename))
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Content-Length", strconv.FormatInt(size, 10))
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, f.reader(size)); err != nil {
		panic(http.ErrAbortHandler) // the client left, or must not take a cut file for a whole one
	}
	return nil
}

// downloadType keeps harmless types and hides anything a browser might run.
func downloadType(t string) string {
	switch t {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/csv", "application/zip",
		"application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint":
		return t
	case "text/plain":
		return "text/plain"
	}
	if strings.HasPrefix(t, "application/vnd.openxmlformats-officedocument.") && !strings.ContainsAny(t, " \r\n\";,") {
		return t
	}
	return "application/octet-stream"
}

func contentDisposition(name string) string {
	ascii := strings.Map(func(r rune) rune {
		if r < ' ' || r > '~' || r == '"' || r == '\\' || r == '%' {
			return '_'
		}
		return r
	}, name)
	v := `attachment; filename="` + ascii + `"`
	if ascii != name {
		if enc := mime.FormatMediaType("attachment", map[string]string{"filename": name}); strings.Contains(enc, "filename*=") {
			v += "; " + strings.TrimPrefix(enc, "attachment; ")
		}
	}
	return v
}

// pathRef reads /folders/{slug}/messages/{uid}?uidValidity=.
func pathRef(r *http.Request) (messageRef, error) {
	ref := messageRef{Folder: r.PathValue("slug")}
	if !validSlug(ref.Folder) {
		return ref, errNoFolder
	}
	var err error
	if ref.UID, err = parseUint32(r.PathValue("uid")); err != nil {
		return ref, errNotFound
	}
	if ref.UIDValidity, err = parseUint32(r.URL.Query().Get("uidValidity")); err != nil {
		return ref, invalid("uidValidity tələb olunur.")
	}
	return ref, nil
}

// parseUint32 parses a positive 32-bit number (0 is never a valid uid).
func parseUint32(s string) (uint32, error) {
	n, err := strconv.ParseUint(s, 10, 32)
	if err == nil && n == 0 {
		err = strconv.ErrRange
	}
	return uint32(n), err
}

func extendDeadlines(w http.ResponseWriter) {
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(transferTimeout))
	_ = rc.SetWriteDeadline(time.Now().Add(transferTimeout))
}
