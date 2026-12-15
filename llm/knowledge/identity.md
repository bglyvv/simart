# SİMART — Accounts, logins, PINs and passwords (identity)

Fact sheet for training an assistant that answers questions from children,
parents and teachers. Everything below comes from the code as of 2026-12-14.
Paths are relative to the repo root. Azerbaijani UI text is quoted exactly as
it appears in the frontend. Where the code and `CLAUDE.md` disagree, the code
is what is described, and the difference is noted.

Main sources:
- Backend: `backend/internal/identity/` (`service.go` routes,
  `handlers_family.go`, `handlers_admin.go`, `teachers.go`, `store.go`,
  `email.go`), `backend/internal/platform/auth/auth.go` (tokens),
  `backend/internal/platform/password/password.go` (hashing).
- Frontend: `frontend/src/pages/` (`LoginPage`, `SignupPage`, `AddChildPage`,
  `FamilyGatePage`, `SettingsPage`, `ForgotPasswordPage`, `ResetPasswordPage`,
  `TeacherLoginPage`, `TeacherPasswordPage`, `AdminTeachersPage`,
  `AdminLoginPage`, `PartnerLoginPage`, `PanelChooserPage`,
  `AdminAccountsPage`, `FamilyPage`), `frontend/src/components/ChildSwitcher.tsx`,
  `frontend/src/routes/Guards.tsx`, `frontend/src/store/useAppStore.ts`,
  `frontend/src/data/familyAuth.json`, `adminAuth.json`, `partnerAuth.json`,
  `sidebarNav.json`.

---

## 0. The account types at a glance

| Account | Who | How it is created | Login page |
|---|---|---|---|
| Family (parent) | A parent; one family account holds the parent and the children | Self-service signup at `/qeydiyyat` | `/giris` |
| Child profile | A child inside a family | Added by the parent (signup step 3 or `/usaq-elave-et`) | No own login: picked on the family gate `/aile-qapisi` |
| Teacher | A teacher (exam/quiz author, classes, messaging, lessons) | Created by the admin only | `/muellim/giris` |
| Partner | A sponsor/shop that fulfils QR vouchers | Pre-created (seeded); no signup | `/partners/login` |
| Admin | SİMART staff | Pre-created (seeded); no signup | `/admin/login` |

The public panel chooser `/daxil-ol` (`PanelChooserPage.tsx`) shows
"Xoş gəldiniz" / "Davam etmək üçün panel seçin" and four cards:
- "Ailə paneli" — "Valideyn və uşaq profilləri"
- "Partnyor paneli" — "Kupon yoxlama və mükafat təklifləri"
- "İmtahan paneli" — "SİMART imtahanları — tam ekranda"
- "Müəllim paneli" — "İmtahanlar, viktorinalar və siniflər"

and a "Ana səhifəyə qayıt" link. If the device is already signed in, a card
skips the login form: a logged-in family goes to `/aile-qapisi` (or
`/usaq-elave-et` if it has no child yet); a signed-in partner goes to
`/partners`; a signed-in teacher to `/muellim`. The İmtahan paneli uses the
family login (`/giris?next=/imtahan-paneli`).

There is no admin entry on `/daxil-ol`; the admin panel is reached only by
typing `/admin/login`.

### Tokens (all account types)
- Every login returns a signed bearer token (JWT, HS256) valid for **7 days**
  (`TokenLifetime = 7 * 24 * time.Hour`, `backend/internal/platform/auth/auth.go`),
  with 5 minutes of clock leeway.
- There is no refresh token and no server-side logout. Tokens are checked by
  signature and expiry only (`Tokens.Require` does not look at the database),
  so a token stays technically valid until it expires even after a password
  change or a deactivation. (Login itself is blocked for deactivated
  accounts; see section 10.)
- The token type is separate per account kind (family / admin / partner /
  teacher claims), so a parent token cannot be used on admin pages and vice
  versa (admin endpoints answer 403).

### Password storage
- Passwords and PINs are stored only as hashes: ASP.NET Identity v3 format,
  PBKDF2-HMAC-SHA512, 100,000 iterations, 16-byte salt
  (`backend/internal/platform/password/password.go`). The signup and login
  pages say so: "Şifrəniz və PIN-iniz şifrələnmiş (hash) şəkildə saxlanılır."
  and "Şifrəniz şifrələnmiş (hash) şəkildə saxlanılır."
