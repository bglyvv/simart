package site

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func p(s string) *string { return &s }

func allExist(ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	m := map[uuid.UUID]bool{}
	for _, id := range ids {
		m[id] = true
	}
	return m, nil
}

func validInput() bookInput {
	cover := uuid.New()
	in := bookInput{Title: p(" Kitab "), PageCount: 10, PriceAzn: "12.905", BackScene: p("meadow"), CoverImageID: &cover}
	in.Authors = append(in.Authors, struct {
		Name         *string    `json:"name"`
		Bio          *string    `json:"bio"`
		Gender       *string    `json:"gender"`
		PhotoImageID *uuid.UUID `json:"photoImageId"`
	}{Name: p("Ad Soyad"), Gender: p("female")})
	return in
}

func TestValidateHappyPath(t *testing.T) {
	f, err := validate(validInput(), allExist)
	if err != nil {
		t.Fatal(err)
	}
	if f.Title != "Kitab" || f.PriceAzn != "12.90" || !f.ShowQuote || !f.ShowBarcode || f.Isbn != nil || len(f.Authors) != 1 {
		t.Fatalf("unexpected fields %+v", f)
	}
}

func TestValidateMessages(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*bookInput)
		want   string
	}{
		{"title", func(in *bookInput) { in.Title = p("  ") }, "Kitabın adı tələb olunur."},
		{"cover", func(in *bookInput) { in.CoverImageID = nil }, "Üz qabığı şəkli tələb olunur."},
		{"pages", func(in *bookInput) { in.PageCount = 0 }, "Səhifə sayı müsbət olmalıdır."},
		{"price", func(in *bookInput) { in.PriceAzn = "-1" }, "Qiymət mənfi ola bilməz."},
		{"scene", func(in *bookInput) { in.BackScene = p("moon") }, "Arxa üz mövzusu bunlardan biri olmalıdır"},
		{"no authors", func(in *bookInput) { in.Authors = nil }, "Ən azı bir müəllif əlavə edin."},
		{"author gender", func(in *bookInput) { in.Authors[0].Gender = p("x") }, "Müəllifin cinsi"},
		{"second author name", func(in *bookInput) {
			in.Authors = append(in.Authors, in.Authors[0])
			in.Authors[1].Name, in.Authors[1].Bio = p(""), p("bio only")
		}, "2-ci müəllifin adı tələb olunur."},
		{"link url", func(in *bookInput) {
			in.StoreLinks = append(in.StoreLinks, struct {
				Name *string `json:"name"`
				URL  *string `json:"url"`
			}{Name: p("Libraff"), URL: p("ftp://x")})
		}, "'Libraff' üçün link http:// və ya https:// ilə başlamalıdır."},
		{"quote length", func(in *bookInput) { in.Quote = p(strings.Repeat("a", 301)) }, "Mətn ən çox 300 simvol ola bilər."},
	}
	for _, c := range cases {
		in := validInput()
		c.mutate(&in)
		_, err := validate(in, allExist)
		if err == nil || !strings.HasPrefix(err.Error(), c.want) {
			t.Errorf("%s: got %v, want prefix %q", c.name, err, c.want)
		}
	}
}

func TestRoundCentsLikeDotNet(t *testing.T) {
	for in, want := range map[string]string{"9.995": "10.00", "2.675": "2.68", "2.665": "2.66", "12.9": "12.90", "0": "0.00", "1.005": "1.00", "1.0051": "1.01"} {
		r, ok := parsePrice(json.Number(in))
		if !ok || roundCents(r) != want {
			t.Errorf("roundCents(%s) = %s, want %s", in, roundCents(r), want)
		}
	}
}

func TestValidateMissingImage(t *testing.T) {
	_, err := validate(validInput(), func([]uuid.UUID) (map[uuid.UUID]bool, error) { return map[uuid.UUID]bool{}, nil })
	if err == nil || !strings.HasPrefix(err.Error(), "Şəkil '") {
		t.Fatalf("got %v", err)
	}
}

func TestEmptyRowsIgnored(t *testing.T) {
	in := validInput()
	in.Authors = append(in.Authors, struct {
		Name         *string    `json:"name"`
		Bio          *string    `json:"bio"`
		Gender       *string    `json:"gender"`
		PhotoImageID *uuid.UUID `json:"photoImageId"`
	}{Name: p(" "), Gender: p("male")})
	in.StoreLinks = append(in.StoreLinks, struct {
		Name *string `json:"name"`
		URL  *string `json:"url"`
	}{Name: p(""), URL: p("")})
	f, err := validate(in, allExist)
	if err != nil || len(f.Authors) != 1 || len(f.StoreLinks) != 0 {
		t.Fatalf("err %v, authors %d, links %d", err, len(f.Authors), len(f.StoreLinks))
	}
}

func TestDetectImageType(t *testing.T) {
	cases := map[string][]byte{
		"image/jpeg": {0xFF, 0xD8, 0xFF, 0xE0},
		"image/png":  {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0},
		"image/webp": []byte("RIFF\x00\x00\x00\x00WEBPVP8 "),
		"":           []byte("<svg xmlns="),
	}
	for want, data := range cases {
		if got := detectImageType(data); got != want {
			t.Errorf("detectImageType(%q) = %q, want %q", data, got, want)
		}
	}
}

func TestValidateContact(t *testing.T) {
	ok := contactInput{FullName: p("Ad Soyad"), Email: p("a@b.az"), Topic: p("general"), Message: p("Salam, bu bir mesajdır.")}
	if _, err := validateContact(ok); err != nil {
		t.Fatal(err)
	}
	bad := ok
	bad.Email = p("not-an-email")
	if _, err := validateContact(bad); err == nil || err.Error() != "Düzgün e-poçt ünvanı daxil edin." {
		t.Errorf("email: %v", err)
	}
	bad = ok
	bad.Topic = p("spam")
	if _, err := validateContact(bad); err == nil || err.Error() != "Mövzunu seçin." {
		t.Errorf("topic: %v", err)
	}
	if !isHoneypot(contactInput{Website: p("http://bot")}) {
		t.Error("honeypot not detected")
	}
}
