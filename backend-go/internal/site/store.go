package site

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"simart/internal/platform/db"
)

// Tables this service owns: books, book_authors, book_store_links,
// book_images, contact_messages.

type store struct{ pool *pgxpool.Pool }

func now() time.Time { return time.Now().UTC() }

// ---------------------------------------------------------------- books

const bookCols = `id, title, category, age_range, page_count, price_azn::float8, about, quote, isbn,
	show_quote, show_barcode, back_scene, sort_order, cover_image_id, back_cover_image_id, deleted_at`

// books lists active books in arch order, or deleted ones, newest deletion first.
func (s *store) books(ctx context.Context, deleted bool) ([]bookDTO, error) {
	query := `SELECT ` + bookCols + ` FROM books WHERE NOT is_deleted ORDER BY sort_order, created_at`
	if deleted {
		query = `SELECT ` + bookCols + ` FROM books WHERE is_deleted ORDER BY deleted_at DESC`
	}
	return s.queryBooks(ctx, query)
}

func (s *store) bookByID(ctx context.Context, id uuid.UUID) (*bookDTO, error) {
	list, err := s.queryBooks(ctx, `SELECT `+bookCols+` FROM books WHERE id = $1 AND NOT is_deleted`, id)
	if err != nil || len(list) == 0 {
		return nil, err
	}
	return &list[0], nil
}

