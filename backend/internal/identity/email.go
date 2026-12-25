package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// resetMailer sends the "reset your password" email through Resend's HTTP API
// (one POST /emails, no SDK). Missing settings only fail when an email is
// actually sent, so the service still starts without them.
type resetMailer struct {
	apiKey      string
	fromAddress string
	frontendURL string
	client      *http.Client
	endpoint    string
}

func newResetMailer(apiKey, fromAddress, frontendURL string) *resetMailer {
	return &resetMailer{
		apiKey:      apiKey,
		fromAddress: fromAddress,
		frontendURL: strings.TrimRight(frontendURL, "/"),
		client:      &http.Client{Timeout: 15 * time.Second},
		endpoint:    "https://api.resend.com/emails",
	}
}

// resetLink is the frontend page the email opens. kind is the account's own
// (not the one asked for), so the page can send them to the right login.
func (m *resetMailer) resetLink(rawToken, kind string) string {
	return fmt.Sprintf("%s/sifre-sifirla?token=%s&kind=%s", m.frontendURL, url.QueryEscape(rawToken), url.QueryEscape(kind))
}

// accountTypeLine says which account the email is for. Parents and children
// share a login page where they pick the type, so theirs says to pick it.
func accountTypeLine(kind string) string {
	switch kind {
	case resetKindPartner:
		return "<p>Hesab növü: <strong>Partnyor</strong></p>"
	case resetKindTeacher:
		return "<p>Hesab növü: <strong>Müəllim</strong></p>"
	case resetKindChild:
		return "<p>Hesab növü: <strong>Uşaq</strong><br>Daxil olarkən «Uşaq» seç.</p>"
	}
	return "<p>Hesab növü: <strong>Valideyn</strong><br>Daxil olarkən «Valideyn» seçin.</p>"
}

// resetEmail returns the subject and HTML body. A child is
// addressed as «sən», everyone else as «siz».
func resetEmail(fullName, link, kind string) (subject, body string) {
	name, href := html.EscapeString(fullName), html.EscapeString(link)
	switch kind {
	case resetKindPartner:
		return "SİMART — Partnyor hesabınızın şifrəsini sıfırlayın", fmt.Sprintf(`<p>Hörmətli %s,</p>
<p>SİMART partnyor hesabınız üçün şifrə sıfırlama tələbi aldıq.</p>
%s
<p>Aşağıdakı linkə klikləyərək yeni şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Yeni şifrə ən azı 8 simvoldan ibarət olmalıdır.</p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
			name, accountTypeLine(kind), href, href)
	case resetKindTeacher:
		return "SİMART — Müəllim hesabınızın şifrəsini sıfırlayın", fmt.Sprintf(`<p>Hörmətli %s,</p>
<p>SİMART müəllim hesabınız üçün şifrə sıfırlama tələbi aldıq.</p>
%s
<p>Aşağıdakı linkə klikləyərək yeni şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Yeni şifrə ən azı 8 simvoldan ibarət olmalıdır.</p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
			name, accountTypeLine(kind), href, href)
	case resetKindChild:
		return "SİMART — Şifrəni sıfırla", fmt.Sprintf(`<p>Salam %s,</p>
<p>SİMART hesabın üçün şifrə sıfırlama tələbi aldıq.</p>
%s
<p>Aşağıdakı linkə klikləyərək yeni şifrə təyin edə bilərsən — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Bu tələbi sən etməmisənsə, bu e-poçtu nəzərə alma — şifrən dəyişməyəcək.</p>`,
			name, accountTypeLine(kind), href, href)
	}
	return "SİMART — Şifrənizi sıfırlayın", fmt.Sprintf(`<p>Salam %s,</p>
<p>SİMART hesabınız üçün şifrə sıfırlama tələbi aldıq.</p>
%s
<p>Aşağıdakı linkə klikləyərək yeni şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
		name, accountTypeLine(kind), href, href)
}

func (m *resetMailer) send(ctx context.Context, toEmail, fullName, rawToken, kind string) error {
	if m.apiKey == "" {
		return errors.New("missing RESEND_API_KEY")
	}
	if m.fromAddress == "" {
		return errors.New("missing RESEND_FROM_ADDRESS")
	}
	subject, body := resetEmail(fullName, m.resetLink(rawToken, kind), kind)

	payload, _ := json.Marshal(map[string]any{
		"from":    m.fromAddress,
		"to":      []string{toEmail},
		"subject": subject,
		"html":    body,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+m.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("resend returned %s", resp.Status)
	}
	return nil
}
