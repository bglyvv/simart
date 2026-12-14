# SİMART public website: fact sheet

Source of truth: the frontend code and data files as of 2026-12-14. All paths are
relative to `frontend/src/`. Azerbaijani text in quotation marks is copied exactly
from the files named. Anything not stated here should not be claimed.

Public pages (routes in `App.tsx`):

| Route | Page | File |
|---|---|---|
| `/` | Landing page (animated book arch) | `pages/LandingPage.tsx`, `pages/landing/markup.ts` |
| `/haqqinda` | About ("Haqqında") | `pages/AboutPage.tsx`, `pages/landing/aboutMarkup.ts` |
| `/elaqe` | Contact ("Əlaqə") | `pages/ContactPage.tsx`, `data/contact.json`, `lib/contactService.ts` |
| `/daxil-ol` | Panel chooser ("Daxil ol") | `pages/PanelChooserPage.tsx` |

All four are open to everyone. `/` always shows the landing page, even to a
visitor who is logged in.

---

## 1. What SİMART says about itself

### About page (`pages/landing/aboutMarkup.ts`)

- Heading: "SİMART nədir?"
- Definition (exact): "SİMART — ailələrin birlikdə kitab kəşf etdiyi, sağlam vərdişlər formalaşdırdığı və uşaqların hərtərəfli inkişafını dəstəkləyən rəqəmsal platformadır."
  - In other words, it is a digital platform where families discover books together and build healthy habits, and which supports children's all-round development.
- Three cards:
  - "Məqsədimiz" (our goal): "Uşaqlarda oxu mədəniyyətini, məsuliyyət və müsbət vərdişləri inkişaf etdirmək." This means developing a reading culture, responsibility and positive habits in children.
  - "Dəyərlərimiz" (our values): "Ailə, inkişaf, yaradıcılıq, təhlükəsizlik və etibar." (family, growth, creativity, safety, trust)
  - "Niyə SİMART?" (why SİMART): "Kitab, vərdiş və inkişafı bir platformada birləşdirir." It brings books, habits and development together on one platform.
- "Gələcək planlarımız" (future plans): "SİMART-ı daha da zənginləşdirərək, uşaqlar üçün təhsil, yaradıcılıq və sosial inkişaf imkanlarını genişləndirmək." The plan is to enrich SİMART further and widen children's opportunities in education, creativity and social development.
- Button: "SİMART-ı kəşf et". It goes to the landing page `/`.
- Hero image alt text: "Birlikdə kitab oxuyan ailə" (a family reading together).

### Landing page (`pages/landing/markup.ts`)

