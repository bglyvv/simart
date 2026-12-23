package mail

import (
	"errors"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

// Folder slugs, in the order the page lists them.
const (
	folderInbox  = "inbox"
	folderSent   = "sent"
	folderDrafts = "drafts"
	folderSpam   = "spam"
	folderTrash  = "trash"
)

var folderSlugs = []string{folderInbox, folderSent, folderDrafts, folderSpam, folderTrash}

// folderKinds says how to find a folder on the server: by its SPECIAL-USE
// attribute, then by common names (best first; the first is used to create it).
var folderKinds = map[string]struct {
	attr  imap.MailboxAttr
	names []string
}{
	folderSent:   {imap.MailboxAttrSent, []string{"Sent", "Sent Items", "Sent Messages", "Sent Mail", "Gesendet", "Gesendete Objekte"}},
	folderDrafts: {imap.MailboxAttrDrafts, []string{"Drafts", "Draft", "Entwürfe"}},
	folderSpam:   {imap.MailboxAttrJunk, []string{"Spam", "Junk", "spambucket", "Junk E-mail", "Junk Email", "Junk Mail", "Bulk Mail"}},
	folderTrash:  {imap.MailboxAttrTrash, []string{"Trash", "Deleted Items", "Deleted Messages", "Papierkorb", "Deleted", "Bin"}},
}

const folderCacheTTL = 5 * time.Minute

func validSlug(slug string) bool {
	_, ok := folderKinds[slug]
	return ok || slug == folderInbox
}

type folderMap struct {
	names  map[string]string // slug -> mailbox name on the server
	prefix string            // where new folders go ("" or "INBOX.")
	alt    string            // the other place, if the server refuses prefix
	loaded time.Time
}

// mapFolders picks a mailbox for each slug.
func mapFolders(list []*imap.ListData) folderMap {
	m := folderMap{names: map[string]string{folderInbox: "INBOX"}, loaded: time.Now()}
	usable := func(d *imap.ListData) bool {
		for _, a := range d.Attrs {
			if a == imap.MailboxAttrNoSelect || a == imap.MailboxAttrNonExistent {
				return false
			}
		}
		return !strings.EqualFold(d.Mailbox, "INBOX")
	}

	delim, others, underInbox := ".", 0, 0
	base := func(d *imap.ListData) string { // the name without an "INBOX." prefix
		if d.Delim != 0 {
			if p := "INBOX" + string(d.Delim); len(d.Mailbox) > len(p) && strings.EqualFold(d.Mailbox[:len(p)], p) {
				return d.Mailbox[len(p):]
			}
		}
		return d.Mailbox
	}
	for _, d := range list {
		if d.Delim != 0 {
			delim = string(d.Delim)
		}
		if usable(d) {
			others++
			if base(d) != d.Mailbox {
				underInbox++
			}
		}
	}
	m.alt = "INBOX" + delim
	if others > 0 && others == underInbox {
		m.prefix, m.alt = m.alt, ""
	}

	taken := map[string]bool{}
	for _, slug := range folderSlugs[1:] {
		for _, d := range list {
			if m.names[slug] != "" || !usable(d) {
				continue
			}
			for _, a := range d.Attrs {
				if strings.EqualFold(string(a), string(folderKinds[slug].attr)) {
					m.names[slug] = d.Mailbox
					taken[d.Mailbox] = true
				}
			}
		}
	}
	for _, slug := range folderSlugs[1:] {
		for _, name := range folderKinds[slug].names {
			for _, d := range list {
				if m.names[slug] == "" && usable(d) && !taken[d.Mailbox] && strings.EqualFold(base(d), name) {
					m.names[slug] = d.Mailbox
					taken[d.Mailbox] = true
				}
			}
		}
	}
	return m
}

func (s *Service) loadFolders(c *imapclient.Client) (folderMap, error) {
	s.foldersMu.Lock()
	defer s.foldersMu.Unlock()
	return s.loadFoldersLocked(c)
}

func (s *Service) loadFoldersLocked(c *imapclient.Client) (folderMap, error) {
	if s.folders.names != nil && time.Since(s.folders.loaded) < folderCacheTTL {
		return s.folders, nil
	}
	var opts *imap.ListOptions
	if caps := c.Caps(); caps.Has(imap.CapSpecialUse) && caps.Has(imap.CapListExtended) {
		opts = &imap.ListOptions{ReturnSpecialUse: true}
	}
	list, err := c.List("", "*", opts).Collect()
	if err != nil {
		return folderMap{}, err
	}
	s.folders = mapFolders(list)
	return s.folders, nil
}

func (s *Service) forgetFolders() {
	s.foldersMu.Lock()
	s.folders = folderMap{}
	s.foldersMu.Unlock()
}

// ensureFolder returns the mailbox for slug, creating it when it's missing.
func (s *Service) ensureFolder(c *imapclient.Client, slug string) (string, error) {
	s.foldersMu.Lock() // also keeps two requests from creating it twice
	defer s.foldersMu.Unlock()
	m, err := s.loadFoldersLocked(c)
	if err != nil {
		return "", err
	}
	if name := m.names[slug]; name != "" {
		return name, nil
	}
	name := m.prefix + folderKinds[slug].names[0]
	err = createFolder(c, name)
	var refused *imap.Error
	if errors.As(err, &refused) && m.alt != "" {
		name = m.alt + folderKinds[slug].names[0]
		err = createFolder(c, name)
	}
	if err != nil {
		return "", err
	}
	names := map[string]string{slug: name}
	for k, v := range m.names {
		names[k] = v
	}
	s.folders.names = names
	return name, nil
}

func createFolder(c *imapclient.Client, name string) error {
	err := c.Create(name, nil).Wait()
	var refused *imap.Error
	if errors.As(err, &refused) && refused.Code == imap.ResponseCodeAlreadyExists {
		err = nil
	}
	if err != nil {
		return err
	}
	// So other mail programs show it too; not essential.
	if err := c.Subscribe(name).Wait(); err != nil && !errors.As(err, &refused) {
		return err
	}
	return nil
}

// open selects slug's mailbox. uidValidity, when not 0, must still match. A
// folder that doesn't exist (yet) is errNoFolder.
func (s *Service) open(c *imapclient.Client, slug string, readOnly bool, uidValidity uint32) (*imap.SelectData, error) {
	for attempt := 0; ; attempt++ {
		m, err := s.loadFolders(c)
		if err != nil {
			return nil, err
		}
		name := m.names[slug]
		if name == "" {
			return nil, errNoFolder
		}
		data, err := c.Select(name, &imap.SelectOptions{ReadOnly: readOnly}).Wait()
		var refused *imap.Error
		if errors.As(err, &refused) && attempt == 0 {
			s.forgetFolders() // renamed or deleted in another mail program
			continue
		}
		if errors.As(err, &refused) && refused.Code == imap.ResponseCodeNonExistent {
			return nil, errNoFolder
		}
		if err != nil {
			return nil, err
		}
		if uidValidity != 0 && data.UIDValidity != uidValidity {
			return nil, errStale
		}
		return data, nil
	}
}

func hasFlag(flags []imap.Flag, want imap.Flag) bool {
	for _, f := range flags {
		if strings.EqualFold(string(f), string(want)) {
			return true
		}
	}
	return false
}
