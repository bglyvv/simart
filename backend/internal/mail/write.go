package mail

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

const (
	writeTimeout  = 30 * time.Second
	gatherTimeout = 25 * time.Second // forwarded attachments
	fileTimeout   = 25 * time.Second // the Sent copy and what follows it
	maxUIDs       = 100
	// The JSON part of a mail: 200k characters, escaped, plus the rest.
	maxMessageJSON = 4 << 20
	maxUpload      = maxAttachments + maxMessageJSON + 1<<20
)

// detached is a context for changes: once started they finish even if the
// browser goes away, so a closed tab never leaves half a move or a send
// nobody knows about.
func detached(r *http.Request, d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(r.Context()), d)
}

type selection struct {
	UIDValidity uint32   `json:"uidValidity"`
	UIDs        []uint32 `json:"uids"`
	Seen        *bool    `json:"seen"`
	Flagged     *bool    `json:"flagged"`
	To          string   `json:"to"`
}

func readSelection(w http.ResponseWriter, r *http.Request) (string, selection, imap.UIDSet, error) {
	var sel selection
	slug := r.PathValue("slug")
	if !validSlug(slug) {
		return "", sel, nil, errNoFolder
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&sel); err != nil {
		return "", sel, nil, invalid("Sorğu yanlışdır.")
	}
	if sel.UIDValidity == 0 || len(sel.UIDs) == 0 || len(sel.UIDs) > maxUIDs || slices.Contains(sel.UIDs, 0) {
		return "", sel, nil, invalid("1 ilə 100 arasında məktub seçin.")
	}
	var set imap.UIDSet
	for _, uid := range sel.UIDs {
		set.AddNum(imap.UID(uid))
	}
	return slug, sel, set, nil
}