func (s *store) queryBooks(ctx context.Context, query string, args ...any) ([]bookDTO, error) {
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	out := []bookDTO{}
	for rows.Next() {
		var b bookDTO
		if err := rows.Scan(&b.ID, &b.Title, &b.Category, &b.AgeRange, &b.PageCount, &b.PriceAzn, &b.About, &b.Quote,
			&b.Isbn, &b.ShowQuote, &b.ShowBarcode, &b.BackScene, &b.SortOrder, &b.CoverImageID, &b.BackCoverImageID,
			&b.DeletedAt); err != nil {
			rows.Close()
			return nil, err
		}
		b.Authors, b.StoreLinks = []authorDTO{}, []storeLinkDTO{}
		out = append(out, b)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	return out, s.attachChildren(ctx, out)
}

// attachChildren loads authors and store links for all books in two queries.
func (s *store) attachChildren(ctx context.Context, books []bookDTO) error {
	ids := make([]uuid.UUID, len(books))
	index := make(map[uuid.UUID]int, len(books))
	for i, b := range books {
		ids[i] = b.ID
		index[b.ID] = i
	}

	rows, err := s.pool.Query(ctx,
		`SELECT book_id, name, bio, gender, photo_image_id FROM book_authors WHERE book_id = ANY($1) ORDER BY sort_order`, ids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var bookID uuid.UUID
		var a authorDTO
		if err := rows.Scan(&bookID, &a.Name, &a.Bio, &a.Gender, &a.PhotoImageID); err != nil {
			rows.Close()
			return err
		}
		books[index[bookID]].Authors = append(books[index[bookID]].Authors, a)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	rows, err = s.pool.Query(ctx,
		`SELECT book_id, name, url FROM book_store_links WHERE book_id = ANY($1) ORDER BY sort_order`, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var bookID uuid.UUID
		var l storeLinkDTO
		if err := rows.Scan(&bookID, &l.Name, &l.URL); err != nil {
			return err
		}
		books[index[bookID]].StoreLinks = append(books[index[bookID]].StoreLinks, l)
	}
	return rows.Err()
}

func (s *store) imagesExist(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	rows, err := s.pool.Query(ctx, `SELECT id FROM book_images WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := map[uuid.UUID]bool{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		found[id] = true
	}
	return found, rows.Err()
}

// nextSortOrder is one past the highest position among all books, deleted
// ones included, so a restored book can't collide.
func nextSortOrder(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (int, error) {
	var max int
	err := q.QueryRow(ctx, `SELECT COALESCE(MAX(sort_order), 0) FROM books`).Scan(&max)
	return max + 1, err
}

// priceParam formats a seed price as numeric text.
func priceParam(v float64) string { return strconv.FormatFloat(v, 'f', 2, 64) }

// createBook inserts the book at the end of the arch with its authors and links.
func (s *store) createBook(ctx context.Context, id uuid.UUID, f *bookFields) error {
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		sortOrder, err := nextSortOrder(ctx, tx)
		if err != nil {
			return err
		}
		at := now()
		first := f.Authors[0]
		// author_* columns are legacy: kept in step with the first author so
		// the .NET backend (still deployed) keeps reading a valid row.
		if _, err := tx.Exec(ctx, `INSERT INTO books (id, title, category, age_range, page_count, price_azn, about, quote,
			isbn, show_quote, show_barcode, back_scene, sort_order, author_name, author_bio, author_gender,
			author_photo_image_id, cover_image_id, back_cover_image_id, created_at, updated_at, is_deleted)
			VALUES ($1,$2,$3,$4,$5,$6::numeric,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20,false)`,
			id, f.Title, f.Category, f.AgeRange, f.PageCount, f.PriceAzn, f.About, f.Quote,
			f.Isbn, f.ShowQuote, f.ShowBarcode, f.BackScene, sortOrder, first.Name, first.Bio, first.Gender,
			first.PhotoImageID, f.CoverImageID, f.BackCoverImageID, at); err != nil {
			return err
		}
		return insertChildren(ctx, tx, id, f)
	})
}

// updateBook replaces an active book's fields, authors and links. Reports
// false when there's no active book with that id.
func (s *store) updateBook(ctx context.Context, id uuid.UUID, f *bookFields) (bool, error) {
	found := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		first := f.Authors[0]
		tag, err := tx.Exec(ctx, `UPDATE books SET title=$2, category=$3, age_range=$4, page_count=$5,
			price_azn=$6::numeric, about=$7, quote=$8, isbn=$9, show_quote=$10, show_barcode=$11, back_scene=$12,
			author_name=$13, author_bio=$14, author_gender=$15, author_photo_image_id=$16,
			cover_image_id=$17, back_cover_image_id=$18, updated_at=$19
			WHERE id = $1 AND NOT is_deleted`,
			id, f.Title, f.Category, f.AgeRange, f.PageCount, f.PriceAzn, f.About, f.Quote, f.Isbn,
			f.ShowQuote, f.ShowBarcode, f.BackScene, first.Name, first.Bio, first.Gender, first.PhotoImageID,
			f.CoverImageID, f.BackCoverImageID, now())
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		found = true
		for _, table := range []string{"book_authors", "book_store_links"} {
			if _, err := tx.Exec(ctx, `DELETE FROM `+table+` WHERE book_id = $1`, id); err != nil {
				return err
			}
		}
		return insertChildren(ctx, tx, id, f)
	})
	return found, err
}

func insertChildren(ctx context.Context, tx pgx.Tx, bookID uuid.UUID, f *bookFields) error {
	for i, a := range f.Authors {
		if _, err := tx.Exec(ctx,
			`INSERT INTO book_authors (id, book_id, name, bio, gender, photo_image_id, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
			uuid.New(), bookID, a.Name, a.Bio, a.Gender, a.PhotoImageID, i); err != nil {
			return err
		}
	}
	for i, l := range f.StoreLinks {
		if _, err := tx.Exec(ctx,
			`INSERT INTO book_store_links (id, book_id, name, url, sort_order) VALUES ($1,$2,$3,$4,$5)`,
			uuid.New(), bookID, l.Name, l.URL, i); err != nil {
			return err
		}
	}
	return nil
}

// reorderBooks sets the arch order. ids must be exactly the active books,
// each once; anything else is a stale list and is rejected, not half-applied.
func (s *store) reorderBooks(ctx context.Context, ids []uuid.UUID) error {
	return db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM books WHERE NOT is_deleted FOR UPDATE`)
		if err != nil {
			return err
		}
		active := map[uuid.UUID]bool{}
		for rows.Next() {
			var id uuid.UUID
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			active[id] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		seen := map[uuid.UUID]bool{}
		for _, id := range ids {
			if !active[id] || seen[id] {
				return errStaleOrder
			}
			seen[id] = true
		}
		if len(ids) != len(active) {
			return errStaleOrder
		}
		for i, id := range ids {
			if _, err := tx.Exec(ctx, `UPDATE books SET sort_order = $2 WHERE id = $1`, id, i+1); err != nil {
				return err
			}
		}
		return nil
	})
}

var errStaleOrder = errors.New("stale order")

func (s *store) softDeleteBook(ctx context.Context, id, adminID uuid.UUID) (bool, error) {
	tag, err := s.pool.Exec(ctx,
		`UPDATE books SET is_deleted = true, deleted_at = $2, deleted_by = $3 WHERE id = $1 AND NOT is_deleted`,
		id, now(), adminID)
	return tag.RowsAffected() > 0, err
}

// restoreBook undeletes a book and puts it at the end of the arch (its old
// position may have been reused while it was deleted).
func (s *store) restoreBook(ctx context.Context, id uuid.UUID) (bool, error) {
	found := false
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		sortOrder, err := nextSortOrder(ctx, tx)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx,
			`UPDATE books SET is_deleted = false, deleted_at = NULL, deleted_by = NULL, sort_order = $2
			 WHERE id = $1 AND is_deleted`, id, sortOrder)
		found = tag.RowsAffected() > 0
		return err
	})
	return found, err
}

// ---------------------------------------------------------------- images

func (s *store) insertImage(ctx context.Context, id uuid.UUID, contentType string, data []byte) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO book_images (id, content_type, data, created_at) VALUES ($1, $2, $3, $4)`,
		id, contentType, data, now())
	return err
}

func (s *store) image(ctx context.Context, id uuid.UUID) (contentType string, data []byte, err error) {
	err = s.pool.QueryRow(ctx, `SELECT content_type, data FROM book_images WHERE id = $1`, id).Scan(&contentType, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, nil
	}
	return contentType, data, err
}

// ---------------------------------------------------------------- contact messages

func (s *store) insertContactMessage(ctx context.Context, m contactMessageDTO) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO contact_messages (id, full_name, email, organization, topic, message, created_at, read_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)`,
		m.ID, m.FullName, m.Email, m.Organization, m.Topic, m.Message, m.CreatedAt)
	return err
}

func (s *store) contactMessages(ctx context.Context) ([]contactMessageDTO, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, full_name, email, organization, topic, message, created_at, read_at
		 FROM contact_messages ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contactMessageDTO{}
	for rows.Next() {
		var m contactMessageDTO
		if err := rows.Scan(&m.ID, &m.FullName, &m.Email, &m.Organization, &m.Topic, &m.Message, &m.CreatedAt, &m.ReadAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// markContactMessageRead keeps the first read time. Reports false when the
// message doesn't exist.
func (s *store) markContactMessageRead(ctx context.Context, id uuid.UUID) (bool, error) {
	var exists bool
	err := s.pool.QueryRow(ctx,
		`WITH upd AS (UPDATE contact_messages SET read_at = COALESCE(read_at, $2) WHERE id = $1 RETURNING 1)
		 SELECT EXISTS(SELECT 1 FROM upd)`, id, now()).Scan(&exists)
	return exists, err
}
