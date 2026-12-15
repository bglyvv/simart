# SİMART fact sheet: QR vouchers, the partner panel, and reward proposals

Source of truth: the code as of 2026-12-14. Backend: `backend/internal/partners/partners.go`
(vouchers lookup/fulfil, reward proposals), `backend/internal/family/economy.go` (where vouchers
are issued), `backend/internal/identity/handlers_admin.go` (partner login). Frontend:
`frontend/src/components/ui/VoucherQrModal.tsx`, `frontend/src/pages/LeaguesPage.tsx`,
`frontend/src/pages/WalletPage.tsx`, `frontend/src/pages/SettingsPage.tsx`,
`frontend/src/pages/PartnerLoginPage.tsx`, `frontend/src/pages/PartnerDashboardPage.tsx`,
`frontend/src/pages/AdminRewardProposalsPage.tsx`, `frontend/src/lib/partnerService.ts`,
`frontend/src/data/partnerAuth.json`.

Terms: a "partner" (Azerbaijani UI: "Tərəfdaş" or "Partnyor") is a business or sponsor behind a
reward or a donation campaign. A "voucher" (UI: "Tərəfdaş Kodu", also "kupon") is the code a
child gets after a redeem or donation that is tied to a partner.

---

## 1. QR vouchers: the child's and parent's side

### Who and where
- **Child**, on the Leagues page `/liqalar`, section "Mükafat Mağazası" (reward store), and on the
  Wallet page `/cüzdan`, donation campaigns (button "{N} XP İanə Et").
