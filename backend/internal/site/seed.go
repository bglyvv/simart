package site

import (
	"context"
	"embed"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"simart/internal/platform/db"
)

//go:embed seed/*.jpg
var seedCovers embed.FS

type seedBook struct {
	cover, title, category, age string
	pages                       int
	price                       float64
	scene, isbn                 string
	author, gender, bio         string
	about, quote                string
}

// The five books the landing page originally shipped with — the same seed the
// .NET backend has, so a fresh database never shows an empty arch.
var seedBooks = []seedBook{
	{"kicik-astronavt.jpg", "Kiçik Astronavt", "Kosmos", "5 – 9", 48, 11.90, "space", "9789952412014",
		"Nərmin Əliyeva", "female",
		"Uşaqlar üçün elmi-fantastik hekayələr yazır. Kosmos, ulduzlar və böyük arzular haqqında kitabların müəllifidir.",
		"“Kiçik Astronavt” ulduzlara çatmaq arzusu ilə yaşayan balaca Elinin maraqlı səyahətindən bəhs edir. Hekayə cəsarəti, maraq hissini və arzuların gücünü öyrədir.",
		"Ən böyük səyahət kiçik bir arzu ilə başlayır."},
	{"tebiyatin-sirleri.jpg", "Təbiətin Sirləri", "Təbiət", "6 – 10", 64, 13.90, "forest", "9789952412021",
		"Rəşad Məmmədov", "male",
		"Təbiətşünas və uşaq yazıçısı. Meşələr, heyvanlar və təbiəti qorumaq mövzusunda kitablar yazır.",
		"“Təbiətin Sirləri” meşənin gizli dünyasına səyahətdir. Balaca oxucular heyvanların həyatını, bitkilərin sirrini və təbiətə qayğının vacibliyini kəşf edirlər.",
		"Təbiət ona qulaq asanlara öz sirlərini açır."},
	{"dostlugun-gucu.jpg", "Dostluğun Gücü", "Dostluq", "6 – 10", 96, 12.90, "meadow", "9789952412038",
		"Aysel Qəmbərli", "female",
		"Uşaq ədəbiyyatı sahəsində bir çox sevilən əsərin müəllifi. Dostluq, empatiya və dəyərlər mövzusunda kitablar yazır.",
		"“Dostluğun Gücü” — həqiqi dostluğun dəyərini, bir-birinə dəstək olmağın və çətinlikləri birlikdə dəf etməyin əhəmiyyətini göstərən maraqlı bir hekayədir.",
		"Həqiqi dostluq — hər zaman yanındadır."},
	{"deniz-macerasi.jpg", "Dəniz Macərası", "Macəra", "7 – 11", 80, 14.50, "sea", "9789952412045",
		"Tural Həsənov", "male",
		"Dəniz və səyahət hekayələri ilə tanınan müəllif. Kitablarında cəsarəti, komanda ruhunu və kəşf sevgisini təbliğ edir.",
		"“Dəniz Macərası” kiçik yelkənli qayıqla uzaq adalara üzən iki dostun hekayəsidir. Dalğalar, küləklər və gözlənilməz kəşflərlə dolu bir səyahət.",
		"Üfüq həmişə yeni bir macəra vəd edir."},
	{"agilli-kesflar.jpg", "Ağıllı Kəşflər", "Elm", "7 – 12", 72, 15.90, "sunny", "9789952412052",
		"Leyla Quliyeva", "female",
		"Mühəndis və uşaq yazıçısı. Elm, texnologiya və yaradıcılığı sadə dillə uşaqlara sevdirir.",
		"“Ağıllı Kəşflər” balaca robot Bitin köməyi ilə elmin maraqlı dünyasını kəşf edən uşaqlar haqqındadır. Hər fəsil yeni bir sual və sadə bir təcrübə ilə bitir.",
		"Hər böyük kəşf bir sualla başlayır."},
}

// SeedBooks inserts the starter books only when the books table has no rows
// at all — deleted ones count, so soft-deleting every book never brings
// them back. Reports whether it seeded.
func (s *Service) SeedBooks(ctx context.Context) (bool, error) {
	var any bool
	if err := s.store.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM books)`).Scan(&any); err != nil || any {
		return false, err
	}
	err := db.InTx(ctx, s.store.pool, func(tx pgx.Tx) error {
		at := now()
		for i, b := range seedBooks {
			data, err := seedCovers.ReadFile("seed/" + b.cover)
			if err != nil {
				return err
			}
			coverID, bookID := uuid.New(), uuid.New()
			if _, err := tx.Exec(ctx,
				`INSERT INTO book_images (id, content_type, data, created_at) VALUES ($1, 'image/jpeg', $2, $3)`,
				coverID, data, at); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO books (id, title, category, age_range, page_count, price_azn, about,
				quote, isbn, show_quote, show_barcode, back_scene, sort_order, author_name, author_bio, author_gender,
				cover_image_id, created_at, updated_at, is_deleted)
				VALUES ($1,$2,$3,$4,$5,$6::numeric,$7,$8,$9,true,true,$10,$11,$12,$13,$14,$15,$16,$16,false)`,
				bookID, b.title, b.category, b.age, b.pages, priceParam(b.price), b.about, b.quote, b.isbn,
				b.scene, i+1, b.author, b.bio, b.gender, coverID, at); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`INSERT INTO book_authors (id, book_id, name, bio, gender, photo_image_id, sort_order) VALUES ($1,$2,$3,$4,$5,NULL,0)`,
				uuid.New(), bookID, b.author, b.bio, b.gender); err != nil {
				return err
			}
		}
		return nil
	})
	return err == nil, err
}
