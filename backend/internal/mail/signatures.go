package mail

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"simart/internal/platform/httpx"
)

// Migrations are the service's own tables.
//
//go:embed migrations/*.sql
var Migrations embed.FS

// DB is the part of the connection pool signatures use. Nothing else in this
// package may touch it: the inbox must not keep the database awake.
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

const (
	maxSignature      = 2000 // characters
	maxSignatureLines = 20
	databaseTimeout   = 15 * time.Second // includes waking a sleeping database
)

// signatures is what every signature endpoint answers.
type signatures struct {
	Personal     string `json:"personal"`
	Shared       string `json:"shared"`
	Default      string `json:"default"`
	UseInReplies bool   `json:"useInReplies"`
}

// One statement, one round trip. The defaults are those of an admin who saved
// nothing yet.
const selectSignatures = `
SELECT coalesce(a.body, ''), coalesce(s.body, ''), coalesce(a.default_signature, 'none'), coalesce(a.use_in_replies, true)
FROM (SELECT 1) one
LEFT JOIN mail_admin_signatures a ON a.admin_id = $1
LEFT JOIN mail_shared_signature s ON true`

// Each upsert writes only its own columns, so saving the text and the
// settings at the same time loses neither.
const (
	upsertPersonal = `
INSERT INTO mail_admin_signatures (admin_id, body, updated_at) VALUES ($1, $2, now())
ON CONFLICT (admin_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`

	upsertSettings = `
INSERT INTO mail_admin_signatures (admin_id, default_signature, use_in_replies, updated_at) VALUES ($1, $2, $3, now())
ON CONFLICT (admin_id) DO UPDATE SET default_signature = excluded.default_signature,
	use_in_replies = excluded.use_in_replies, updated_at = excluded.updated_at`

	upsertShared = `
INSERT INTO mail_shared_signature (updated_by, body, updated_at) VALUES ($1, $2, now())
ON CONFLICT (only_row) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
)

func (s *Service) getSignatures(w http.ResponseWriter, r *http.Request, admin uuid.UUID) error {
	return s.saveSignatures(w, r, admin, "")
}

func (s *Service) putPersonalSignature(w http.ResponseWriter, r *http.Request, admin uuid.UUID) error {
	text, err := readSignature(w, r)
	if err != nil {
		return err
	}
	return s.saveSignatures(w, r, admin, upsertPersonal, admin, text)
}

func (s *Service) putSharedSignature(w http.ResponseWriter, r *http.Request, admin uuid.UUID) error {
	text, err := readSignature(w, r)
	if err != nil {
		return err
	}
	return s.saveSignatures(w, r, admin, upsertShared, admin, text)
}

func (s *Service) putSignatureSettings(w http.ResponseWriter, r *http.Request, admin uuid.UUID) error {
	var in struct {
		Default      *string `json:"default"`
		UseInReplies *bool   `json:"useInReplies"`
	}
	if err := decodeSmall(w, r, &in); err != nil {
		return err
	}
	if in.Default == nil || (*in.Default != "personal" && *in.Default != "shared" && *in.Default != "none") {
		return invalid("Standart imza yanlışdır.")
	}
	if in.UseInReplies == nil {
		return invalid("useInReplies tələb olunur.")
	}
	return s.saveSignatures(w, r, admin, upsertSettings, admin, *in.Default, *in.UseInReplies)
}

// saveSignatures runs the write, if any, and answers with the current state.
func (s *Service) saveSignatures(w http.ResponseWriter, r *http.Request, admin uuid.UUID, write string, args ...any) error {
	if s.db == nil {
		return errNoSignatures
	}
	ctx, cancel := detached(r, databaseTimeout)
	defer cancel()
	if write != "" {
		if _, err := s.db.Exec(ctx, write, args...); err != nil {
			slog.ErrorContext(ctx, "saving a signature failed", "err", err)
			return errNoSignatures
		}
	}
	var out signatures
	if err := s.db.QueryRow(ctx, selectSignatures, admin).Scan(&out.Personal, &out.Shared, &out.Default, &out.UseInReplies); err != nil {
		slog.ErrorContext(ctx, "reading signatures failed", "err", err)
		return errNoSignatures
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

func decodeSmall(w http.ResponseWriter, r *http.Request, v any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(v); err != nil {
		return invalid("Sorğu yanlışdır.")
	}
	return nil
}

func readSignature(w http.ResponseWriter, r *http.Request) (string, error) {
	var in struct {
		Text *string `json:"text"`
	}
	if err := decodeSmall(w, r, &in); err != nil {
		return "", err
	}
	if in.Text == nil { // an empty text deletes the signature; a missing one is a mistake
		return "", invalid("İmzanın mətni tələb olunur.")
	}
	return cleanSignature(*in.Text)
}

// cleanSignature normalises and checks a signature. Empty means none.
func cleanSignature(text string) (string, error) {
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	text = strings.TrimRightFunc(text, unicode.IsSpace)
	if utf8.RuneCountInString(text) > maxSignature {
		return "", invalid(fmt.Sprintf("İmza ən çoxu %d simvol ola bilər.", maxSignature))
	}
	if strings.Count(text, "\n") >= maxSignatureLines {
		return "", invalid(fmt.Sprintf("İmza ən çoxu %d sətir ola bilər.", maxSignatureLines))
	}
	if strings.ContainsFunc(text, func(r rune) bool { return r != '\n' && unicode.IsControl(r) }) {
		return "", invalid("İmzada icazə verilməyən simvol var.")
	}
	return text, nil
}