- **Parent**, on the PIN-protected "Tənzimləmələr" page `/tənzimləmələr`, card "Mükafat Təsdiqləri".
- Only for a child whose family has a real backend account (the page's backend mode). A local-only
  child (no account) never gets a voucher.

### When a voucher appears
- **Reward redeem** (`/liqalar`): the child clicks "Xalları Dəyiş →" on an affordable reward. A
  modal "Mükafatı Dəyiş" asks "<reward> üçün N XP xərclənəcək. Davam edilsin?" with "Ləğv et" and
  "Təsdiqlə". On success the toast says "<reward> üçün sorğu göndərildi — valideyn təsdiqini
  gözləyir." The XP is taken at once (reserved), and the redemption is "pending".
- **Donation** (`/cüzdan`): the child clicks "{N} XP İanə Et" on a campaign. There is no confirm
  dialog; the donation happens on that click. Toast: "<campaign> üçün <AZN> AZN ianə edildi!
  Təşəkkürlər 💜".
- A voucher is created **only if the reward or campaign is linked to a partner** (`partner_id` is
  set). Rule: `backend/internal/family/economy.go` (`redeemReward`, `donate`, `issueVoucher`). The
  voucher is written in the same database transaction as the XP spend, so there is never a
  voucher without its payment or the other way round.
- When the response contains a code, a modal titled **"Tərəfdaş Kodu"** opens
  (`VoucherQrModal.tsx`) showing a QR image and the code in large letters, with the text:
  "<title> üçün bu kodu almaq zamanı tərəfdaşa göstər — kamera ilə oxuda bilər və ya kodu əllə
  yaza bilərsən."

### What the code is
- 10 characters from the alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (no 0, O, 1 or I, so it is
  easy to read aloud). Random, unique; on a rare collision a new one is generated (up to 5 tries).
  Rule: `voucherCode`, `issueVoucher` in `backend/internal/family/economy.go`.
- The QR encodes **only the bare code**, not a web link. A phone camera app will not open anything
  useful; the partner must read it inside their own SİMART partner panel.
- A new voucher starts with status `pending`; after hand-over it becomes `fulfilled`.

### The approval gate (rewards only)
- A reward voucher can be handed over ("fulfilled") **only after a parent approves the
  redemption**. Rule: `fulfillVoucher` in `backend/internal/partners/partners.go` reads
  `reward_redemptions.status` and requires `approved`.
- The parent approves in "Tənzimləmələr", card "Mükafat Təsdiqləri" (text: "Uşağınızın mükafat
  mağazasından etdiyi sorğular — təsdiqlədikdə xal geri qaytarılmır, ləğv etdikdə xal geri
  qaytarılır."), with a check (approve) and an X (reject) button per request. Toasts: "Mükafat
  təsdiqləndi." / "Mükafat ləğv edildi, XP geri qaytarıldı." The card hides itself when nothing is
  pending.
- If the parent **rejects**, the XP is refunded, and the old voucher can never be fulfilled (it
  stays `pending`, and the partner gets the "not approved" error). The child may redeem the same
  reward again; that creates a new redemption and a new voucher code. Rule:
  `resolveRedemption`/`redeemReward` in `backend/internal/family/economy.go`.
- **Donation vouchers have no approval step**: a partner can fulfil them right away.

### Using the code at a partner
1. The child (or parent) shows the QR or reads the code to the partner.
2. The partner scans it with "Kamera ilə Oxut" or types it in their panel (see section 2).
3. For a reward, the parent must already have approved it; otherwise the partner sees "Bu sorğu
   hələ valideyn tərəfindən təsdiqlənməyib."
4. The partner presses "Təhvil Verildi"; the voucher becomes fulfilled. A code works only once.

### Reward card states on `/liqalar` (backend mode)
- "Xalları Dəyiş →" (affordable), "Valideyn Təsdiqi ilə" with a lock (not enough XP), "Təsdiq
  Gözlənilir" (pending parent approval), "Dəyişdirildi" (approved). A parent who unlocked the
  dashboard sees "Yalnız Uşaq Üçün" instead of the button (`LeaguesPage.tsx`).

### Common errors (exact text)
- Not enough XP (redeem or donate): "Kifayət qədər XP yoxdur."
- The same reward is already pending or approved: "Bu mükafat artıq dəyişdirilib və ya təsdiq
  gözləyir."
- Any other redeem failure: "Mükafat dəyişdirilə bilmədi." Any other donation failure: "İanə edilə
  bilmədi."
- Parent approving something already resolved: "Bu sorğu artıq həll edilib."

### What the app does NOT do
- It does **not keep a list of the child's voucher codes anywhere in the UI**. The code is shown
  only once, in the "Tərəfdaş Kodu" modal right after the redeem/donation. If the modal is closed,
  there is no page to see the code again (no frontend code reads vouchers for a family).
- No expiry date on vouchers; no partial use; a voucher is for one hand-over.
- The QR is not a URL; it does not open a website.
- No voucher for a local-only child, or for a reward/campaign without a partner.
- Rejecting a redemption does not delete its voucher; it just can never be fulfilled.

### Difference from older text
- The reward store's info tooltip (`frontend/src/data/leagues.json`, `note`) says the code opens
  only after a parent approves it ("Kupon kodu yalnız valideyn tərəfindən mobil tətbiqdə təsdiq
  edildikdən sonra unikal QR / promo-kod olaraq açılır."). **The code differs**: the QR is shown
  immediately after the redeem; the parent's approval gates only the partner's hand-over. There is
  also no separate mobile app.

### Questions and answers
1. **Mükafatı dəyişdikdən sonra QR kod nə vaxt çıxır?** — Dərhal, sorğu göndəriləndə "Tərəfdaş
   Kodu" pəncərəsində çıxır (əgər mükafat bir tərəfdaşa bağlıdırsa).
2. **QR kodu tərəfdaş dərhal istifadə edə bilərmi?** — Mükafat üçün yox: əvvəlcə valideyn
   "Mükafat Təsdiqləri" kartında sorğunu təsdiqləməlidir. İanə kodu isə dərhal təhvil verilə bilər.
3. **Valideyn sorğunu ləğv etsə nə olur?** — XP geri qaytarılır, köhnə kod heç vaxt təhvil
   verilə bilməz. Uşaq mükafatı yenidən dəyişə bilər və yeni kod alır.
4. **Kodu bağladım, onu yenidən harada görə bilərəm?** — Tətbiqdə kodları yenidən göstərən
   səhifə yoxdur; kod yalnız dəyişmədən/ianədən dərhal sonra bir dəfə göstərilir.
5. **Kod neçə simvoldan ibarətdir?** — 10 simvol: rəqəmlər 2–9 və böyük hərflər (0, O, 1, I yoxdur).
6. **Telefonun kamerası ilə QR-ı oxutsam sayt açılacaqmı?** — Xeyr, QR yalnız kodun özünü
   saxlayır; onu tərəfdaş öz SİMART tərəfdaş panelində oxudur.
7. **Kod bir neçə dəfə istifadə oluna bilərmi?** — Xeyr, təhvil veriləndən sonra təkrar istifadə
   olunmur ("Bu kod artıq təhvil verilib.").
8. **İanə edəndə valideyn təsdiqi lazımdırmı?** — Xeyr, ianə dərhal olur və ianə kodunun təsdiq
   mərhələsi yoxdur.
9. **Hesabı olmayan (yalnız lokal) uşaq kod alırmı?** — Xeyr, kod yalnız backend hesabı olan
   ailənin uşağına verilir.

---

## 2. The partner panel

### Who and where
- **Partners** (businesses and sponsors). Entry: `/daxil-ol` card "Partnyor paneli" (subtitle
  "Kupon yoxlama və mükafat təklifləri"), which opens `/partners/login`, or `/partners` directly if
  this device is already signed in as a partner.
- Login page `/partners/login`: title "Tərəfdaş Paneli", subtitle "Mükafat/ianə kodlarını
  təsdiqləmək üçün hesabınızla giriş edin.", fields "E-POÇT" and "ŞİFRƏ", button "Daxil Ol".
- Dashboard `/partners` (guarded by `RequirePartnerAuth`): title "Tərəfdaş Paneli", subtitle
  "Uşağın təqdim etdiyi kodu oxut və ya əllə daxil et". The header shows the partner's name and a
  "Çıxış" (log out) button.

### Partner accounts
- Partners cannot sign up; there is no partner self-registration and no admin screen to create
  partners. Six demo accounts exist, seeded by the old .NET backend (`git show ae8b65a`,
  `Program.cs`); the Go backend has no partner seed. Names: Libra Kitab Mağazası, Bambini
  Dondurma, Gənclik Parkı, ToyWorld Mağazası, PASHA Bank, Kapital Bank (emails
  `<name>@partners.simart.az`, e.g. `toyworld@partners.simart.az`).
- Links: the four rewards Libra Kitab Mağazası, Bambini Dondurma, "Genclik Parkı" (reward title
  spelled without ə), ToyWorld Mağazası belong to the partners with the same names. The donation
  campaign "Kimsəsiz Heyvanlara Sığınacaq Dəstəyi" belongs to PASHA Bank, "Meşə Salma Kampaniyası"
  to Kapital Bank. These links were set by the .NET seed on the existing database; the Go seed
  (`backend/internal/family/seed.go`) creates the catalogs on a fresh database **without** partner
  links.
- Login: `POST /api/partners/login` (identity service). The session token lasts 7 days
  (`backend/internal/platform/auth/auth.go`) and is kept on the device (`usePartnerStore`,
  localStorage key `simart-partner-state`).

### Step by step: checking and handing over a voucher
1. Sign in at `/partners/login`.
2. Either press **"Kamera ilə Oxut"** (opens the camera scanner; stop it with "Kamera Skanını
   Dayandır") or type the code in the field **"Kodu əllə daxil et"** and press **"Axtar"**. The
   typed code is trimmed and turned to upper case, so lower case works.
3. The voucher card shows: the title (reward or campaign), the child's name, an icon (gift for a
   reward, handshake for a donation), the status badge **"Gözləyir"** (pending) or **"Təhvil
   verilib"** (fulfilled), and rows "Kod", "Yaradılıb" (created), and "Təhvil tarixi" (only once
   fulfilled).
4. Press **"Təhvil Verildi"** (shown only while pending; shows "Təsdiqlənir..." while working).
   Success toast: "Təhvil təsdiqləndi." The badge turns to "Təhvil verilib" with the date.

### Rules
- A partner sees and fulfils **only its own vouchers** (those from its own rewards/campaigns).
  Another partner's code gets 403 even if typed correctly. Rule: `ownVoucher` in
  `backend/internal/partners/partners.go`.
- A reward voucher needs the parent's approval first; a donation voucher does not
  (`fulfillVoucher`, same file).
- A voucher can be fulfilled once; a second attempt (even at the same moment from two devices) is
  refused (`UPDATE ... WHERE status <> 'fulfilled'`).
- If the child's account was deactivated, the voucher is no longer found (the lookup joins only
  non-deleted children).

### Common errors (exact text)
- Login with an empty field: "E-poçt və şifrəni daxil edin."
- Login with a wrong email or password: **"Daxil olmaq mümkün olmadı."** (The page has a
  translation "E-poçt və ya şifrə yanlışdır.", but the Go backend answers a wrong login with a bare
  401 and no message, so in practice the generic text appears.)
- Unknown code: "Bu kodla heç bir qeydiyyat tapılmadı."
- Already handed over: "Bu kod artıq təhvil verilib."
- Reward not yet approved by the parent: "Bu sorğu hələ valideyn tərəfindən təsdiqlənməyib."
- Another partner's code, or an expired session: **"Kod yoxlanıla bilmədi."** (The page also has
  "Bu kod sizin hesabınıza aid deyil.", but the backend's 403 has no message text, so that line is
  never shown.)