func (s *Service) setFlags(w http.ResponseWriter, r *http.Request) error {
	slug, sel, set, err := readSelection(w, r)
	if err != nil {
		return err
	}
	if sel.Seen == nil && sel.Flagged == nil {
		return invalid("seen və ya flagged tələb olunur.")
	}
	ctx, cancel := detached(r, writeTimeout)
	defer cancel()
	err = s.pool.do(ctx, true, func(c *imapclient.Client) error {
		if _, err := s.open(c, slug, false, sel.UIDValidity); err != nil {
			return err
		}
		for _, f := range []struct {
			on   *bool
			flag imap.Flag
		}{{sel.Seen, imap.FlagSeen}, {sel.Flagged, imap.FlagFlagged}} {
			if f.on != nil {
				if err := store(c, set, *f.on, f.flag); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	httpx.NoContent(w)
	return nil
}

func store(c *imapclient.Client, set imap.UIDSet, on bool, flag imap.Flag) error {
	op := imap.StoreFlagsDel
	if on {
		op = imap.StoreFlagsAdd
	}
	return c.Store(set, &imap.StoreFlags{Op: op, Silent: true, Flags: []imap.Flag{flag}}, nil).Close()
}

func (s *Service) moveMessages(w http.ResponseWriter, r *http.Request) error {
	slug, sel, set, err := readSelection(w, r)
	if err != nil {
		return err
	}
	if !validSlug(sel.To) || sel.To == slug {
		return invalid("Başqa bir qovluq seçin.")
	}
	ctx, cancel := detached(r, writeTimeout)
	defer cancel()
	err = s.pool.do(ctx, false, func(c *imapclient.Client) error {
		if _, err := s.open(c, slug, false, sel.UIDValidity); err != nil {
			return err
		}
		for attempt := 0; ; attempt++ {
			dest, err := s.ensureFolder(c, sel.To)
			if err != nil {
				return err
			}
			err = move(c, set, dest)
			var refused *imap.Error
			if errors.As(err, &refused) {
				s.forgetFolders()
				if refused.Code == imap.ResponseCodeTryCreate && attempt == 0 {
					continue // deleted in another mail program: create it again
				}
			}
			return err
		}
	})
	if err != nil {
		return err
	}
	httpx.NoContent(w)
	return nil
}

func (s *Service) deleteMessages(w http.ResponseWriter, r *http.Request) error {
	slug, sel, set, err := readSelection(w, r)
	if err != nil {
		return err
	}
	if slug != folderTrash && slug != folderSpam && slug != folderDrafts {
		return invalid("Məktubu əvvəlcə səbətə atın.")
	}
	ctx, cancel := detached(r, writeTimeout)
	defer cancel()
	err = s.pool.do(ctx, false, func(c *imapclient.Client) error {
		if _, err := s.open(c, slug, false, sel.UIDValidity); err != nil {
			return err
		}
		return expunge(c, set)
	})
	if err != nil {
		return err
	}
	httpx.NoContent(w)
	return nil
}

// move moves mails. Without the MOVE extension it copies them and deletes the
// originals only once the server has confirmed the copy (the client library's
// own fallback sends all three commands at once, so a failed copy would lose
// the mail).
func move(c *imapclient.Client, set imap.UIDSet, dest string) error {
	if c.Caps().Has(imap.CapMove) {
		_, err := c.Move(set, dest).Wait()
		return err
	}
	if _, err := c.Copy(set, dest).Wait(); err != nil {
		return err
	}
	return expunge(c, set)
}

// expunge deletes the given mails for good. Servers without UIDPLUS can only
// expunge everything already marked as deleted in the folder.
func expunge(c *imapclient.Client, set imap.UIDSet) error {
	if err := store(c, set, true, imap.FlagDeleted); err != nil {
		return err
	}
	if c.Caps().Has(imap.CapUIDPlus) {
		return c.UIDExpunge(set).Close()
	}
	return c.Expunge().Close()
}

// cappedReader fails once more than left bytes were read.
type cappedReader struct {
	r        io.Reader
	left     int64
	exceeded bool
}

func (c *cappedReader) Read(p []byte) (int, error) {
	if c.exceeded {
		return 0, errTooLarge
	}
	n, err := c.r.Read(p)
	if c.left -= int64(n); c.left < 0 {
		c.exceeded = true
		return 0, errTooLarge
	}
	return n, err
}

func (c *cappedReader) Close() error { return nil }

// compose reads a send or draft request and builds the mail in a file. The
// caller closes the file.
func (s *Service) compose(w http.ResponseWriter, r *http.Request, draft bool, check func() error) (outgoing, *envelope, *tempFile, error) {
	var m outgoing
	none := func(err error) (outgoing, *envelope, *tempFile, error) { return m, nil, nil, err }

	extendDeadlines(w)
	body := r.Body
	capped := &cappedReader{r: body, left: maxUpload}
	r.Body = capped
	// Little is kept in memory; files go to disk.
	err := r.ParseMultipartForm(256 << 10)
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	if capped.exceeded || errors.Is(err, multipart.ErrMessageTooLarge) {
		// Take the rest (within reason), or the browser sees a broken
		// connection instead of the 413.
		_, _ = io.CopyN(io.Discard, body, 2*maxUpload)
		return none(errTooLarge)
	}
	if err != nil {
		return none(invalid("Sorğu yanlışdır."))
	}
	raw := r.FormValue("message")
	if files := r.MultipartForm.File["message"]; raw == "" && len(files) == 1 { // sent as a JSON blob
		f, err := files[0].Open()
		if err != nil {
			return none(err)
		}
		b, err := io.ReadAll(io.LimitReader(f, maxMessageJSON))
		f.Close()
		if err != nil {
			return none(err)
		}
		raw = string(b)
	}
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return none(invalid("Sorğu yanlışdır."))
	}
	e, err := newEnvelope(m, s.from, draft)
	if err != nil {
		return none(err)
	}

	uploads := r.MultipartForm.File["attachments"]
	total := int64(0)
	for _, u := range uploads {
		total += u.Size
	}
	if total > maxAttachments {
		return none(errTooLarge)
	}
	fwd := m.ForwardAttachments
	want := map[int]bool{}
	if fwd != nil {
		for _, i := range fwd.Indexes {
			want[i] = true
		}
		if len(want) > 0 && (!validSlug(fwd.Folder) || fwd.UID == 0 || fwd.UIDValidity == 0) {
			return none(invalid("Yönləndirilən qoşmalar yanlışdır."))
		}
	}
	if len(uploads)+len(want) > maxFiles {
		return none(invalid("Qoşmaların sayı çoxdur."))
	}
	if err := check(); err != nil {
		return none(err)
	}

	f, err := newTempFile()
	if err != nil {
		return none(err)
	}
	write := func(files func(attach) error) error {
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return err
		}
		if err := f.Truncate(0); err != nil {
			return err
		}
		return e.write(f, files)
	}
	switch {
	case len(want) > 0:
		err = s.forward(r, fwd.messageRef, want, total, uploads, write)
	case len(uploads) > 0:
		err = write(func(add attach) error { return addUploads(uploads, add) })
	default:
		err = write(nil)
	}
	if err != nil {
		f.Close()
		return none(err)
	}
	return m, e, f, nil
}

func addUploads(uploads []*multipart.FileHeader, add attach) error {
	for _, u := range uploads {
		f, err := u.Open()
		if err != nil {
			return err
		}
		err = add(u.Filename, u.Header.Get("Content-Type"), f)
		f.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// forward writes the mail with files copied from another mail, then the
// uploads.
func (s *Service) forward(r *http.Request, ref messageRef, want map[int]bool, uploaded int64, uploads []*multipart.FileHeader, write func(func(attach) error) error) error {
	ctx, cancel := detached(r, gatherTimeout)
	defer cancel()
	return s.pool.do(ctx, true, func(c *imapclient.Client) error {
		_, _, err := s.fetchRaw(c, ref, func(raw io.Reader) error {
			return write(func(add attach) error {
				left := &cappedReader{left: maxAttachments - uploaded}
				n, err := readAttachments(raw, want, func(a Attachment, content io.Reader) error {
					left.r = content
					return add(a.Filename, a.ContentType, left)
				})
				if err != nil {
					return err
				}
				if n != len(want) {
					return errNoAttachment
				}
				return addUploads(uploads, add)
			})
		})
		return err
	})
}

// enterComposing waits for one of the few places for requests with files.
func (s *Service) enterComposing(r *http.Request) (leave func(), err error) {
	select {
	case s.composing <- struct{}{}:
		return func() { <-s.composing }, nil
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
}

func (s *Service) send(w http.ResponseWriter, r *http.Request) (err error) {
	admin, counted := auth.From(r).AdminID, false
	defer func() {
		// Only mails that went out, or may have, use up the hourly limit.
		if counted && err != nil && !errors.Is(err, errUnconfirmed) {
			s.sends.Refund(admin)
		}
	}()
	leave, err := s.enterComposing(r)
	if err != nil {
		return err
	}
	defer leave()
	m, e, f, err := s.compose(w, r, false, func() error {
		if !s.sends.Allow(admin) {
			return errRateLimited
		}
		counted = true
		return nil
	})
	if err != nil {
		return err
	}
	defer f.Close()
	size, err := f.size()
	if err != nil {
		return err
	}
	if err := s.cfg.submit(context.WithoutCancel(r.Context()), e.recipients(), f.reader(size), size); err != nil {
		return err
	}

	// It's sent. Nothing after this may make the user send it again.
	ctx, cancel := detached(r, fileTimeout)
	defer cancel()
	saved := true
	if _, err := s.appendTo(ctx, folderSent, []imap.Flag{imap.FlagSeen}, e, "", f, size); err != nil {
		slog.ErrorContext(ctx, "a sent mail could not be saved to Sent", "err", err)
		saved = false
	}
	if ref := m.ReplyTo; ref.valid() {
		err := s.pool.do(ctx, true, func(c *imapclient.Client) error {
			if _, err := s.open(c, ref.Folder, false, ref.UIDValidity); err != nil {
				return err
			}
			return store(c, imap.UIDSetNum(imap.UID(ref.UID)), true, imap.FlagAnswered)
		})
		if err != nil {
			slog.WarnContext(ctx, "a mail could not be marked as answered", "err", err)
		}
	}
	s.removeDraft(ctx, m.Draft)
	httpx.JSON(w, http.StatusOK, map[string]bool{"savedToSent": saved})
	return nil
}

func (s *Service) saveDraft(w http.ResponseWriter, r *http.Request) error {
	leave, err := s.enterComposing(r)
	if err != nil {
		return err
	}
	defer leave()
	m, e, f, err := s.compose(w, r, true, func() error { return nil })
	if err != nil {
		return err
	}
	defer f.Close()
	size, err := f.size()
	if err != nil {
		return err
	}
	ctx, cancel := detached(r, writeTimeout)
	defer cancel()
	data, err := s.appendTo(ctx, folderDrafts, []imap.Flag{imap.FlagDraft, imap.FlagSeen}, e, draftHeader(m.ReplyTo), f, size)
	if err != nil {
		return err
	}
	// Only now that the new one is safe.
	s.removeDraft(ctx, m.Draft)
	httpx.JSON(w, http.StatusOK, map[string]uint32{"uid": uint32(data.UID), "uidValidity": data.UIDValidity})
	return nil
}

// removeDraft deletes a draft that was sent or replaced. A failure only leaves
// an old draft behind.
func (s *Service) removeDraft(ctx context.Context, ref *messageRef) {
	if ref == nil || ref.UID == 0 || ref.UIDValidity == 0 {
		return
	}
	err := s.pool.do(ctx, false, func(c *imapclient.Client) error {
		if _, err := s.open(c, folderDrafts, false, ref.UIDValidity); err != nil {
			return err
		}
		return expunge(c, imap.UIDSetNum(imap.UID(ref.UID)))
	})
	if err != nil {
		slog.WarnContext(ctx, "an old draft could not be removed", "err", err)
	}
}

// appendTo stores the mail in one of the mailbox's folders, with its Bcc
// line and extra header lines that are only for the mailbox, and returns
// where it is.
func (s *Service) appendTo(ctx context.Context, slug string, flags []imap.Flag, e *envelope, extra string, f *tempFile, size int64) (*imap.AppendData, error) {
	own := extra + e.bccHeader()
	var data *imap.AppendData
	err := s.pool.do(ctx, false, func(c *imapclient.Client) error {
		for attempt := 0; ; attempt++ {
			name, err := s.ensureFolder(c, slug)
			if err != nil {
				return err
			}
			cmd := c.Append(name, size+int64(len(own)), &imap.AppendOptions{Flags: flags, Time: e.date})
			_, copyErr := io.Copy(cmd, io.MultiReader(strings.NewReader(own), f.reader(size)))
			closeErr := cmd.Close()
			data, err = cmd.Wait()
			var refused *imap.Error
			if errors.As(err, &refused) && refused.Code == imap.ResponseCodeTryCreate && attempt == 0 {
				s.forgetFolders() // deleted in another mail program
				continue
			}
			if err := errors.Join(err, copyErr, closeErr); err != nil {
				return err
			}
			break
		}
		if data.UID != 0 && data.UIDValidity != 0 {
			return nil
		}
		// No UIDPLUS: look the new mail up by its id.
		box, err := s.open(c, slug, true, 0)
		if err != nil {
			return err
		}
		found, err := c.UIDSearch(&imap.SearchCriteria{Header: []imap.SearchCriteriaHeaderField{{Key: "Message-Id", Value: e.messageID}}}, nil).Wait()
		if err != nil {
			return err
		}
		if uids := found.AllUIDs(); len(uids) > 0 {
			data = &imap.AppendData{UID: slices.Max(uids), UIDValidity: box.UIDValidity}
			return nil
		}
		return errNotFound
	})
	return data, err
}
