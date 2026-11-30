package site

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/google/uuid"
)

// Rules shared with the admin form. Validation messages are Azerbaijani on
// purpose: the admin page shows them as they are.
var (
	scenes  = []string{"meadow", "forest", "space", "sea", "sunny"}
	genders = []string{"male", "female"}
)

const (
	maxImageBytes = 5 * 1024 * 1024
	maxStoreLinks = 8
	maxAuthors    = 4
)

// ---- wire shapes (camelCase, same as the .NET BookDto) ----

type storeLinkDTO struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

type authorDTO struct {
	Name         string     `json:"name"`
	Bio          string     `json:"bio"`
	Gender       string     `json:"gender"`
	PhotoImageID *uuid.UUID `json:"photoImageId"`
}

type bookDTO struct {
	ID               uuid.UUID      `json:"id"`
	Title            string         `json:"title"`
	Category         string         `json:"category"`
	AgeRange         string         `json:"ageRange"`
	PageCount        int            `json:"pageCount"`
	PriceAzn         float64        `json:"priceAzn"`
	About            string         `json:"about"`
	Quote            string         `json:"quote"`
	Isbn             *string        `json:"isbn"`
	ShowQuote        bool           `json:"showQuote"`
	ShowBarcode      bool           `json:"showBarcode"`
	BackScene        string         `json:"backScene"`
	SortOrder        int            `json:"sortOrder"`
	Authors          []authorDTO    `json:"authors"`
	CoverImageID     uuid.UUID      `json:"coverImageId"`
	BackCoverImageID *uuid.UUID     `json:"backCoverImageId"`
	StoreLinks       []storeLinkDTO `json:"storeLinks"`
	DeletedAt        *time.Time     `json:"deletedAt"`
}

// bookInput is what the admin form sends for create and update.
type bookInput struct {
	Title       *string     `json:"title"`
	Category    *string     `json:"category"`
	AgeRange    *string     `json:"ageRange"`
	PageCount   int         `json:"pageCount"`
	PriceAzn    json.Number `json:"priceAzn"` // exact decimal, rounded like .NET
	About       *string     `json:"about"`
	Quote       *string     `json:"quote"`
	Isbn        *string     `json:"isbn"`
	ShowQuote   *bool       `json:"showQuote"`
	ShowBarcode *bool       `json:"showBarcode"`
	BackScene   *string     `json:"backScene"`
	Authors     []struct {
		Name         *string    `json:"name"`
		Bio          *string    `json:"bio"`
		Gender       *string    `json:"gender"`
		PhotoImageID *uuid.UUID `json:"photoImageId"`
	} `json:"authors"`
	CoverImageID     *uuid.UUID `json:"coverImageId"`
	BackCoverImageID *uuid.UUID `json:"backCoverImageId"`
	StoreLinks       []struct {
		Name *string `json:"name"`
		URL  *string `json:"url"`
	} `json:"storeLinks"`
}

// bookFields is a validated, normalised input, ready to write.
type bookFields struct {
	Title, Category, AgeRange, About, Quote, BackScene string
	Isbn                                               *string
	PageCount                                          int
	PriceAzn                                           string // e.g. "12.90", written to numeric as-is
	ShowQuote, ShowBarcode                             bool
	CoverImageID                                       uuid.UUID
	BackCoverImageID                                   *uuid.UUID
	Authors                                            []authorDTO
	StoreLinks                                         []storeLinkDTO
}

// invalidBook is a 400 with an Azerbaijani message.
type invalidBook struct{ msg string }

func (e invalidBook) Error() string { return e.msg }

func invalid(format string, a ...any) error { return invalidBook{fmt.Sprintf(format, a...)} }

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// utf16Len counts like .NET's string.Length, so length limits match exactly.
func utf16Len(s string) int { return len(utf16.Encode([]rune(s))) }