### What the app does NOT do
- No list of all vouchers or history of hand-overs for the partner; the partner can only look up
  one code at a time.
- No undo of "Təhvil Verildi".
- No partner self-signup, password reset or account management for partners.
- The partner cannot see the parent, family, or any child data beyond the child's name and the
  voucher.
- No automatic log-out on an expired session; the lookup just fails with "Kod yoxlanıla bilmədi."

### Questions and answers
1. **Tərəfdaş panelinə necə daxil olum?** — `/daxil-ol` səhifəsində "Partnyor paneli"ni seçin
   və tərəfdaş e-poçtu və şifrəsi ilə "Daxil Ol" düyməsini basın.
2. **Tərəfdaş kimi qeydiyyatdan keçə bilərəmmi?** — Xeyr, qeydiyyat yoxdur; altı hazır demo
   tərəfdaş hesabı var.
3. **QR kamerasız kodu necə yoxlayım?** — Kodu "Kodu əllə daxil et" sahəsinə yazıb "Axtar"
   düyməsini basın.
4. **"Bu sorğu hələ valideyn tərəfindən təsdiqlənməyib" nə deməkdir?** — Bu mükafat kodudur və
   valideyn hələ "Mükafat Təsdiqləri"ndə onu təsdiqləməyib; təsdiqdən sonra yenidən cəhd edin.