- Hero headline: "Hər kitab, yeni bir dünya." (Every book is a new world.)
- Sub-line: "Uşaqlar və ailələr üçün seçilmiş kitabları kəşf et." (Discover books selected for children and families.)
- The main feature is an interactive book carousel ("Seçilmiş kitablar"). It has arrows, dots and a "Kitabı kəşf et" button. Scrolling ("Aşağı sürüşdür") opens the chosen book and turns its pages. On phones you swipe ("Səhifəni çevirmək üçün sürüşdür"). "↑ Kitablara qayıt" goes back to the shelf.
- Below the carousel is the section "Bizimlə əməkdaşlıq üçün" (eyebrow "Əlaqə"), with the lead "Uşaqlar üçün daha faydalı rəqəmsal dünya qurmağa birlikdə töhfə verək." Its three cards name the kinds of partners SİMART is looking for:
  - "Nəşriyyatlar və müəlliflər": "Uşaq kitablarınızı SİMART ailələrinə təqdim edin." (publishers and authors can present their children's books to SİMART families)
  - "Brendlər və sponsorlar": "Uşaqların qazandığı XP-ni real mükafatlara çevirin." (brands and sponsors can turn the XP children earn into real rewards)
  - "Sosial layihələr": "Uşaqların qoşula biləcəyi ianə kampaniyaları başladın." (social projects can start donation campaigns that children can join)
  - Button: "YouTube kanalımız". It links to https://www.youtube.com/@Simartaz.
- This section appears only on the landing page. The About and Contact pages do not show it.

### Audience (from the texts above)

SİMART is for families: parents and children. The public texts mention reading,
healthy habits, children's development, XP that children earn and can turn into
real rewards, and donation campaigns. The landing books are aimed at ages 5 to 12
(see below). The public pages give no exact age range for the platform itself, so
don't invent one.

The panel chooser also shows that SİMART has partners, exams and teachers (section 4).
For what happens behind a login, see the dashboard fact sheets, not this one.

---

## 2. The books on the landing page (`data/landingBooks.json`)

The landing page loads its books from the backend (`GET /api/books`). Admins
manage these books, so the live list can differ from the one below. The list
below is the bundled fallback, which is shown when the API fails, returns
nothing, or takes more than 5 s. These are the five original books.

| # | Title | Author | Category | Age | Pages | Price |
|---|---|---|---|---|---|---|
| 1 | Kiçik Astronavt | Nərmin Əliyeva | Kosmos | 5 – 9 | 48 | 11,90 ₼ |
| 2 | Təbiətin Sirləri | Rəşad Məmmədov | Təbiət | 6 – 10 | 64 | 13,90 ₼ |
| 3 | Dostluğun Gücü | Aysel Qəmbərli | Dostluq | 6 – 10 | 96 | 12,90 ₼ |
| 4 | Dəniz Macərası | Tural Həsənov | Macəra | 7 – 11 | 80 | 14,50 ₼ |
| 5 | Ağıllı Kəşflər | Leyla Quliyeva | Elm | 7 – 12 | 72 | 15,90 ₼ |

Each book's "about" text and back-cover quote, copied exactly:

1. **Kiçik Astronavt**: "“Kiçik Astronavt” ulduzlara çatmaq arzusu ilə yaşayan balaca Elinin maraqlı səyahətindən bəhs edir. Hekayə cəsarəti, maraq hissini və arzuların gücünü öyrədir." Quote: "Ən böyük səyahət kiçik bir arzu ilə başlayır." Author bio: "Uşaqlar üçün elmi-fantastik hekayələr yazır. Kosmos, ulduzlar və böyük arzular haqqında kitabların müəllifidir."
2. **Təbiətin Sirləri**: "“Təbiətin Sirləri” meşənin gizli dünyasına səyahətdir. Balaca oxucular heyvanların həyatını, bitkilərin sirrini və təbiətə qayğının vacibliyini kəşf edirlər." Quote: "Təbiət ona qulaq asanlara öz sirlərini açır." Author bio: "Təbiətşünas və uşaq yazıçısı. Meşələr, heyvanlar və təbiəti qorumaq mövzusunda kitablar yazır."
3. **Dostluğun Gücü**: "“Dostluğun Gücü” — həqiqi dostluğun dəyərini, bir-birinə dəstək olmağın və çətinlikləri birlikdə dəf etməyin əhəmiyyətini göstərən maraqlı bir hekayədir." Quote: "Həqiqi dostluq — hər zaman yanındadır." Author bio: "Uşaq ədəbiyyatı sahəsində bir çox sevilən əsərin müəllifi. Dostluq, empatiya və dəyərlər mövzusunda kitablar yazır."
4. **Dəniz Macərası**: "“Dəniz Macərası” kiçik yelkənli qayıqla uzaq adalara üzən iki dostun hekayəsidir. Dalğalar, küləklər və gözlənilməz kəşflərlə dolu bir səyahət." Quote: "Üfüq həmişə yeni bir macəra vəd edir." Author bio: "Dəniz və səyahət hekayələri ilə tanınan müəllif. Kitablarında cəsarəti, komanda ruhunu və kəşf sevgisini təbliğ edir."
5. **Ağıllı Kəşflər**: "“Ağıllı Kəşflər” balaca robot Bitin köməyi ilə elmin maraqlı dünyasını kəşf edən uşaqlar haqqındadır. Hər fəsil yeni bir sual və sadə bir təcrübə ilə bitir." Quote: "Hər böyük kəşf bir sualla başlayır." Author bio: "Mühəndis və uşaq yazıçısı. Elm, texnologiya və yaradıcılığı sadə dillə uşaqlara sevdirir."

Where to buy: the fallback books list three stores, "BakuBook", "Libraff" and
"Ali & Nino". All three store links are placeholders (`"url": "#"`) and lead
nowhere. A model must not say these books can be bought at those shops, or give
any shop URL.

The book's pages (`pages/landing/bookJourney.ts`, in this order):
1. the title page;
2. one "Müəllif" page per author (an API book can have up to 4 authors);
3. "Kitab haqqında" (the description plus "Yaş:", "Səhifə:" and "Kateqoriya:");
4. "Qiymət" (the price);
5. "Haradan əldə etmək olar?" (store links; this page only appears if the book has stores);
6. "Xoş mütaliə!" (a closing page, added only when the number of pages is odd).

Uncertain: these five books, their authors and ISBN-like codes (978995241xxxx)
look like design sample content. The code does not say whether they are real
published books. Treat them as what the site shows, not as verified
bibliographic facts.

---

## 3. Contact page `/elaqe`

- Heading "Əlaqə". Subtitle: "Sualınız, təklifiniz və ya əməkdaşlıq ideyanız var? Bizimlə əlaqə saxlayın!"
- **Contact details**, under "Əlaqə məlumatları", from `data/contact.json`:
  - E-mail: **info@simart.az**
  - Address: "Bakı, Azərbaycan"
  - Hours: "B.e. – Cümə, 09:00 – 18:00" (Monday to Friday, 09:00 to 18:00)
  - **Phone: not set.** `phone` is `null` on purpose until the real number is supplied, so no phone row is shown. The model must not give out any phone number.
- **"Bizə yazın" form** (write to us):
  - Fields: "Ad və soyad", "E-poçt", "Mövzu" (a select) and "Mesajınız" (10 to 2000 characters).
  - The button reads "Mesajı göndər".
  - Topics (`lib/contactService.ts`, `FORM_TOPICS`): "Ümumi sual", "Texniki problem", "Təklif və rəy". Partnership is not one of the form's topics.
  - On success it shows "Mesajınız göndərildi!" and "Təşəkkür edirik. Ən qısa zamanda sizinlə əlaqə saxlayacağıq."
  - Sending is rate-limited (5 messages per 15 minutes per client, per the comment in `contactService.ts`). Messages are read by SİMART admins in the admin panel. Visitors do not receive an e-mail confirmation.
- **"Partnyorluq" card**: "Təhsil, kitab nəşriyyatı, texnologiya və uğurlu layihələr üçün əməkdaşlıq imkanlarını müzakirə etməkdən məmnun olarıq."
  - Its button, "Əməkdaşlıq təklifi göndərin", opens a popup titled "Əməkdaşlıq təklifi" ("Təşkilatınız və təklifiniz barədə qısa məlumat yazın.").
  - Popup fields: "Ad və soyad", "Şirkət / təşkilat", "E-poçt", "Təklifiniz". The button reads "Təklifi göndər".
  - On success it shows "Təklifiniz göndərildi!" and "Təşəkkür edirik. Komandamız təklifinizə baxıb sizinlə əlaqə saxlayacaq."
  - The popup is the only way to send a partnership proposal (topic "Əməkdaşlıq təklifi").

---

## 4. Panel chooser `/daxil-ol` ("Daxil ol")

The page is titled "Xoş gəldiniz" with the line "Davam etmək üçün panel seçin". It
offers four panels:

| Panel | Subtitle (exact) | Where it leads |
|---|---|---|
| "Ailə paneli" | "Valideyn və uşaq profilləri" | Not signed in: the family login `/giris`. Signed in on this device: `/usaq-elave-et` (add a child) if the family has no child yet, otherwise the family gate `/aile-qapisi`. |
| "Partnyor paneli" | "Kupon yoxlama və mükafat təklifləri" | `/partners/login`, or `/partners` if already signed in as a partner. |
| "İmtahan paneli" | "SİMART imtahanları — tam ekranda" | Uses the family login: `/giris?next=/imtahan-paneli` if not signed in, otherwise `/imtahan-paneli`. |
| "Müəllim paneli" | "İmtahanlar, viktorinalar və siniflər" | `/muellim/giris`, or `/muellim` if already signed in as a teacher. |

A link "Ana səhifəyə qayıt" goes back to `/`.

Related facts about signing in (from `pages/LoginPage.tsx` and `data/familyAuth.json`):
- The family login page `/giris` signs in with an e-mail and password ("Daxil Ol").
- New families sign up through "Hesabınız yoxdur? Qeydiyyatdan keçin", which leads to `/qeydiyyat`.
- A forgotten password goes through "Şifrəni unutmusunuz?", which leads to `/sifre-unutdum`. There, a reset link is sent by e-mail.
- Partners and teachers cannot sign up themselves. Partner accounts are created by SİMART, and teacher accounts are created by the admin.
- The admin panel is not linked from the public site.

---

## 5. Header and footer (`pages/landing/markup.ts`, `pages/landing/siteLinks.ts`)

Header (the same on `/`, `/haqqinda` and `/elaqe`):
- The SİMART logo, which links to `/`.
- Navigation ("Əsas menyu"): "Ana səhifə" (`/`), "Haqqında" (`/haqqinda`), "Əlaqə" (`/elaqe`). The current page is highlighted.
- "Daxil ol", which goes to `/daxil-ol`.
- "Oyun oyna", which goes to https://simart-game.netlify.app/ (an external game site, separate from the app).
- Below 860px width the navigation moves into a burger menu ("Menyunu aç" / "Menyunu bağla"). The header has no search.

Footer: the SİMART logo and "© 2026 SİMART. Bütün hüquqlar qorunur."

---

## 6. Visitor questions and answers (Azerbaijani)

1. **S: SİMART nədir?**
   C: SİMART ailələrin birlikdə kitab kəşf etdiyi, sağlam vərdişlər formalaşdırdığı və uşaqların hərtərəfli inkişafını dəstəkləyən rəqəmsal platformadır.
2. **S: SİMART kimin üçündür?**
   C: Ailələr üçün, yəni valideynlər və uşaqlar üçün. Bundan əlavə, partnyorlar və müəllimlər üçün ayrıca panellər var.
3. **S: SİMART-ın məqsədi nədir?**
   C: Uşaqlarda oxu mədəniyyətini, məsuliyyət və müsbət vərdişləri inkişaf etdirmək.
4. **S: Sizinlə necə əlaqə saxlaya bilərəm?**
   C: info@simart.az ünvanına yaza bilərsiniz. Saytdakı "Əlaqə" səhifəsində (/elaqe) "Bizə yazın" formasından da istifadə edə bilərsiniz. İş saatlarımız: B.e. – Cümə, 09:00 – 18:00.
5. **S: Telefon nömrəniz var?**
   C: Hazırda saytda telefon nömrəsi göstərilmir. Bizə info@simart.az ünvanına və ya "Əlaqə" səhifəsindəki forma ilə yaza bilərsiniz.
6. **S: Haradasınız?**
   C: Bakı, Azərbaycan.
7. **S: Necə daxil olum?**
   C: Saytın yuxarısındakı "Daxil ol" düyməsini basın və paneli seçin: Ailə, Partnyor, İmtahan və ya Müəllim paneli. Ailələr e-poçt və şifrə ilə daxil olurlar.
8. **S: Hesabım yoxdur, necə qeydiyyatdan keçim?**
   C: "Daxil ol" → "Ailə paneli" seçin. Giriş səhifəsində "Hesabınız yoxdur? Qeydiyyatdan keçin" düyməsini basın.
9. **S: Şifrəmi unutmuşam.**
   C: Giriş səhifəsində "Şifrəni unutmusunuz?" düyməsini basın və e-poçtunuzu yazın. Şifrəni sıfırlamaq üçün link e-poçtunuza göndəriləcək.
10. **S: Sizinlə əməkdaşlıq etmək istəyirəm.**
    C: "Əlaqə" səhifəsindəki "Partnyorluq" bölməsində "Əməkdaşlıq təklifi göndərin" düyməsini basın. Adınızı, şirkət və ya təşkilatınızı, e-poçtunuzu və təklifinizi yazın. Nəşriyyatlar, müəlliflər, brendlər, sponsorlar və sosial layihələr üçün əməkdaşlıq imkanları var.
11. **S: Müəllim kimi necə qeydiyyatdan keçə bilərəm?**
    C: Müəllim hesabları özünüz tərəfindən yaradılmır, onları SİMART administratoru yaradır. Hesabınız varsa, "Daxil ol" → "Müəllim paneli" seçin. Hesab üçün "Əlaqə" səhifəsindən bizə yazın.
12. **S: Saytda hansı kitablar var?**
    C: Ana səhifədə uşaqlar və ailələr üçün seçilmiş kitablar göstərilir, siyahı yenilənə bilər. Məsələn, "Kiçik Astronavt", "Təbiətin Sirləri", "Dostluğun Gücü", "Dəniz Macərası" və "Ağıllı Kəşflər". Hər kitabın müəllifi, təsviri, yaş qrupu, səhifə sayı və qiyməti kitabın içində göstərilir.
13. **S: YouTube kanalınız var?**
    C: Bəli: https://www.youtube.com/@Simartaz

Notes on the answers:
- Answer 11: the "write to us via the contact page" route for teachers is reasonable advice, but no page explicitly says it.
- Answer 12: the live list can differ from the bundled five.