func required(value *string, label string, max int) (string, error) {
	v := strings.TrimSpace(str(value))
	if v == "" {
		return "", invalid("%s tələb olunur.", label)
	}
	if utf16Len(v) > max {
		return "", invalid("%s ən çox %d simvol ola bilər.", label, max)
	}
	return v, nil
}

func optional(value *string, max int) (string, error) {
	v := strings.TrimSpace(str(value))
	if utf16Len(v) > max {
		return "", invalid("Mətn ən çox %d simvol ola bilər.", max)
	}
	return v, nil
}

// validate checks the input in the same order, with the same messages, as
// BookCatalog.ApplyAsync in the .NET backend. imagesExist reports which of
// the given image ids exist.
func validate(in bookInput, imagesExist func([]uuid.UUID) (map[uuid.UUID]bool, error)) (*bookFields, error) {
	title, err := required(in.Title, "Kitabın adı", 200)
	if err != nil {
		return nil, err
	}
	if in.CoverImageID == nil {
		return nil, invalid("Üz qabığı şəkli tələb olunur.")
	}
	if in.PageCount <= 0 || in.PageCount > 10000 {
		return nil, invalid("Səhifə sayı müsbət olmalıdır.")
	}
	price, ok := parsePrice(in.PriceAzn)
	if !ok || price.Sign() < 0 || price.Cmp(big.NewRat(100000, 1)) > 0 {
		return nil, invalid("Qiymət mənfi ola bilməz.")
	}
	scene := strings.TrimSpace(str(in.BackScene))
	if !slices.Contains(scenes, scene) {
		return nil, invalid("Arxa üz mövzusu bunlardan biri olmalıdır: %s.", strings.Join(scenes, ", "))
	}

	// Authors: rows left completely empty in the form are ignored.
	type authorIn = struct {
		Name         *string    `json:"name"`
		Bio          *string    `json:"bio"`
		Gender       *string    `json:"gender"`
		PhotoImageID *uuid.UUID `json:"photoImageId"`
	}
	var authorInputs []authorIn
	for _, a := range in.Authors {
		if strings.TrimSpace(str(a.Name)) != "" || strings.TrimSpace(str(a.Bio)) != "" || a.PhotoImageID != nil {
			authorInputs = append(authorInputs, a)
		}
	}
	if len(authorInputs) == 0 {
		return nil, invalid("Ən azı bir müəllif əlavə edin.")
	}
	if len(authorInputs) > maxAuthors {
		return nil, invalid("Ən çox %d müəllif əlavə etmək olar.", maxAuthors)
	}
	authors := make([]authorDTO, 0, len(authorInputs))
	for i, a := range authorInputs {
		label := "Müəllifin"
		if len(authorInputs) > 1 {
			label = fmt.Sprintf("%d-ci müəllifin", i+1)
		}
		name, err := required(a.Name, label+" adı", 120)
		if err != nil {
			return nil, err
		}
		gender := strings.TrimSpace(str(a.Gender))
		if !slices.Contains(genders, gender) {
			return nil, invalid("%s cinsi 'male' və ya 'female' olmalıdır.", label)
		}
		bio, err := optional(a.Bio, 1000)
		if err != nil {
			return nil, err
		}
		authors = append(authors, authorDTO{Name: name, Bio: bio, Gender: gender, PhotoImageID: a.PhotoImageID})
	}

	// Store links: rows with neither a name nor a URL are ignored.
	var links []storeLinkDTO
	count := 0
	for _, l := range in.StoreLinks {
		if strings.TrimSpace(str(l.Name)) != "" || strings.TrimSpace(str(l.URL)) != "" {
			count++
		}
	}
	if count > maxStoreLinks {
		return nil, invalid("Ən çox %d satış yeri əlavə etmək olar.", maxStoreLinks)
	}
	for _, l := range in.StoreLinks {
		if strings.TrimSpace(str(l.Name)) == "" && strings.TrimSpace(str(l.URL)) == "" {
			continue
		}
		name, err := required(l.Name, "Satış yerinin adı", 80)
		if err != nil {
			return nil, err
		}
		link := strings.TrimSpace(str(l.URL))
		if !validHTTPURL(link) {
			return nil, invalid("'%s' üçün link http:// və ya https:// ilə başlamalıdır.", name)
		}
		links = append(links, storeLinkDTO{Name: name, URL: link})
	}

	// Every referenced image must exist.
	ids := []uuid.UUID{*in.CoverImageID}
	if in.BackCoverImageID != nil {
		ids = append(ids, *in.BackCoverImageID)
	}
	for _, a := range authors {
		if a.PhotoImageID != nil {
			ids = append(ids, *a.PhotoImageID)
		}
	}
	ids = uniq(ids)
	found, err := imagesExist(ids)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if !found[id] {
			return nil, invalid("Şəkil '%s' tapılmadı.", id)
		}
	}

	f := &bookFields{
		Title: title, BackScene: scene, PageCount: in.PageCount,
		PriceAzn:     roundCents(price),
		ShowQuote:    in.ShowQuote == nil || *in.ShowQuote,
		ShowBarcode:  in.ShowBarcode == nil || *in.ShowBarcode,
		CoverImageID: *in.CoverImageID, BackCoverImageID: in.BackCoverImageID,
		Authors: authors, StoreLinks: links,
	}
	for _, field := range []struct {
		dst *string
		src *string
		max int
	}{{&f.Category, in.Category, 60}, {&f.AgeRange, in.AgeRange, 30}, {&f.About, in.About, 2000}, {&f.Quote, in.Quote, 300}} {
		if *field.dst, err = optional(field.src, field.max); err != nil {
			return nil, err
		}
	}
	if strings.TrimSpace(str(in.Isbn)) != "" {
		isbn, err := optional(in.Isbn, 20)
		if err != nil {
			return nil, err
		}
		f.Isbn = &isbn
	}
	return f, nil
}