5. **Başqa tərəfdaşın kodunu görə bilərəmmi?** — Xeyr, yalnız öz mükafat və kampaniyalarınızın
   kodlarını görürsünüz.
6. **"Təhvil Verildi" basdıqdan sonra geri qaytarmaq olarmı?** — Xeyr, təhvil geri alınmır.
7. **Kodu kiçik hərflə yazsam işləyəcəkmi?** — Bəli, panel kodu avtomatik böyük hərfə çevirir.
8. **Kod kartında hansı məlumatlar görünür?** — Mükafatın/kampaniyanın adı, uşağın adı, status,
   kod, yaradılma tarixi və (təhvil verilibsə) təhvil tarixi.

---

## 3. Reward proposals

A partner proposes a new reward that children can buy with XP. The admin reviews it. Statuses
(`backend/internal/partners/partners.go`):

| Status | Partner panel label | Admin label |
|---|---|---|
| `pending_admin_review` | "Admin Baxışını Gözləyir" | "Baxış Gözləyir" |
| `admin_edited_pending_partner` | "Təsdiqinizi Gözləyir" | "Tərəfdaş Təsdiqini Gözləyir" |
| `rejected_by_partner` | "Rədd Etdiniz · Admin Baxacaq" | "Tərəfdaş Rədd Etdi" |
| `approved` | "Təsdiqləndi · Yayımlandı" | "Təsdiqləndi · Yayımlandı" |
| `declined_by_admin` | "Admin Rədd Etdi" | "Rədd Edildi" |

