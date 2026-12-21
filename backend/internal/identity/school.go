package identity

import (
	"bytes"
	"encoding/json"
	"strings"
)

// Child's school (2026-12-21): a plain name string, optional everywhere.

const (
	maxSchoolLen     = 200
	msgSchoolTooLong = "Məktəbin adı ən çox 200 simvol ola bilər."
)

// normalizeSchool trims a school name; empty becomes nil. msg is the
// Azerbaijani 400 text when it is too long, otherwise "".
func normalizeSchool(raw *string) (school *string, msg string) {
	if raw == nil {
		return nil, ""
	}
	v := strings.TrimSpace(*raw)
	if v == "" {
		return nil, ""
	}
	if len([]rune(v)) > maxSchoolLen {
		return nil, msgSchoolTooLong
	}
	return &v, ""
}

// optionalSchool is a JSON field where "the key is present" matters: Set is
// true when the key was sent (even as null), and Value is nil for null.
type optionalSchool struct {
	Set   bool
	Value *string
}

func (o *optionalSchool) UnmarshalJSON(b []byte) error {
	o.Set = true
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		o.Value = nil
		return nil
	}
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	o.Value = &s
	return nil
}
