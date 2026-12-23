package mail

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"simart/internal/platform/httpx"
)

// apiError is an error the client may see: a status, a stable code and an
// Azerbaijani text.
type apiError struct {
	status  int
	code    string
	message string
	// recipients are the refused addresses (recipient_refused only).
	recipients []string
}

func (e *apiError) Error() string { return e.code + ": " + e.message }

var (
	errNotConfigured = &apiError{http.StatusServiceUnavailable, "not_configured", "E-poçt qutusu hələ qurulmayıb.", nil}
	errAuthFailed    = &apiError{http.StatusBadGateway, "mail_auth_failed", "E-poçt serveri qutunun istifadəçi adını və ya şifrəsini qəbul etmədi.", nil}
	errUnavailable   = &apiError{http.StatusBadGateway, "mail_unavailable", "E-poçt serverinə qoşulmaq mümkün olmadı. Bir az sonra yenidən cəhd edin.", nil}
	errNoSignatures  = &apiError{http.StatusServiceUnavailable, "signatures_unavailable", "İmzalar hazırda əlçatan deyil. Bir az sonra yenidən cəhd edin.", nil}
	errNotFound      = &apiError{http.StatusNotFound, "not_found", "Məktub tapılmadı.", nil}
	errNoFolder      = &apiError{http.StatusNotFound, "not_found", "Qovluq tapılmadı.", nil}
	errNoAttachment  = &apiError{http.StatusNotFound, "not_found", "Qoşma tapılmadı.", nil}
	errStale         = &apiError{http.StatusConflict, "stale", "Qovluq dəyişib. Siyahını yeniləyin.", nil}
	errTooLarge      = &apiError{http.StatusRequestEntityTooLarge, "too_large", "Qoşmaların ümumi həcmi 20 MB-dan çox ola bilməz.", nil}
	errRateLimited   = &apiError{http.StatusTooManyRequests, "rate_limited", "Bir saatda çox məktub göndərdiniz. Bir az sonra yenidən cəhd edin.", nil}
	// errUnconfirmed is the only sending error after which the mail may have gone out.
	errUnconfirmed = &apiError{http.StatusBadGateway, "maybe_sent", "Məktubun göndərildiyi təsdiqlənmədi. Yenidən göndərməzdən əvvəl alıcı ilə dəqiqləşdirin.", nil}
)

func invalid(message string) *apiError {
	return &apiError{http.StatusBadRequest, "invalid", message, nil}
}

func recipientRefused(addresses []string) *apiError {
	return &apiError{http.StatusBadGateway, "recipient_refused",
		"E-poçt serveri bu ünvanı qəbul etmədi: " + strings.Join(addresses, ", ") + ". Məktub heç kimə göndərilmədi.", addresses}
}

// sendFailed: the mail certainly didn't go out.
func sendFailed(message string) *apiError {
	return &apiError{http.StatusBadGateway, "send_failed", message, nil}
}

// fail writes err. Anything that isn't an apiError is a mail server or
// network problem: it is logged and reported as mail_unavailable.
func fail(w http.ResponseWriter, r *http.Request, err error) {
	var ae *apiError
	if !errors.As(err, &ae) {
		if r.Context().Err() == nil || !errors.Is(err, context.Canceled) {
			slog.ErrorContext(r.Context(), "mail server request failed", "method", r.Method, "path", r.URL.Path, "err", err)
		}
		ae = errUnavailable
	}
	body := map[string]any{"error": ae.message, "code": ae.code}
	if len(ae.recipients) > 0 {
		body["recipients"] = ae.recipients
	}
	httpx.JSON(w, ae.status, body)
}