### Partner side (on `/partners`, card "Mükafat Təklifləri")
Card text: "Kataloqa XP ilə alına bilən yeni bir mükafat təklif edin — admin baxıb qəbul edə,
dəyişə və ya rədd edə bilər."
1. Press **"Yeni Təklif"**.
2. Fill **"BAŞLIQ"** (placeholder "Mükafatın adı", required), **"TƏSVİR (OPSİONAL)"**
   (placeholder "Qısa təsvir"), **"XP DƏYƏRİ"** (default 100, 1–5000) and **"İKONA"** (one of:
   gift, books, ice-cream, ticket, star, trophy, paw, tree).
3. Press **"Göndər"** (or "Ləğv et"). Toast: "Təklif göndərildi — admin baxışını gözləyir."
4. The list shows each proposal (newest first) with its XP and status badge.
5. When the admin has edited a proposal (status "Təsdiqinizi Gözləyir"), two buttons appear:
   **"Təsdiqlə"** (accept the new terms; the reward is published at once; toast "Dəyişikliklər
   təsdiqləndi — mükafat yayımlandı.") and **"Rədd Et"** (toast "Dəyişikliklər rədd edildi."; the
   proposal goes back to the admin, it is not closed).
6. **"Tarixçə (N)"** expands the full history.

### Admin side (`/admin/proposals`, sidebar "Mükafat Təklifləri")
Page title "Mükafat Təklifləri", subtitle "Tərəfdaşların XP mükafat təklifləri". Each card shows
title, partner name, XP, description and status. Empty list: "Hələ heç bir təklif yoxdur."
- **"Qəbul Et"** (shown for "Baxış Gözləyir" and "Tərəfdaş Rədd Etdi"): publishes the proposal as
  it is, immediately, without asking the partner again. Toast: "\"<title>\" qəbul edildi və
  kataloqda yayımlandı."
- **"Düzəliş Et"** (shown for every non-final status): opens "Təklifi Düzəliş Et" with "BAŞLIQ",
  "TƏSVİR", "XP DƏYƏRİ", "İKONA", button "Dəyişiklikləri Göndər". It changes the terms and sends the
  proposal to the partner to approve or reject. Toast: "Dəyişikliklər göndərildi — tərəfdaşın
  təsdiqini gözləyir."
- **"Rədd Et"** (shown for "Baxış Gözləyir" and "Tərəfdaş Rədd Etdi"): opens "Təklifi Rədd Et":
  "<title> təklifini rədd etmək istədiyinizə əminsiniz? Bu, geri dönülməzdir.", optional "Səbəb
  (opsional)", buttons "Ləğv et" / "Rədd Et". Toast: "\"<title>\" rədd edildi." This is final.
- **"Tarixçə (N)"** shows the history.

### Publishing
- Publishing (admin accept, or partner approve of an edit) creates a new row in the reward catalog
  (`rewards`) with the proposal's title, description, XP cost and icon, the partner's name as
  sponsor, and the partner as owner. Rule: `publish` in `backend/internal/partners/partners.go`.
- Because the new reward is linked to the partner, redeeming it gives the child a QR voucher for
  that partner (section 1). It appears in the "Mükafat Mağazası" on `/liqalar`.
- Each step and its history entries are saved in one transaction.

### History
- Every step writes an event; all events are returned oldest first. Labels on the partner panel:
  "Təklif göndərildi", "Admin şərtləri dəyişdi", "Admin olduğu kimi qəbul etdi", "Admin rədd etdi",
  "Siz dəyişiklikləri təsdiqlədiniz", "Siz dəyişiklikləri rədd etdiniz", "Kataloqda yayımlandı".
  Admin page: "Tərəfdaş təklif göndərdi", "Admin şərtləri dəyişdi", "Admin olduğu kimi qəbul etdi",
  "Admin rədd etdi", "Tərəfdaş dəyişiklikləri təsdiqlədi", "Tərəfdaş dəyişiklikləri rədd etdi",
  "Kataloqda yayımlandı". Each entry has a date and time.
