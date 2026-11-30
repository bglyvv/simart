// Package dates holds the calendar-date type shared by the services: .NET's
// DateOnly on the wire ("2006-01-02"), for JSON bodies and query strings.
package dates

import (
	"encoding/json"
	"fmt"
	"time"
)

// Layout is the wire format.
const Layout = "2006-01-02"

// Date is a calendar date with no time zone.
type Date struct{ time.Time }

// Parse reads "2006-01-02".
func Parse(s string) (Date, error) {
	t, err := time.Parse(Layout, s)
	if err != nil {
		return Date{}, fmt.Errorf("invalid date %q", s)
	}
	return Date{t}, nil
}

// Of truncates a time to its calendar date (UTC).
func Of(t time.Time) Date {
	y, m, d := t.Date()
	return Date{time.Date(y, m, d, 0, 0, 0, 0, time.UTC)}
}

// AddDays returns the date n days later (negative for earlier).
func (d Date) AddDays(n int) Date { return Date{d.Time.AddDate(0, 0, n)} }

// String is the wire format.
func (d Date) String() string { return d.Format(Layout) }

func (d Date) MarshalJSON() ([]byte, error) { return json.Marshal(d.Format(Layout)) }

func (d *Date) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	parsed, err := Parse(s)
	if err != nil {
		return err
	}
	*d = parsed
	return nil
}