- Emails are stored lower-cased and trimmed (`normalizeEmail`), so login is
  not case-sensitive for the email. Passwords are case-sensitive.

---

## 1. Family signup (`/qeydiyyat`)

**Who:** a parent creating a new family account. Reached from the login page
button "Hesabınız yoxdur? Qeydiyyatdan keçin".

**Steps** (`frontend/src/pages/SignupPage.tsx`, 4 steps):

1. "Valideyn Məlumatları" — "Addım 1/4 — sizi necə çağıraq?"
   - Field "VALİDEYNİN ADI VƏ SOYADI" (placeholder "Ad Soyad").
   - Button "Növbəti". Link back to login: "Artıq hesabınız var? Daxil olun".
2. "Hesab Təhlükəsizliyi" — "Addım 2/4 — e-poçt, şifrə və PIN təyin edin"
   - "E-POÇT ÜNVANI" (placeholder "E-poçt ünvanı")
   - "MASTER ŞİFRƏ" with hint "Min. 6 simvol"
   - "ŞİFRƏNİN TƏKRARI"
   - "VALİDEYN PANELİ ÜÇÜN PIN" with hint "4 rəqəm — Analitika panelinə daxil
     olmaq üçün istifadə olunacaq" (a PIN pad; "Yenidən daxil et" clears it)
   - Checkbox "İstifadəçi razılaşmasını və Məxfilik Siyasətini qəbul edirəm."
   - Button "Növbəti" (shows "Yaradılır..." while saving). **The account is
     created at this step** and the parent is logged in automatically.
3. "Uşaq Profili" — "Addım 3/4 — istəsəniz indi, ya da sonra əlavə edin"
   - Same child fields as section 3. Buttons "Sonra Əlavə Et" (skip) and
     "Yarat".
