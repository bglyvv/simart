package site

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"

	"github.com/google/uuid"

	"simart/internal/platform/auth"
	"simart/internal/platform/httpx"
)

func requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	if !auth.IsAdmin(r) {
		httpx.Status(w, http.StatusForbidden)
		return false
	}
	return true
}

// writeValidation writes an invalidBook as 400 and anything else as 500.
func writeValidation(w http.ResponseWriter, r *http.Request, err error) {
	var bad invalidBook
	if errors.As(err, &bad) {
		httpx.Error(w, http.StatusBadRequest, bad.msg)
		return
	}
	httpx.Internal(w, r, err)
}

func (s *Service) imagesExist(ctx context.Context) func([]uuid.UUID) (map[uuid.UUID]bool, error) {
	return func(ids []uuid.UUID) (map[uuid.UUID]bool, error) { return s.store.imagesExist(ctx, ids) }
}

// ---------------------------------------------------------------- books (public)

func (s *Service) listBooks(w http.ResponseWriter, r *http.Request) {
	books, err := s.store.books(r.Context(), false)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, books)
}

// bookImage serves image bytes. Images never change once uploaded (a new
// cover is a new id), so browsers may cache them for a year; nosniff plus a
// type taken from the file's own bytes means an upload only renders as an image.
func (s *Service) bookImage(w http.ResponseWriter, r *http.Request) {
	id, ok := httpx.PathUUID(w, r, "id")
	if !ok {
		return
	}
	contentType, data, err := s.store.image(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if data == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Image '%s' was not found.", id))
		return
	}
	h := w.Header()
	h.Set("Content-Type", contentType)
	h.Set("Content-Length", strconv.Itoa(len(data)))
	h.Set("Cache-Control", "public, max-age=31536000, immutable")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// ---------------------------------------------------------------- books (admin)

func (s *Service) deletedBooks(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	books, err := s.store.books(r.Context(), true)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, books)
}

func (s *Service) createBook(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var in bookInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	ctx := r.Context()
	fields, err := validate(in, s.imagesExist(ctx))
	if err != nil {
		writeValidation(w, r, err)
		return
	}
	id := uuid.New()
	if err := s.store.createBook(ctx, id, fields); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	book, err := s.store.bookByID(ctx, id)
	if err != nil || book == nil {
		httpx.Internal(w, r, fmt.Errorf("reload created book: %v", err))
		return
	}
	httpx.Created(w, "/api/books/"+id.String(), book)
}

func (s *Service) updateBook(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "id")
	if !ok {
		return
	}
	var in bookInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	ctx := r.Context()
	// .NET looked the book up before validating: an unknown id is 404 even
	// with an invalid body.
	if existing, err := s.store.bookByID(ctx, id); err != nil {
		httpx.Internal(w, r, err)
		return
	} else if existing == nil {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Book '%s' was not found.", id))
		return
	}
	fields, err := validate(in, s.imagesExist(ctx))
	if err != nil {
		writeValidation(w, r, err)
		return
	}
	found, err := s.store.updateBook(ctx, id, fields)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Book '%s' was not found.", id))
		return
	}
	book, err := s.store.bookByID(ctx, id)
	if err != nil || book == nil {
		httpx.Internal(w, r, fmt.Errorf("reload updated book: %v", err))
		return
	}
	httpx.JSON(w, http.StatusOK, book)
}

func (s *Service) reorderBooks(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	var body struct {
		IDs []uuid.UUID `json:"ids"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	err := s.store.reorderBooks(r.Context(), body.IDs)
	if errors.Is(err, errStaleOrder) {
		httpx.Error(w, http.StatusBadRequest, "Kitab siyahısı köhnəlib — səhifəni yeniləyib yenidən cəhd edin.")
		return
	}
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (s *Service) deleteBook(w http.ResponseWriter, r *http.Request) {
	adminID, ok := auth.AdminID(r)
	if !ok {
		httpx.Status(w, http.StatusForbidden)
		return
	}
	id, ok := httpx.PathUUID(w, r, "id")
	if !ok {
		return
	}
	found, err := s.store.softDeleteBook(r.Context(), id, adminID)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Book '%s' was not found.", id))
		return
	}
	httpx.NoContent(w)
}

func (s *Service) restoreBook(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "id")
	if !ok {
		return
	}
	found, err := s.store.restoreBook(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		httpx.Error(w, http.StatusNotFound, fmt.Sprintf("Book '%s' was not found.", id))
		return
	}
	httpx.NoContent(w)
}

// uploadBookImage takes one file in multipart field "file": JPEG, PNG or
// WebP up to 5 MB, identified by its own bytes.
func (s *Service) uploadBookImage(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxImageBytes+1<<20) // file + multipart overhead
	file, header, err := r.FormFile("file")
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			httpx.Error(w, http.StatusBadRequest, "Şəkil 5 MB-dan böyük ola bilməz.")
			return
		}
		httpx.Error(w, http.StatusBadRequest, "Fayl seçilməyib.")
		return
	}
	defer file.Close()
	if header.Size > maxImageBytes {
		httpx.Error(w, http.StatusBadRequest, "Şəkil 5 MB-dan böyük ola bilməz.")
		return
	}
	data, err := io.ReadAll(io.LimitReader(file, maxImageBytes+1))
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	switch {
	case len(data) == 0:
		httpx.Error(w, http.StatusBadRequest, "Fayl boşdur.")
		return
	case len(data) > maxImageBytes:
		httpx.Error(w, http.StatusBadRequest, "Şəkil 5 MB-dan böyük ola bilməz.")
		return
	}
	contentType := detectImageType(data)
	if contentType == "" {
		httpx.Error(w, http.StatusBadRequest, "Yalnız JPEG, PNG və ya WebP şəkil yükləmək olar.")
		return
	}
	id := uuid.New()
	if err := s.store.insertImage(r.Context(), id, contentType, data); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.Created(w, "/api/books/images/"+id.String(), map[string]uuid.UUID{"id": id})
}

// ---------------------------------------------------------------- contact

// sendContactMessage stores a message from the public form. A filled
// honeypot is dropped silently — the bot still sees success.
func (s *Service) sendContactMessage(w http.ResponseWriter, r *http.Request) {
	var in contactInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	if isHoneypot(in) {
		httpx.NoContent(w)
		return
	}
	msg, err := validateContact(in)
	if err != nil {
		writeValidation(w, r, err)
		return
	}
	if err := s.store.insertContactMessage(r.Context(), *msg); err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (s *Service) listContactMessages(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	list, err := s.store.contactMessages(r.Context())
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list)
}

func (s *Service) markContactMessageRead(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	id, ok := httpx.PathUUID(w, r, "id")
	if !ok {
		return
	}
	found, err := s.store.markContactMessageRead(r.Context(), id)
	if err != nil {
		httpx.Internal(w, r, err)
		return
	}
	if !found {
		httpx.Status(w, http.StatusNotFound)
		return
	}
	httpx.NoContent(w)
}
