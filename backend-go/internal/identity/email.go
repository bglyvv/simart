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

func (m *resetMailer) send(ctx context.Context, toEmail, fullName, rawToken string) error {
	if m.apiKey == "" {
		return errors.New("missing RESEND_API_KEY")
	}
	if m.fromAddress == "" {
		return errors.New("missing RESEND_FROM_ADDRESS")
	}
	link := fmt.Sprintf("%s/sifre-sifirla?token=%s", m.frontendURL, url.QueryEscape(rawToken))
	body := fmt.Sprintf(`<p>Salam %s,</p>
<p>SİMART hesabınız üçün şifrə sıfırlama tələbi aldıq. Aşağıdakı linkə klikləyərək yeni
şifrə təyin edə bilərsiniz — link 1 saat etibarlıdır:</p>
<p><a href="%s">%s</a></p>
<p>Bu tələbi siz etməmisinizsə, bu e-poçtu nəzərə almayın — şifrəniz dəyişməyəcək.</p>`,
		html.EscapeString(fullName), html.EscapeString(link), html.EscapeString(link))

	payload, _ := json.Marshal(map[string]any{
		"from":    m.fromAddress,
		"to":      []string{toEmail},
		"subject": "SİMART — Şifrənizi sıfırlayın",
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