func validHTTPURL(s string) bool {
	if s == "" || utf16Len(s) > 500 {
		return false
	}
	u, err := url.Parse(s)
	return err == nil && u.IsAbs() && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https")
}

// parsePrice reads the JSON number exactly (no float rounding). A missing
// price is 0, as .NET's default(decimal) was.
func parsePrice(n json.Number) (*big.Rat, bool) {
	if n == "" {
		return new(big.Rat), true
	}
	return new(big.Rat).SetString(string(n))
}

// roundCents rounds to 2 decimals half-to-even — exactly what .NET's
// decimal.Round(x, 2) does (9.995 -> "10.00", 2.675 -> "2.68").
func roundCents(r *big.Rat) string {
	scaled := new(big.Rat).Mul(r, big.NewRat(100, 1))
	num, den := scaled.Num(), scaled.Denom()
	q, rem := new(big.Int).QuoRem(num, den, new(big.Int))
	twice := new(big.Int).Mul(new(big.Int).Abs(rem), big.NewInt(2))
	switch twice.Cmp(den) {
	case 1:
		q.Add(q, big.NewInt(int64(num.Sign())))
	case 0:
		if q.Bit(0) == 1 { // odd: round to the even neighbour
			q.Add(q, big.NewInt(int64(num.Sign())))
		}
	}
	return new(big.Rat).SetFrac(q, big.NewInt(100)).FloatString(2)
}

func uniq(ids []uuid.UUID) []uuid.UUID {
	seen := map[uuid.UUID]bool{}
	out := ids[:0]
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// detectImageType names the content type from the file's own first bytes —
// never the declared one. Only JPEG, PNG and WebP; "" for anything else.
func detectImageType(data []byte) string {
	switch {
	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF:
		return "image/jpeg"
	case len(data) >= 8 && bytes.Equal(data[:8], []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}):
		return "image/png"
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "image/webp"
	}
	return ""
}
