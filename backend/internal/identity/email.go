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

// resetLink is the frontend page the email opens. A teacher's or partner's
// link carries kind=teacher|partner so the page can send them to their own
// login afterwards; parent and child links (kind "") are unchanged.
func (m *resetMailer) resetLink(rawToken, kind string) string {
	link := fmt.Sprintf("%s/sifre-sifirla?token=%s", m.frontendURL, url.QueryEscape(rawToken))
	if kind != "" {
		link += "&kind=" + url.QueryEscape(kind)
	}
	return link
}

// resetEmail returns the subject and HTML body. Every version uses «siz».
func resetEmail(fullName, link, kind string) (subject, body string) {
	name, href := html.EscapeString(fullName), html.EscapeString(link)
	switch kind {
	case resetKindPartner:
		return "SİMART — Partnyor hesabınızın şifrəsini sıfırlayın", fmt.Sprintf(`<p>Hörmətli %s,</p>
<p>SİMART partnyor hesabınız üçün şifrə sıfırlama tələbi aldıq. Aşağıdakı linkə klikləyərək yeni
şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Yeni şifrə ən azı 8 simvoldan ibarət olmalıdır.</p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
			name, href, href)
	case resetKindTeacher:
		return "SİMART — Müəllim hesabınızın şifrəsini sıfırlayın", fmt.Sprintf(`<p>Hörmətli %s,</p>
<p>SİMART müəllim hesabınız üçün şifrə sıfırlama tələbi aldıq. Aşağıdakı linkə klikləyərək yeni
şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Yeni şifrə ən azı 8 simvoldan ibarət olmalıdır.</p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
			name, href, href)
	}
	return "SİMART — Şifrənizi sıfırlayın", fmt.Sprintf(`<p>Salam %s,</p>
<p>SİMART hesabınız üçün şifrə sıfırlama tələbi aldıq. Aşağıdakı linkə klikləyərək yeni
şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
		name, href, href)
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