4. "Hazırsınız!" — "Ailə hesabınız uğurla yaradıldı" (plus " və uşaq profiliniz
   əlavə edildi" if a child was created), three feature highlights, and
   "Davam Et". Toast "Xoş gəlmisiniz!". Goes to `/aile-qapisi` if a child was
   created, otherwise to `/usaq-elave-et`.

**Rules:**
- Full name required (frontend and backend).
- Email must contain "@" (backend: `strings.Contains(body.Email, "@")`,
  `handlers_family.go`).
- Password: at least **6 characters** (frontend `SignupPage.tsx` and backend
  `handlers_family.go`). No other complexity rules.
- Password and its repeat must match (frontend only).
- Parent PIN: exactly **4 digits** (`^[0-9]{4}$`, `handlers_family.go`).
- The terms checkbox must be ticked (frontend only).
- One family account per email among active accounts (409 if taken).
- Signup creates one family with one parent. There is no way in the app to add
  a second parent to a family.

**Errors the user sees** (`SignupPage.tsx`):
| Text | Meaning |
|---|---|
| "Zəhmət olmasa adınızı daxil edin." | Name is empty (step 1). |
| "Zəhmət olmasa düzgün e-poçt ünvanı daxil edin." | Email empty or has no "@". |
| "Şifrə ən azı 6 simvoldan ibarət olmalıdır." | Password shorter than 6. |
| "Şifrələr uyğun gəlmir." | Password and repeat differ. |
| "Zəhmət olmasa 4 rəqəmli PIN daxil edin." | PIN not complete. |
| "Davam etmək üçün razılaşmanı qəbul edin." | Terms checkbox not ticked. |
| "Bu e-poçt artıq qeydiyyatdan keçib." | An active account already uses this email (backend 409). |
| "Hesab yaradıla bilmədi." | Any other failure (server down, etc.). |
| "Uşağın adını və şəhəri daxil edin." | Step 3: child name or city empty. |

Note: `familyAuth.json` still contains an unused hint "Min. 8 simvol — böyük
hərf, rəqəm və xüsusi simvol tərkibli". It is **not shown** anywhere; the real
rule is 6 characters of any kind.

---

## 2. Family login (`/giris`)

**Who:** a parent (or anyone using the family's account on a device).
`/giris` is where an unknown visitor to a family page is sent
(`RequireFamily` in `Guards.tsx`).

**Screen** (`LoginPage.tsx`, copy in `familyAuth.json`): title "Hesaba Daxil
Olun", subtitle "Valideyn e-poçtu və şifrənizi daxil edin", fields
"E-POÇT ÜNVANI" and "ŞİFRƏ", link "Şifrəni unutmusunuz?", button "Daxil Ol"
("Daxil olunur..." while working), link "Hesabınız yoxdur? Qeydiyyatdan keçin".

**What happens:**
1. Email + password are checked by `POST /api/identity/login`.
2. The family's children are loaded from the server
   (`GET /api/identity/families/{familyId}/children`), including whether each
   child has a PIN. So logging in on a new phone or browser brings the
   children back.
3. With at least one child → `/aile-qapisi` (or `/imtahan-paneli` when the
   login was opened as `/giris?next=/imtahan-paneli`). With no child → toast
   "İndi uşaq profilini əlavə edək." and `/usaq-elave-et`.

**Errors:**
| Text | Meaning |
|---|---|
| "E-poçt və şifrənizi daxil edin." | A field is empty. |
| "E-poçt və ya şifrə yanlışdır." | Wrong email or wrong password — or the account is deactivated. The server gives the same answer in all these cases on purpose. |
| "Daxil olmaq mümkün olmadı." | Any other failure (e.g. server unreachable). |

**Not done:** no "remember me" option, no social/Google login, no two-factor
login, no login with the PIN instead of the password.

---

## 3. Adding children (`/usaq-elave-et`, and signup step 3)

**Who:** the parent. Reached after signup/login with no child, from signup
step 3, or from "Ailə Üzvləri" (`/ailə-üzvləri`, parent-only menu item) via
"Yeni Ailə Üzvü Əlavə Et".

**Screen** (`AddChildPage.tsx`): "Uşaq Profilinin Əlavə Edilməsi" /
"Təhlükəsiz Avatar Seçin", a "Geri" button, then:
- Avatar grid of 12 emojis: 🐰 🌸 🐬 🐸 🦊 🐼 🐯 🐨 🦁 🐵 🐙 🦄
  (`familyAuth.json` `addChild.form.avatarOptions`). No photo upload.
- "UŞAĞIN ADI" (placeholder "Uşağın adı")
- "CİNS": "👦 Oğlan" or "👧 Qız"
- "DOĞUM TARİXİ": day / month (Azerbaijani month names) / year selects. The
  year list holds 15 years, from (current year − 2) back to (current year −
  16) (`YEARS` in `AddChildPage.tsx` / `SignupPage.tsx`).
- "ŞƏHƏR / REGİON" (placeholder "Şəhər adı")
- Button "{Ad} Üçün Profili Yarat" (or "Yaradılır..." while saving).

Success toast: "{Ad} üçün profil yaradıldı! ✨", then the family gate.

**Rules** (`addChild` in `handlers_family.go`):
- Name, avatar and city are required; gender must be boy or girl.
- Only the family's own token can add a child to that family (403 otherwise).
- **No limit** on the number of children per family in the code.
- No minimum/maximum age check on the server; the UI only offers the year
  range above. The age shown in the app is current year − birth year.
- After creation, a child's name and avatar can be changed only through a
  profile-change request (section 6) or by the admin (name and city only).
  Gender and date of birth cannot be changed by the family in the app.

**Errors:** "Uşağın adını və şəhəri daxil edin." (name or city empty);
"Uşaq profili yaradıla bilmədi." or the server's own (English) message on
failure.

**Local-only profile:** if no family account exists on the device, the page
shows "Qeyd: valideyn hesabı yaradılmayıb, amma davam edə bilərsən." and the
child is saved only on that device (not on the server).

---

## 4. The family gate and switching profiles (`/aile-qapisi`)

**Who:** everyone in the family, every time the app is opened on a
logged-in device.

**Screen** (`FamilyGatePage.tsx`): "Xoş gəldiniz" / "Davam etmək üçün profil
seçin", then one card per child — "{Ad} (Uşaq Profili)", "{yaş} yaş · Balaca
Kəşfiyyatçı" — and the parent card "{Ad} (Valideyn)", "İdarəetmə və Analitika
Paneli".

**Picking a child:**
- Child with no PIN → enters straight away to `/ana-sehife`.
- Child with a PIN (lock icon) → panel "{Ad} üçün PIN" / "Davam etmək üçün öz
  PIN-inizi daxil edin." The PIN is checked on the server.
- Entering as a child also ends any open parent session on that device.

**Picking the parent:** panel "Valideyn Keçid Qapısı" / "{Ad} hesabına daxil
olmaq üçün Master PIN daxil edin." A correct PIN shows "Valideyn girişi
təsdiqləndi." and opens `/analitika`. The parent PIN is verified on the
server (`POST /api/identity/verify-pin`).

**Errors:**
- "PIN yanlışdır, yenidən cəhd edin." — wrong PIN.
- "Serverə qoşulmaq mümkün olmadı. Yenidən cəhd edin." — network/server
  problem; the app does not let you in when it cannot check.

**Switching children inside the app:** when the family has 2+ children, the
sidebar shows a child switcher (`ChildSwitcher.tsx`). Switching to a child
who has a PIN asks for that child's PIN ("{Ad} üçün PIN" / "Davam etmək üçün
öz PIN-inizi daxil edin.") unless the parent is currently unlocked.

**Leaving:** the child's "Tənzimləmələr" has "Çıxış", which returns to the family
gate (it does not log the family out). The parent's "Tənzimləmələr" has "Valideyn
Panelindən Çıx", which locks the parent part again and returns to the gate.

**Parent-only areas:** "Analitika Paneli" (`/analitika`) and "Uşaq Mesajları"
(`/usaq-mesajlari`) need the parent PIN (`RequireParentAuth`). Menu items
"Analitika Paneli", "Ailə Üzvləri" and "Uşaq Mesajları" appear only while the
parent is unlocked (`sidebarNav.json` `parentOnly`).

**Rules:**
- No limit on wrong PIN attempts and no lockout exists in the code.
- There is no "forgot PIN" flow. The parent PIN can only be changed by
  someone who knows the current one.

**Difference from CLAUDE.md:** CLAUDE.md ("Family login", "Backend") says the
parent PIN is only checked locally and not restored on login. The current
code verifies the parent PIN on the server for any account-backed family
(`verifyPinAsync` in `useAppStore.ts`), so the PIN works on any device after
login. Also, `/tənzimləmələr` is not route-gated by the PIN as CLAUDE.md
says: it opens for everyone, but shows the parent settings only when the
parent is unlocked and the child settings otherwise.

---

## 5. Parent PIN and child PINs ("Tənzimləmələr" (Settings), `/tənzimləmələr`)

### Parent "Master PIN" (parent unlocked)
Card "Master PIN": "Valideyn Keçid Qapısı üçün PIN-i dəyişin. Dəyişiklik üçün
cari PIN-i bilmək tələb olunur." Fields "Cari PIN", "Yeni PIN",
"Yeni PIN-i təsdiqlə"; button "Yadda Saxla".

- Rules: both PINs exactly 4 digits; current PIN is re-checked on the server
  (`changePin`, `handlers_family.go`).
- Success: "PIN yeniləndi."
- Errors: "Cari PIN 4 rəqəmdən ibarət olmalıdır.", "Yeni PIN 4 rəqəmdən
  ibarət olmalıdır.", "Yeni PIN təsdiqi uyğun gəlmir.", "Cari PIN
  yanlışdır." (wrong current PIN), "PIN yenilənə bilmədi." (other failure).

### Child PINs set by the parent (parent unlocked)
Card "Uşaq PIN-ləri": "Hər uşağa öz PIN-ini təyin edin — qardaş-bacılar
bir-birinin profilinə PIN olmadan keçə bilməyəcək." Each child shows
"PIN qoyulub" or "PIN yoxdur", with "Təyin et" / "Dəyiş" and "Sil".
- New PIN: exactly 4 digits, entered twice. No current PIN needed.
- Messages: "{Ad} üçün PIN quruldu.", "{Ad} üçün PIN silindi.", errors
  "PIN 4 rəqəmdən ibarət olmalıdır.", "PIN təsdiqi uyğun gəlmir.",
  "PIN quraşdırıla bilmədi.", "PIN silinə bilmədi."
- Only children saved on the server (account-backed) appear here.

### A child's own PIN (child settings)
Card "Mənim PIN-im": "Bacı-qardaşlarınızın profilinizə keçməsinin qarşısını
almaq üçün bir PIN qoyun." (or "...qarşısını alan PIN-i dəyişin." if one is
set). Fields "Yeni PIN", "Yeni PIN-i təsdiqlə", button "Yadda Saxla".
- The child sets it directly: no parent approval and no current PIN.
- Success "PIN yeniləndi."; errors as above, or "PIN yenilənə bilmədi."
- The child cannot remove their own PIN; only the parent's "Sil" clears it.

**Rules:** child PINs are optional; a child without a PIN is open
(`verifyChildPin` returns valid). PINs are stored hashed and never shown back.

---

## 6. Profile-change requests (child asks, parent approves)

**Child side** ("Tənzimləmələr", card "Ad və Avatar", `ProfileEditSection` in
`SettingsPage.tsx`): "Dəyişiklik birbaşa tətbiq olunmur — valideyninizin
təsdiqini gözləyir." Field "Ad", the same 12-emoji avatar grid, button
"Təsdiq üçün Göndər".
- Success: "Sorğu göndərildi — valideyninizin təsdiqini gözləyir." The card
  then shows "{yeni ad} ({avatar}) — valideyn təsdiqini gözləyir."
- Errors: "Ad boş ola bilməz." (empty name); "Sorğu göndərilə bilmədi."
- Only one pending request per child at a time (server answers 409 for a
  second one, `requestProfileChange`). The form is hidden while one is
  pending.
- A child can change only the **name and avatar** this way.

**Parent side** (parent unlocked, card "Profil Dəyişiklik Sorğuları"):
"Uşağınızın təklif etdiyi ad/avatar dəyişiklikləri — təsdiqlədikdə profilə
tətbiq olunur." Each row: "{köhnə ad} → {yeni ad}", "Yeni avatar: {emoji}",
with ✓ (approve) and ✗ (reject).
- Approve: "Profil dəyişikliyi təsdiqləndi." — the new name and avatar are
  applied to the child.
- Reject: "Profil dəyişikliyi ləğv edildi." — the profile stays as it was.
- Errors: "Bu sorğu artıq həll edilib." (already resolved),
  "Əməliyyat uğursuz oldu."
- The card is hidden when nothing is pending.

**Not done:** the child is not told whether the request was approved or
rejected; once resolved, the child's card simply shows the edit form again.
A resolved request cannot be undone.

---

## 7. Forgot password and reset by email (family accounts only)

**Forgot** (`/sifre-unutdum`, `ForgotPasswordPage.tsx`; link "Şifrəni
unutmusunuz?" on `/giris`): title "Şifrəni Sıfırlayın", subtitle
"Qeydiyyatdan keçdiyiniz e-poçt ünvanını daxil edin", field "E-POÇT ÜNVANI",
button "Sıfırlama Linki Göndər" ("Göndərilir..."), link "Şifrənizi
xatırladınız? Daxil olun".
- After sending: "Göndərildi!" and "Əgər bu e-poçt qeydiyyatdan keçibsə,
  şifrəni sıfırlamaq üçün link göndərildi. Zəhmət olmasa e-poçt qutunuzu
  yoxlayın." with "Daxil Olmaya Qayıt".
- The server answers the same way whether or not the email has an account
  (`forgotPassword`, `handlers_family.go`), so the page never reveals if an
  email is registered.
- Errors: "Zəhmət olmasa düzgün e-poçt ünvanı daxil edin." (empty / no "@");
  "Sorğu göndərilə bilmədi — bir az sonra yenidən cəhd edin." (server error,
  including a failure to send the email).

**The email** (`backend/internal/identity/email.go`, sent through Resend):
subject "SİMART — Şifrənizi sıfırlayın"; it greets the parent by name, says
the link is valid for 1 hour, and says to ignore the email if they did not
ask for it. The link is `{site}/sifre-sifirla?token=...`.

**Reset** (`/sifre-sifirla`, `ResetPasswordPage.tsx`): title "Yeni Şifrə
Təyin Edin", subtitle "Hesabınız üçün yeni bir şifrə daxil edin", fields
"YENİ ŞİFRƏ" and "ŞİFRƏNİN TƏKRARI", button "Şifrəni Yenilə" ("Yenilənir...").
- Success toast: "Şifrəniz uğurla yeniləndi! İndi yeni şifrənizlə daxil ola
  bilərsiniz." then `/giris`.
- Opening the page without a token shows "Link yanlışdır" and "Bu sıfırlama
  linki yanlışdır və ya vaxtı bitib. Yenidən sıfırlama linki istəyin." with
  "Yeni Link İstə".
- Errors: "Şifrə ən azı 6 simvol olmalıdır.", "Şifrələr uyğun gəlmir.", the
  invalid-link text above (link unknown, already used or expired), or
  "Şifrə yenilənə bilmədi — bir az sonra yenidən cəhd edin."

**Rules** (`handlers_family.go`, `store.go`):
- Link lifetime: **1 hour** (`resetTokenLifetime = time.Hour`).
- Each link works **once**. Requesting several links creates several valid
  links; each expires on its own.
- New password: at least 6 characters.
- The reset changes the password only; the parent PIN is not affected.
- Only a token's hash is stored, never the link itself.
- A deactivated family's parent gets no email (the account is not found).

**Not done:** no reset for the PIN, and no email reset for teachers, partners
or admins. Changing the password does not log out other devices (tokens are
not revoked). Real delivery of these emails through Resend has never been
verified (CLAUDE.md "Forgot password ... Not yet verified: actual email
delivery"), so an assistant should not promise the email will arrive.

---

## 8. Teacher accounts

### Created by the admin (`/admin/teachers`, "Müəllimlər")
`AdminTeachersPage.tsx`: subtitle "Müəllim hesabları — imtahan və viktorina
müəllifləri". Card "Yeni müəllim" with "Ad Soyad", "E-poçt", "İlkin şifrə"
(hint "Ən azı 8 simvol") and button "Hesab yarat".
- Success: "{Ad} üçün hesab yaradıldı. Giriş: /muellim/giris". The admin
  gives the teacher the email and starting password personally; the app sends
  no email.
- Tabs "Aktiv" / "Deaktiv edilmiş". Per teacher: "Şifrəni sıfırla",
  "Deaktiv et", and on deactivated ones "Bərpa et".
- Deactivate dialog "Müəllimi deaktiv etmək?": "{Ad} daxil ola bilməyəcək.
  İmtahanları, sinifləri və nəticələr qalır; istənilən vaxt bərpa edə
  bilərsiniz." Messages "Hesab deaktiv edildi.", "Hesab yenidən aktivdir."
- Reset dialog "Şifrəni sıfırla": "{Ad} üçün yeni şifrə təyin edin və ona
  çatdırın." (placeholder "Yeni şifrə (ən azı 8 simvol)"), "Yadda saxla" /
  "Ləğv et"; success "Şifrə yeniləndi."

Server rules (`teachers.go`):
- Full name required, at most 100 characters → "Ad Soyad tələb olunur (ən çox
  100 simvol)."
- Email must contain "@", at most 200 characters → "Düzgün e-poçt daxil edin."
- Password at least **8 characters** (`minTeacherPassword = 8`) →
  "Şifrə ən azı 8 simvol olmalıdır."
- One teacher per email, deactivated ones included → "Bu e-poçtla müəllim
  artıq var." (reactivate the old account instead).

### Teacher login (`/muellim/giris`)
`TeacherLoginPage.tsx`: heading "Müəllim girişi", fields "E-POÇT" and
"ŞİFRƏ", button "Daxil ol" ("Daxil olunur..."). Success toast "Xoş
gəlmisiniz!" then `/muellim`.
- Errors: "E-poçt və şifrəni daxil edin." (empty); "E-poçt və ya şifrə
  yanlışdır." (wrong email/password, or deactivated teacher);
  "İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda yenidən cəhd edin."
  (offline); "Daxil olmaq mümkün olmadı."
- The teacher panel menu: "İmtahanlar", "Viktorinalar", "Siniflər",
  "Mesajlar", "Dərslər", "Qiymətləndirmə", "Şifrə", and "Çıxış".

### Teacher changes own password (`/muellim/sifre`, menu "Şifrə")
`TeacherPasswordPage.tsx`: title "Şifrə", subtitle "Admin verdiyi ilkin
şifrəni dəyişin"; fields "Cari şifrə", "Yeni şifrə" (hint "Ən azı 8
simvol"), "Yeni şifrə (təkrar)"; button "Şifrəni dəyiş".
- Success: "Şifrə dəyişdirildi."
- Errors: "Yeni şifrələr eyni deyil." (repeat differs), "Cari şifrə yanlışdır."
  (wrong current password), "Şifrə ən azı 8 simvol olmalıdır.", "Alınmadı."
- Changing the password is optional; the app does not force a change on
  first login.

**Not done:** no teacher signup, no teacher "forgot password" (ask the admin
to use "Şifrəni sıfırla"), teachers cannot change their own name or email.

---

## 9. Partner and admin logins

### Partner (`/partners/login`, "Tərəfdaş Paneli")
`PartnerLoginPage.tsx`: subtitle "Mükafat/ianə kodlarını təsdiqləmək üçün
hesabınızla giriş edin.", fields "E-POÇT", "ŞİFRƏ", button "Daxil Ol".
Success "Tərəfdaş girişi təsdiqləndi." then `/partners`; "Çıxış" on the
dashboard logs out.
- Errors: "E-poçt və şifrəni daxil edin."; for a wrong email/password the
  user actually sees "Daxil olmaq mümkün olmadı." (the server's 401 has no
  message body, so the page's "E-poçt və ya şifrə yanlışdır." mapping never
  matches — `partnerLogin` in `handlers_admin.go`, `lib/partnerService.ts`).
- Partner accounts are pre-created; there is no partner signup, password
  change or password reset in the app.

### Admin (`/admin/login`, "İdarəetmə Paneli")
`AdminLoginPage.tsx`: subtitle "Məzmun idarəetməsinə daxil olmaq üçün
hesabınızla giriş edin.", fields "E-POÇT", "ŞİFRƏ", button "Daxil Ol".
Success "Admin girişi təsdiqləndi." then `/admin`.
- Errors: "E-poçt və şifrəni daxil edin.", "E-poçt və ya şifrə yanlışdır.",
  "Daxil olmaq mümkün olmadı."
- **No admin signup** and no admin management screen. The admin account is
  created by the server at start-up from environment settings
  (`SeedAdmin`, `handlers_admin.go`). No admin password change/reset in the
  app.

---

## 10. Deactivated accounts

### Families (admin, `/admin/accounts`, "Hesablar")
`AdminAccountsPage.tsx`: stats "Ailələr", "Valideynlər", "Uşaqlar"; tabs for
active families and "Deaktiv edilmiş". Deactivating opens "Hesabı deaktiv
et": "{Ad} hesabı deaktiv edilsin? Valideyn(lər) daxil ola bilməyəcək və
{N} uşaq profili müvəqqəti gizlədiləcək. İstənilən vaxt "Deaktiv edilmiş"
bölməsindən bərpa edilə bilər." Messages "Hesab deaktiv edildi." and
"Hesab bərpa edildi." ("Bərpa et").

What deactivation does (`deactivateFamily`, `store.go`):
- Soft-deletes the family, its parent(s) and its children together, with one
  timestamp. Nothing is erased; reactivation restores exactly those rows.
- The parent's login then fails with the same "E-poçt və ya şifrə yanlışdır."
  as a wrong password; the app never says "your account is deactivated".
- Forgot-password sends no email for it (but still shows the generic
  "Göndərildi!" screen).
- Adding a child to it fails.
- The admin can edit a parent's full name and a child's name and city
  (`PATCH /api/admin/parents/{id}`, `/api/admin/children/{id}`); not email,
  password, avatar, gender or birth date.

### Teachers
Deactivated teachers cannot log in (same "E-poçt və ya şifrə yanlışdır.") and
cannot change their password; their exams, classes and results are kept.
Reactivation ("Bərpa et") restores the same account and password.

### Partners and admins
The app has no deactivation for partners. Admin accounts have no
deactivation screen.

---

## 11. What the app does NOT do (identity)
- No admin, partner or teacher self-signup.
- No child login with email/password: children enter through the family gate.
- No second parent per family, no family deletion by the family itself (the
  parent's "Bütün Məlumatları Sıfırla" only clears this device's saved data;
  it does not delete the server account).
- No PIN reset/"forgot PIN"; no wrong-PIN lockout.
- No email change for any account.
- No password reset by email for teachers, partners or admins.
- No two-factor login, no Google/social login.
- No server-side logout or token revocation; tokens last 7 days.
- No notification to the child about an approved/rejected profile change.

---

## 12. Sample questions and answers

1. **Q:** Şifrə ən azı neçə simvol olmalıdır?
   **A:** Valideyn (ailə) hesabı üçün ən azı 6 simvol. Müəllim hesabı üçün ən
   azı 8 simvol. Böyük hərf və ya xüsusi simvol tələb olunmur.

2. **Q:** Şifrəmi unutmuşam, nə edim?
   **A:** Giriş səhifəsində "Şifrəni unutmusunuz?" düyməsinə basın, e-poçtunuzu
   yazın və "Sıfırlama Linki Göndər"ə basın. E-poçtdakı link 1 saat etibarlıdır
   və yalnız bir dəfə işləyir.

3. **Q:** Sıfırlama linkini açanda "Link yanlışdır" yazır. Niyə?
   **A:** Linkin vaxtı (1 saat) bitib, artıq istifadə olunub və ya link
   natamamdır. "Yeni Link İstə" ilə yeni link istəyin.

4. **Q:** Valideyn PIN-ini unutmuşam. Necə bərpa edim?
   **A:** Tətbiqdə PIN-i bərpa etmək funksiyası yoxdur. PIN-i yalnız cari PIN-i
   bilərək Tənzimləmələr → "Master PIN" bölməsində dəyişmək olar.

5. **Q:** Uşağıma ayrıca PIN qoymaq olar?
   **A:** Bəli. Valideyn paneli açıq ikən Tənzimləmələr → "Uşaq PIN-ləri"
   bölməsində hər uşağa 4 rəqəmli PIN təyin edə və ya silə bilərsiniz. Uşaq da
   öz Tənzimləmələrində "Mənim PIN-im" bölməsində PIN qoya bilər.

6. **Q:** Mən (uşaq) adımı və avatarımı necə dəyişim?
   **A:** Tənzimləmələr → "Ad və Avatar" bölməsində yeni ad və avatar seçib
   "Təsdiq üçün Göndər"ə bas. Dəyişiklik valideynin təsdiqindən sonra tətbiq
   olunur. Eyni anda yalnız bir sorğu göndərmək olar.

7. **Q:** Neçə uşaq əlavə edə bilərəm?
   **A:** Kodda uşaq sayına limit yoxdur. "Ailə Üzvləri" səhifəsində "Yeni Ailə
   Üzvü Əlavə Et" ilə istənilən qədər uşaq əlavə etmək olar.

8. **Q:** Müəllim kimi necə qeydiyyatdan keçim?
   **A:** Müəllimlər özləri qeydiyyatdan keçmir. Hesabı admin yaradır və sizə
   e-poçt ilə ilkin şifrəni çatdırır. Sonra /muellim/giris səhifəsindən daxil
   olub "Şifrə" bölməsində şifrəni dəyişə bilərsiniz.

9. **Q:** Müəllim şifrəmi unutmuşam.
   **A:** Müəllimlər üçün e-poçtla sıfırlama yoxdur. Admindən xahiş edin —
   admin "Şifrəni sıfırla" ilə sizə yeni şifrə təyin edə bilər.

10. **Q:** Düzgün şifrəni yazıram, amma "E-poçt və ya şifrə yanlışdır" çıxır.
    **A:** E-poçtu və şifrəni yoxlayın (şifrədə böyük-kiçik hərf fərqlidir).
    Hesab admin tərəfindən deaktiv edilibsə də eyni mesaj çıxır; bu halda
    SİMART ilə əlaqə saxlayın.

11. **Q:** Uşaq profilinə keçəndə PIN soruşur, amma uşaq PIN-i bilmir.
    **A:** Valideyn paneli ilə (Master PIN) daxil olun və Tənzimləmələr →
    "Uşaq PIN-ləri" bölməsində həmin uşağın PIN-ini "Dəyiş" və ya "Sil" edin.

12. **Q:** Yeni telefonda daxil olsam, uşaqların profilləri qalır?
    **A:** Bəli. Ailə e-poçtu və şifrəsi ilə daxil olanda serverdə saxlanılan
    uşaq profilləri avtomatik yüklənir.