- An admin edit's history entry has an automatic note in English listing what changed, e.g.
  "Title: 'A' → 'B'; CostXp: 100 → 200", or "Description changed", or "No fields actually changed".
- An admin decline's note is the optional reason the admin typed.
- A publish adds two entries: the accept/approve, then "Kataloqda yayımlandı".

### Rules (all in `backend/internal/partners/partners.go`)
- Title is required; XP cost must be 1–5000 (`validate`).
- A partner sees and acts only on its own proposals (403 otherwise).
- Partner approve/reject only while the status is `admin_edited_pending_partner`.
- Admin accept only from `pending_admin_review` or `rejected_by_partner`.
- Admin edit and decline are allowed in any non-final status; `approved` and `declined_by_admin`
  are final.

### Common errors (exact text)
- Empty title: "Başlıq tələb olunur."
- XP out of range: "XP məbləği 1 ilə 5000 arasında olmalıdır." (admin edit form checks first:
  "Başlıq tələb olunur və XP 1-5000 arasında olmalıdır.")
- Action not allowed in the current status (e.g. someone else already acted):
  "Bu əməliyyat hazırkı statusda mümkün deyil."
- Other failures: "Əməliyyat uğursuz oldu."
- List failed to load: "Yüklənmədi — backend işə düşübmü?"

### What the app does NOT do
- The partner cannot edit or withdraw a submitted proposal, and cannot add a reason when
  rejecting an admin's edit (the UI sends no note, although the API accepts one).
- A partner's rejection does not close the proposal; only the admin's decline does.
- No way to unpublish, edit, or delete a published reward from these screens.
- No email or push notification on any step; both sides see changes when the page reloads.
- No upload of a picture: only the eight fixed icon names.
- The admin page has no status filter (it lists all proposals, newest first).

### Difference between UI and backend
- The backend lets the admin decline while the proposal waits for the partner
  (`admin_edited_pending_partner`), but the admin page hides "Rədd Et" (and "Qəbul Et") in that
  status; only "Düzəliş Et" is shown there.

### Questions and answers
1. **Tərəfdaş yeni mükafatı necə təklif edir?** — `/partners` panelində "Mükafat Təklifləri"
   kartında "Yeni Təklif"i basır, başlıq, təsvir, XP dəyəri və ikonanı yazıb "Göndər"i basır.
2. **XP dəyəri nə qədər ola bilər?** — 1 ilə 5000 arasında.
3. **Admin təklifi qəbul etsə tərəfdaşın yenidən təsdiqi lazımdırmı?** — Xeyr, "Qəbul Et"
   təklifi dərhal kataloqda yayımlayır.
4. **Admin təklifi dəyişsə nə olur?** — Təklif "Təsdiqinizi Gözləyir" statusu ilə tərəfdaşın
   panelinə qayıdır; tərəfdaş "Təsdiqlə" və ya "Rədd Et" seçir.
5. **Tərəfdaş adminin dəyişikliyini rədd etsə təklif bağlanırmı?** — Xeyr, yenidən adminə
   qayıdır ("Rədd Etdiniz · Admin Baxacaq"); admin qəbul edə, yenidən dəyişə və ya rədd edə bilər.
6. **Admin "Rədd Et" etsə təklifi bərpa etmək olarmı?** — Xeyr, bu son qərardır.
7. **Təklifin tarixçəsini harada görə bilərəm?** — Təklifin altındakı "Tarixçə (N)" düyməsində;
   hər addım tarix və saatla göstərilir.
8. **Yayımlanmış mükafat harada görünür?** — Uşaqların "Liqalar" səhifəsindəki "Mükafat
   Mağazası"nda; onu dəyişəndə uşaq həmin tərəfdaş üçün QR kod alır.
9. **Tərəfdaş göndərdiyi təklifi dəyişə və ya geri götürə bilərmi?** — Xeyr, bu funksiya yoxdur.
