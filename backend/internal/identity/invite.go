package identity

import (
	"crypto/rand"
	"math/big"
	"strings"
)

// Invite codes: every parent and every child with a login has one permanent
// code (its owner can regenerate it). 8 characters from an alphabet without
// look-alikes (no 0/O, 1/I/L), stored without the dash and shown as XXXX-XXXX.
// Input accepts any case, spaces and dashes.

const (
	inviteAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	inviteLen      = 8
)

// newInviteCode is a random code (31^8 ≈ 8.5·10^11 possibilities).
func newInviteCode() string {
	b := make([]byte, inviteLen)
	max := big.NewInt(int64(len(inviteAlphabet)))
	for i := range b {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			panic(err) // crypto/rand never fails on supported platforms
		}
		b[i] = inviteAlphabet[n.Int64()]
	}
	return string(b)
}

// normalizeInviteCode turns user input into the stored form, or "" when it
// can't be a code.
func normalizeInviteCode(in string) string {
	var sb strings.Builder
	for _, r := range strings.ToUpper(in) {
		switch {
		case r == '-' || r == ' ' || r == '\t':
			continue
		case strings.ContainsRune(inviteAlphabet, r):
			sb.WriteRune(r)
		default:
			return ""
		}
	}
	if sb.Len() != inviteLen {
		return ""
	}
	return sb.String()
}

// formatInviteCode is the display form, XXXX-XXXX.
func formatInviteCode(code string) string {
	if len(code) != inviteLen {
		return code
	}
	return code[:4] + "-" + code[4:]
}

// inviteURL is the link the QR encodes: the frontend route /qosul/:code.
func (s *Service) inviteURL(code string) string {
	return s.frontendURL + "/qosul/" + code
}

type inviteDTO struct {
	Code string `json:"code"` // XXXX-XXXX
	URL  string `json:"url"`
}

func (s *Service) inviteDTO(code string) inviteDTO {
	return inviteDTO{Code: formatInviteCode(code), URL: s.inviteURL(code)}
}
