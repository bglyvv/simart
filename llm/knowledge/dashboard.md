# SİMART: logged-in screens and navigation (UI fact sheet)

Source: the frontend code in `frontend/src/` as of 2026-12-14. Every quoted
Azerbaijani label is copied from the file named next to it. Paths below are
relative to `frontend/src/`. Routes are the real browser paths.

Marked **[MOCK]** = sample or static data, not real account data.
Marked **[LOCAL]** = kept only in this browser/device, not on the server.

"Backend child" means a child profile created through a real family account
(it has a server id). A child added without a parent account ("local-only")
works from device data only; several pages then show sample data (noted below).

---

## 1. Entry points and personas

`/daxil-ol` (`pages/PanelChooserPage.tsx`) shows "Xoş gəldiniz" / "Davam etmək
üçün panel seçin" and four cards:

| Card title | Subtitle | Goes to |
|---|---|---|
| "Ailə paneli" | "Valideyn və uşaq profilləri" | `/giris`; if this device is already logged in: `/aile-qapisi` (or `/usaq-elave-et` if no child yet) |
| "Partnyor paneli" | "Kupon yoxlama və mükafat təklifləri" | `/partners/login`, or `/partners` if already signed in |
| "İmtahan paneli" | "SİMART imtahanları — tam ekranda" | `/imtahan-paneli` (family login first: `/giris?next=/imtahan-paneli`) |
| "Müəllim paneli" | "İmtahanlar, viktorinalar və siniflər" | `/muellim/giris`, or `/muellim` if already signed in |

The admin panel is not linked anywhere; it is only reachable at `/admin/login`.
The quiz player (`/quiz`) needs no account.

Unknown paths: a logged-in family is sent into the app (`/aile-qapisi`), anyone
else sees the public landing page (`routes/Guards.tsx` `RootRedirect`).

---

## 2. Family auth pages

### `/giris`: login (`pages/LoginPage.tsx`, text in `data/familyAuth.json`)
- Heading "Hesaba Daxil Olun", subtitle "Valideyn e-poçtu və şifrənizi daxil edin".
- Fields "E-POÇT ÜNVANI", "ŞİFRƏ" (eye icon shows/hides the password).
- Link "Şifrəni unutmusunuz?" → `/sifre-unutdum`.
- Button "Daxil Ol" (while sending: "Daxil olunur...").
- Link "Hesabınız yoxdur? Qeydiyyatdan keçin" → `/qeydiyyat`.
- Wrong login shows "E-poçt və ya şifrə yanlışdır."
- On success: toast "Xoş gəldiniz, <name>!". The family's children are restored
  from the server; with children → `/aile-qapisi` (or the `?next=` page), with no
  child → `/usaq-elave-et` ("İndi uşaq profilini əlavə edək.").
- Only the parent logs in with email + password. Children have no separate login.

### `/qeydiyyat`: signup (`pages/SignupPage.tsx`)
- Step 1 "Ailə Hesabının Yaradılması" ("Addım 1/2"): "Valideyn Məlumatları"
  ("VALİDEYNİN ADI VƏ SOYADI"), "Hesab Təhlükəsizliyi" ("E-POÇT ÜNVANI",
  "MASTER ŞİFRƏ", "ŞİFRƏNİN TƏKRARI"), and "VALİDEYN PANELİ ÜÇÜN PIN" (4 digits,
  "Analitika panelinə daxil olmaq üçün istifadə olunacaq"), plus the terms
  checkbox. Password at least 6 characters (validation message).
- Step 2 "Uşaq Profili": avatar, "UŞAĞIN ADI", "CİNS" ("👦 Oğlan" / "👧 Qız"),
  "DOĞUM TARİXİ", "ŞƏHƏR / REGİON". Buttons "Sonra Əlavə Et" (skip) and "Yarat".
- Step 3 "Hazırsınız!" → "Davam Et" → `/aile-qapisi` (or `/usaq-elave-et` if the
  child was skipped).
- Avatar choices (`data/familyAuth.json`): 🐰 🌸 🐬 🐸 🦊 🐼 🐯 🐨 🦁 🐵 🐙 🦄.

### `/usaq-elave-et`: add a child (`pages/AddChildPage.tsx`)
- Same child fields as signup step 2; button "<Ad> Üçün Profili Yarat".
- With a family account the child is saved on the server; without one the page
  says "Qeyd: valideyn hesabı yaradılmayıb, amma davam edə bilərsən." and the
  child stays local-only.
- After saving: toast "<Ad> üçün profil yaradıldı! ✨" → `/aile-qapisi`.
- Also reachable from "Ailə Üzvləri" → "Yeni Ailə Üzvü Əlavə Et".

### Password reset
- `/sifre-unutdum` ("Şifrəni Sıfırlayın"): email field, button "Sıfırlama Linki
  Göndər". It always shows the same success text ("Əgər bu e-poçt
  qeydiyyatdan keçibsə, ... link göndərildi.").
- `/sifre-sifirla?token=...`: "YENİ ŞİFRƏ", "ŞİFRƏNİN TƏKRARI". A missing or bad
  link shows "Link yanlışdır" with "Yeni Link İstə".
- This is only for the parent's account password, not for PINs.

---

## 3. The family gate `/aile-qapisi` (`pages/FamilyGatePage.tsx`)

The profile picker shown after login: "Xoş gəldiniz" / "Davam etmək üçün profil seçin".
- One card per child: "<Ad> (Uşaq Profili)", "<yaş> yaş · Balaca Kəşfiyyatçı".
  A lock icon means that child has their own PIN.
- A parent card: "<Ad> (Valideyn)", "İdarəetmə və Analitika Paneli" (lock icon).
- **Child card:** opens the app as that child at `/ana-sehife`. If the child has
  a PIN, a panel "<Ad> üçün PIN" asks for it first ("Davam etmək üçün öz
  PIN-inizi daxil edin.").
- **Parent card:** opens "Valideyn Keçid Qapısı", which asks for the 4-digit
  "Master PIN". Correct → toast "Valideyn girişi təsdiqləndi." → `/analitika`.
  Wrong → "PIN yanlışdır, yenidən cəhd edin."
- Entering as a child always switches parent mode off.

**Parent mode vs child mode.** One family login serves everyone on the device.
"Parent mode" (`authedAsParent`) is switched on only by the Master PIN on this
gate. It changes the menu, hides the theme button, and shows parent-only cards.

---

## 4. Family app layout (`components/AppShell.tsx`)

Every family page has: the sidebar (desktop) or bottom bar + drawer (phone), the
live-lesson banner, and the theme button (children only).

### Sidebar menu (`data/sidebarNav.json`, filtered in `components/Sidebar.tsx`)

| Label | Route | Who sees it |
|---|---|---|
| "Ana Səhifə" | `/ana-sehife` | everyone |
| "Analitika Paneli" | `/analitika` | parent only |
| "Ailə Üzvləri" | `/ailə-üzvləri` | parent only |
| "Vərdişlər" | `/vərdişlər` | everyone |
| "Videolar" | `/animasiya` | everyone |
| "Oyunlar" | `/oyunlar` | child only |
| "İmtahanlar" | `/imtahanlar` | child only |
| "Mesajlar" | `/mesajlar` | child only (red unread-count badge) |
| "Dərslər" | `/dersler` | child only |
| "Uşaq Mesajları" | `/usaq-mesajlari` | parent only |
| "Sosial" | `/sosial` | everyone |
| "Liqalar" | `/liqalar` | everyone |
| "Məqsədlər" | `/məqsədlər` | everyone |
| "Cüzdan" | `/cüzdan` | everyone |
| "Bildirişlər" | `/bildirişlər` | everyone |
| "Tənzimləmələr" | `/tənzimləmələr` | everyone (content differs, see §8) |

Hidden items are not shown at all (not greyed out). Route guards:
- `/analitika` and `/usaq-mesajlari` need parent mode; without it they redirect to `/aile-qapisi`.
- The other family routes only need a logged-in family with at least one child.
- `/animasiya` also redirects to `/focus-mode` while a focus lock is active.

Bottom of the sidebar:
- Child mode, or a single-child family: a profile card with avatar, name and
  "<XP> XP · Aktiv Profil".
- Parent mode with 2+ children: the **child switcher** instead (see §5).

### Phone vs desktop
- The sidebar is shown from 768px wide (`md`). Below that:
  - a fixed bottom bar (`components/BottomNav.tsx`) with "Ana Səhifə",
    "Vərdişlər", "Animasiya", "Oyunlar" and "Daha";
  - "Daha" (and the ☰ button in a page header, "Menyunu aç") opens the full
    menu as a slide-over drawer from the left.
- The bottom bar shows "Animasiya" and "Oyunlar" to every persona, but the
  sidebar calls the same video page "Videolar" and hides "Oyunlar" from parents.
- The theme button sits a little higher on phones, above the bottom bar.
- Messages: on phones only one pane shows at a time (list, or the open chat
  with a "Geri" back arrow).
- The admin and teacher panels also use a slide-over drawer on phones.

### Page header (`components/Topbar.tsx`)
Most child pages show some of these on the right:
- an XP pill ("⭐ 1.250 XP");
- a bell button ("Bildirişlər"), with a red dot when there are unseen entries;
- a gear button → `/tənzimləmələr`;
- a round initials avatar.

**[MOCK]** On several pages the avatar shows the fixed initials "KB"
(`AvatarButton` default) instead of the child's initials.

---

## 5. Switching child / parent, multiple children, logout

- **Child → parent:** go to `/aile-qapisi` (child "Tənzimləmələr" → "Hesab" →
  "Çıxış"), pick the parent card, enter the Master PIN.
- **Parent → child:** "Tənzimləmələr" → "Hesab" → "Valideyn Panelindən Çıx", or the
  exit icon ("Çıxış") on `/analitika`. Both turn parent mode off and open
  `/aile-qapisi`; then pick a child.
- **Switching between children:**
  - On the gate: pick another child card (that child's PIN if set).
  - In parent mode with 2+ children: the switcher dropdown at the bottom of the
    sidebar (`components/ChildSwitcher.tsx`). It changes which child the pages
    show; it opens upward.
  - "Ailə Üzvləri" → a child → "Bu Profilə Keç".
  - A child session has no switcher in the sidebar.
- **Child PINs:** a parent sets them in "Tənzimləmələr" → "Uşaq PIN-ləri". A child can set their own in "Tənzimləmələr" → "Mənim PIN-im". With
  a PIN, siblings must type it to open that profile from the gate, the switcher
  or the exam panel.
- **Logging out of the family account:** there is no plain "log out of account"
  button in the family app. Options:
  - "Valideyn Panelindən Çıx" and the child "Çıxış" only return to the profile
    gate; they keep the device logged in.
  - "Bütün Məlumatları Sıfırla" (parent "Tənzimləmələr", red, with a confirm dialog
    "Bütün ailə məlumatını və tərəqqini silmək istədiyinizə əminsiniz?") clears
    the family from this device and opens `/qeydiyyat`.
  - Uncertain: whether the reset also deletes anything on the server. The code
    only clears local state.
- **Master PIN default:** a brand-new local store starts with PIN "1234"; a real
  account's PIN is the one chosen at signup (checked by the server).

---

## 6. Child pages

### `/ana-sehife`: Home (`pages/HomePage.tsx`)
- Header "Salam, <Ad>! 👋" / "Bugün nə etmək istəyirsən?" and an XP pill.
- Card "Bugünkü Vərdişlər": "N / M tamamlandı", a progress bar, and button
  "Tapşırıqlara bax" → `/vərdişlər`.
- Streak card: "<N> gün", "Ardıcıl seriya — davam et!".
- "Sürətli Keçidlər": tiles Vərdişlər, Animasiya, Oyunlar, Sosial, Liqalar, Cüzdan.
- **[MOCK/LOCAL]** The "Bugünkü Vərdişlər" count is computed from the static
  `data/habits.json` list and local ticks, not the server's habits. The streak
  number is a local field that starts at 7 for a new profile, so it can differ
  from the real streak on `/vərdişlər`.

### `/vərdişlər`: Habits (`pages/HabitsPage.tsx`)
- Header "Gündəlik Vərdişlər" / "<Ad> üçün bugünkü tapşırıq matrisi".
- Illustrated theme only: a banner "Gündəlik Vərdişlər" / "<Ad> üçün bugünkü
  tapşırıq matrisini tamamla!".
- "Bugünkü Tərəqqi" card (N / M).
- Four stat tiles: "Ümumi xal", "Aktiv vərdiş", "Tamamlanan", "Ardıcıl seriya".
- One card per category with "N / M tamamlandı". Each task row shows "+N XP";
  tapping it ticks or unticks the task.
- Tasks a parent created are tagged "Ailənizin fərdi vərdişi".
- Right column:
  - "Həftəlik Seriya" with a "🔥 N GÜN" badge and 7 day circles (B.e, Ç.a, Ç,
    C.a, C, Ş, B);
  - an XP card "Növbəti: <threshold> XP";
  - "Bugünkü Xülasə" → "Bugünkü ekran vaxtı" (for example "1s 5dq").
- Completing a task shows a floating "+N XP" and a toast ("… tamamlandı! +N XP",
  plus "(N günlük seriya bonusu!)" when a streak bonus applies).
- **Parent mode, backend family:** a "Yeni Vərdiş" button opens a form with
  "KATEQORİYA", "BAŞLIQ", "QEYD (OPSİONAL)", "XP (maks. 10)", "KİMƏ AİD OLSUN"
  (child chips, shown when 2+ children) and "Yarat" / "Ləğv et".
  - Limit is 5 family habits; when reached the button reads "Limitə çatdınız (5/5)".
  - **Custom habits are created on `/vərdişlər` in parent mode, not in "Tənzimləmələr".**
- **[MOCK]** A local-only child sees the static catalog from `data/habits.json`
  and a static screen-time value.

### `/animasiya`: Videos (`pages/AnimationsPage.tsx`; menu label "Videolar")
- Header "Animasiya Mərkəzi" / "Cari seriya: Animasiya — <video>".
- Player: a poster with a play button, then a custom player (YouTube branding is
  covered at the start and end).
- Under the player: the playlist name + "YouTube-da izlənilir" and the progress
  status: "İzlənilib: NN%", or "Tamamlandı" at 100%. There is no manual
  "mark as watched" button.
- Note bar: before the video starts the input says "Qeyd əlavə etmək üçün
  əvvəlcə videonu başladın". After it starts, typing a note and pressing
  "Yadda Saxla" saves it at the current minute ("Qeyd saxlanıldı.").
- "Mənim Dəqiqə Qeydlərim": this video's notes, in video order. Clicking one
  jumps to that moment. Empty: "Bu video üçün hələ qeyd yoxdur — …".
  **[LOCAL]** Notes are kept on this device only.
- "Animasiya Kitabxanası" (right column): playlists, collapsed except the one
  holding the current video, each with "N/M tamamlandı" / "N video". Click a
  playlist to open it, click a video to play it.
- A finished video gives +3 XP once (toast "… tamamlandı! +3 XP").
- **Focus lock:** after every 2nd finished video in a day the app opens
  `/focus-mode`.

### `/focus-mode`: rest screen (`pages/FocusModePage.tsx`)
- Header "<Ad> (<yaş> yaş)" / "2 Video Limitinə Çatıldı", badge "🔒 PLEYER BLOKLANDI".
- A countdown circle "Göz İstirahəti Sayğacı" and the text "Ard-arda 2 video
  izlədiyin üçün tətbiq pleyeri 15 dəqiqəlik müvəqqəti istirahət rejiminə keçdi."
- "💡 FASİLƏ ZAMANI NƏ EDƏ BİLƏRSƏN?" with three suggestions; the water one shows "+1 XP".
- While locked, a grey bar "Video Pleyer Kilidlidir (mm:ss)" is shown.
- At zero: "İstirahət tamamlandı", "🔓 AÇIQDIR", "Əla! Gözlərin istirahət etdi
  🎉", and a button "Animasiyaya Qayıt".
- During the lock, opening `/animasiya` sends the child back here.
- **[MOCK] bug:** the big title is the fixed text "Gözlərimizə istirahət verək,
  Farid! 🌿" (`data/focusMode.json`), so every child sees the sample name "Farid".
- A local-only child who opens the page with no lock gets a 1-minute demo lock.

### `/oyunlar`: Games (`pages/GamesPage.tsx`; child only in the menu)
- Header "Zəka Oyunları Mərkəzi" / "<Ad> üçün Koqnitiv İnkişaf", XP pill "🎮 N XP".
- Line: "Bugünkü tapmacalar · <date> · N/6 oynanıldı. Hər oyun gündə bir dəfə,
  sabah yeniləri gələcək." Its "i" button is "Oyunlar necə işləyir?".
- Six cards: "Memory Match", "Tangram", "Sudoku for Kids", "Puzzle Logic",
  "Rənglərin Sehri", "Söz Tapmacası".
  - Each card has a level badge ("Asan" / "Orta" / "Çətin") and a hint line.
  - One card has the "Günün oyunu" ribbon.
  - Buttons: "Oynamağa Başla ▶", "Davam et ▶" for a started game (the card shows
    "Başlanıb, vaxt gedir: m:ss"), or the green note "Bu gün oynanıldı" with
    "Bugünkü nəticə: N% · ⏱ m:ss · sabah yeni tapşırıq".
- "🏅 Bu Həftəki Nailiyyətlər":
  - four stats: "Son 7 gündə oynanıldı", "Orta uğur nisbəti", "Ardıcıl oyun
    seriyası", "Oyunlardan qazanılan XP";
  - a practice card "Məşq et: <skill>" with "Oyna ▶" (or "Bu həftə <skill> hələ
    yoxlanmayıb"; "Sabah yenidən" if already played);
  - the radar "Bacarıq xəritəm" ("Son 7 gün · qırıq xətt: əvvəlki həftə"), whose
    "i" button "Bal necə hesablanır?" explains the scoring.
- Game window: title "<game> · <level>", clock "· vaxt oyunu açanda başladı,
  bitirəndə dayanacaq". The result shows "Nəticə: N%", "+N XP", "Vaxt: m:ss",
  maybe "Yeni səviyyə: …", and the button "Bağla". There is no replay
  (one play per game per day).
- Closing a game halfway: toast "Vaxt getməyə davam edir. Oyuna bu gün qayıda bilərsən."

### `/imtahanlar`: Exams (`pages/ExamsPage.tsx`; child only)
- Header "İmtahanlar" / "Müəllimlərinin və SİMART-ın imtahanları".
- Shows only **class (teacher) exams**; SİMART's own exams are in the İmtahan
  paneli (§10). The subtitle still mentions SİMART.
- Groups: "Gələcək imtahanlar", "Yazılacaq imtahanlar", "Yoxlanılır",
  "Nəticələr", "Vaxtı keçənlər".
- Each card shows the class name, "N sual", the time limit "N dəq", the due date
  and a status badge ("Gələcək", "Yeni", "Davam edir", "Yoxlanılır",
  "Qiymətləndirilib", "Vaxtı keçib").
- An upcoming exam shows a live countdown in its last 24 hours.
- Empty: "Hələ imtahan yoxdur" — "Müəllimin sinif kodunu valideyn
  "Tənzimləmələr" bölməsində daxil edəndə, sinfin imtahanları burada görünəcək."
- Local-only child: "İmtahanlar qeydiyyatdan keçmiş uşaq profili üçündür. …".

### `/imtahanlar/:id`: taking an exam (`pages/ExamTakePage.tsx`)
- Intro: "N dəqiqə vaxtın var — başlayandan sonra saat işləyir", "• İmtahanı bir
  dəfə təhvil vermək olar", "• Cavabların avtomatik yadda saxlanılır — internet
  kəsilsə belə itməz", and the button "Başla".
- Before the start time: a big countdown "İmtahanın başlamasına qalıb" and
  "Vaxt çatanda imtahan avtomatik açılacaq".
- While taking it:
  - "N / M" with a progress bar and a save state ("Saxlanılır…", "Yadda
    saxlanıldı", "Cihazda saxlanılıb");
  - a timer chip that turns red in the last minute;
  - for multiple-answer questions: "Bir neçə düzgün cavab ola bilər — hamısını seç.";
  - open answers: "Cavabını bura yaz...";
  - "Əvvəlki" / numbered question dots / "Növbəti"; the last question has "Təhvil ver".
- Confirm "Təhvil vermək?" ("Təhvil verəndən sonra cavabları dəyişmək olmaz.")
  with "Geri qayıt" / "Təhvil ver".
- After submitting:
  - the score, or "Təhvil verildi" with "Müəllim açıq suallardakı cavablarını
    yoxlayandan sonra yekun bal və XP burada görünəcək.";
  - or, when results are hidden, "Bal, düzgün cavablar və XP nəticələr rəsmi
    elan olunandan sonra burada görünəcək."
- Back link "İmtahanlar".

### `/dersler` and `/ders/:id`: live lessons (`pages/LessonsPage.tsx`, `pages/LessonRoomPage.tsx`)
- `/dersler`: header "Dərslər" / "Müəllimlərinin canlı dərsləri və lövhə şəkilləri".
  - A live lesson card has a red "CANLI" badge and "Qoşul".
  - Otherwise: "İndi canlı dərs yoxdur. Müəllim dərsə başlayanda burada görünəcək."
  - "Keçirilmiş dərslər" lists past lessons with board pictures ("Böyüt" to zoom).
- Room:
  - first "Canlı dərs" with the tip "Müəllimin səsini eşitmək üçün qulaqlıq
    taxmaq tövsiyə olunur." and the button "Dərsə qoşul";
  - then the whiteboard plus the buttons "Əl qaldır" / "Əli endir", the mic
    toggle "Səssiz" / "Danışırsan" (only after the teacher allows speaking),
    and "Çıx";
  - "Müəllim sənə lövhədə yazmağa icazə verdi." appears when given the pen.
- At the end: "Dərs bitdi" — "Lövhənin şəklinə "Dərslər" bölməsindəki dərs
  tarixçəsindən baxa bilərsən." with "Dərslərə qayıt".
- If the microphone is blocked: "Mikrofona icazə verilmədi. Brauzerin ünvan
  sətrindən icazə ver."

### `/mesajlar`: child messages (`pages/MessagesPage.tsx`, `components/chat/ChatView.tsx`)
- Subtitle "Müəllimlərinlə və sinif qruplarınla yazış".
- List with search "Söhbət axtar" and the button "Yeni söhbət" (to a teacher).
  Empty: "Hələ mesaj yoxdur. Müəlliminə yazmaq üçün "Yeni söhbət" düyməsinə bas."
- Composer "Mesaj yazın" + "Göndər". Own messages show ✓ "Göndərilib", then ✓✓ once read.
- In an announcement group: "Bu qrupda yalnız müəllim yaza bilər."
- If the child is in no class: "Hələ heç bir sinfə qoşulmamısınız. Valideyniniz
  Tənzimləmələrdə sinif kodunu daxil edə bilər."

### `/sosial`: Social (`pages/SocialPage.tsx`)
- Header "Təhlükəsiz Sosial Mühit" / "İki-mərhələli təhlükəsizlik və AI
  moderasiyası ilə qorunur".
- Illustrated theme: banner "Ailə Sosial Məkanı".
- Child (backend): "Yeni Paylaşım" opens a text box "Bu gün nə etdin? (real ad
  və ya yer yazma)". There is an emoji picture choice ("Şəkilsiz" = none);
  buttons "Paylaş" / "Ləğv et".
- Posts show an anonymous handle, the badge "✓ Təsdiqləndi" or "Təsdiq
  Gözlənilir", "N Bəyənmə" (heart) and "N Şərh" (opens comments, "Şərh yaz...").
- Parent mode:
  - filter chips "Hamısı / Gözləyən / Təsdiqlənmiş" and a "Təsdiqlə" button on
    their own children's pending posts;
  - right column "Lenta Statistikası" ("Təsdiqlənmiş", "Gözləyən", "Ümumi
    Bəyənmə", "Ümumi Şərh") and "🏆 TOP 10 Lider Lövhəsi";
  - parents cannot post.
- The leaderboard is shown in parent mode only.
- **[MOCK]** A local-only child sees static sample posts and a static leaderboard.

### `/liqalar`: Leagues (`pages/LeaguesPage.tsx`)
- Header "Liqalar və Mükafatlar" / "Topladığın xalları real hədiyyələrə çevir".
- Hero:
  - "Cari Status: <tier> Liqa", the formula text "Liqa Tərəqqi Düsturu: XP =
    1000 × 2^(L−1)";
  - a badge "🔥 N GÜNLÜK SERİYA";
  - tiers "Bürünc · 1K", "Gümüş · 2K", "Qızıl · 4K", "Almaz · 8K", with a progress bar.
- "Mükafat Mağazası" (an "i" tooltip explains parent approval). Each reward card
  shows "⭐ N XP" and one button state:
  - "Xalları Dəyiş →" (affordable);
  - "Valideyn Təsdiqi ilə" (not enough XP);
  - "Təsdiq Gözlənilir" (pending);
  - "Dəyişdirildi" (done).
- Redeeming opens "Mükafatı Dəyiş" ("<reward> üçün N XP xərclənəcək. Davam
  edilsin?") → "Təsdiqlə". If the reward has a partner, a QR window "Tərəfdaş
  Kodu" appears with the code to show at the shop.
- Parent mode shows "Yalnız Uşaq Üçün" instead of the button.
- **[MOCK]** A local-only child sees the static reward list, and the badge reads
  "🔥 7 GÜNLÜK SERİYA · 2× XP AKTİVDİR" (no 2× bonus exists).

### `/məqsədlər`: Goals (`pages/GoalsPage.tsx`)
- Three stats: "Ardıcıl Gün", "Ümumi XP", "Cari Liqa".
- "Həftəlik Seriya" (backend child only).
- "Liqa Tərəqqisi" ("Növbəti: <tier> liqası — N XP").
- "🏅 Qazanılmış Nişanlar" (approved rewards, or "Hələ təsdiqlənmiş mükafat
  yoxdur.") and "TƏSDİQ GÖZLƏNİLİR" (pending rewards).

### `/cüzdan`: Wallet (`pages/WalletPage.tsx`)
- Header "Uşaq Cüzdanı" / "İkiqat girişli maliyyə cüzdanı idarəçiliyi".
- Balance card "UŞAQ CÜZDAN BALANSI" (N AZN) and the XP.
- **[MOCK]** "💰 Valideyn Şərti Cib Pulu" with "Almaz liqasına keçsən → 10 AZN
  cüzdana yüklənəcək" and a % bar is decorative only; nothing pays this
  automatically.
- Donation cards (title, sponsor) with the button "N XP İanə Et (N AZN Real Pul
  Köçürüləcək)". A donation may show a QR "Tərəfdaş Kodu".
- "Əməliyyat Tarixçəsi" (in/out rows) and "Bu Ayın Xülasəsi" ("Daxil olan",
  "İanə edilən"). The tip "Sənin vərdişlərin dünyada real yaxşılığa çevrilir!".
- Pocket money is sent by a parent from "Tənzimləmələr" ("Cib Pulu Göndər").
- **[MOCK]** A local-only child sees sample transactions from `data/wallet.json`.

### `/bildirişlər`: Notifications (`pages/NotificationsPage.tsx`)
- "Bildirişləriniz" — "Vərdişlər, mükafatlar və digər vacib yeniliklər barədə
  məlumat alın."
- **[LOCAL]** A device-only activity log, as the page says: "Bu siyahı yalnız bu
  cihazda saxlanılır — digər cihazlarla sinxronlaşmır."
- Entry types: habit completed, reward requested, reward approved or rejected,
  pocket money sent.
- Unseen entries have a dot ("Oxunmamış"). Opening the page marks all as seen,
  which also clears the red dot on the header bell.
- Empty: "Hələ heç bir fəaliyyət yoxdur." There are no push notifications.

---

## 7. Parent pages (parent mode)

### `/analitika`: parent dashboard (`pages/ParentDashboardPage.tsx`)
- Header "Valideyn Dashboard" / "Koqnitiv İnkişaf Analitikası · Zəka Oyunları
  Telemetriyası", with an exit icon ("Çıxış") back to the gate.
- Period chips "Gündəlik" / "Həftəlik" (default) / "Aylıq". With 2+ children,
  also "Tək" / "Müqayisə et".
- Left card (the child, "<yaş> yaş · İzlənən profil"):
  - "<PERIOD> OYNANAN OYUN" (N sessiya);
  - "AKTİV GÜN" (N / 7 or 30 gün; hidden on Gündəlik);
  - "ORTA NƏTİCƏ", "ƏN GÜCLÜ SAHƏ", "GÜCLƏNDİRİLMƏLİ SAHƏ".
- Middle: the radar "Koqnitiv İnkişaf Xəritəsi" ("Oyun nəticələri əsasında
  avtomatik hesablanan analitik profil").
  - The 5 skills come from game plays: "Yaddaş" (Memory Match), "Məntiq"
    (Sudoku + Puzzle Logic), "Diqqət" (Rənglərin Sehri), "Məkan təfəkkürü"
    (Tangram), "Dil" (Söz Tapmacası).
  - Score = average result weighted by level (Asan ×0.7, Orta ×0.85, Çətin ×1);
    the "i" button "Bal necə hesablanır?" explains it.
  - The previous period is a dashed outline; legend "Bu dövr" / "dünən",
    "əvvəlki həftə" or "əvvəlki ay".
  - A trend badge "+N bal · <previous period>".
  - A skill with no plays shows "—".
- Right: "Pedaqoji Qiymətləndirmə" (names the strongest skill and recommends
  games for the weakest and unmeasured ones) and "Son Oyun Nəticələri" (the
  last 5 plays with level and "⏱ m:ss" time).
- "Müqayisə et" shows one column per child with their own stats and radar.
- Which child is shown: the active child (change it with the sidebar switcher).
- The dashboard covers mini-games only; it has no habit or video charts.

### `/ailə-üzvləri`: family members (`pages/FamilyPage.tsx`)
- Parent card (name, "Valideyn · email"), then one card per child ("N yaş ·
  city", XP, streak) → `/uşaq-profili/:id`, and "Yeni Ailə Üzvü Əlavə Et".
- Child profile page (`pages/ChildProfilePage.tsx`): tabs "Ümumi baxış",
  "Fəaliyyət", "Məqsədlər", "Parametrlər", and the button "Bu Profilə Keç".
  - "Parametrlər" shows "Hesab növü": "Real hesab" or "Lokal profil".
  - **[LOCAL]** Its stats and "Son Oyun Nəticələri" come from device data.

### `/usaq-mesajlari`: child messages, read-only (`pages/ParentMessagesPage.tsx`)
- "Uşaq Mesajları" / "Uşağınızın müəllimləri və sinif qrupları ilə yazışması".
- A child dropdown appears with 2+ children.
- The chat shows "Valideyn baxışı: mesajları yalnız oxuya bilərsiniz." There is
  no composer, and reading here does not mark the child's messages as read.

---

## 8. "Tənzimləmələr" (Settings) `/tənzimləmələr` (`pages/SettingsPage.tsx`)

Header "Tənzimləmələr" / "Hesab və təhlükəsizlik". The content depends on the mode.

**Parent mode** (cards in this order; several appear only for a backend family
or when there is something to show):
1. "Ailə Profili": "Valideyn", "Əlaqə" (email), "Şəhər".
2. "Profil Dəyişiklik Sorğuları": a child's requested new name/avatar; ✓ approve, ✗ reject.
3. "Mükafat Təsdiqləri": pending reward requests ("<child> · N XP"). ✓ approves
   (XP stays spent), ✗ rejects (XP is refunded).
4. "Cib Pulu Göndər": "Uşağınızın real cüzdan balansına birbaşa cib pulu
   yükləyin." Child picker "UŞAQ" (2+ children), an amount (up to 500), and
   "AZN Göndər".
5. "Siniflər və imtahanlar": "Müəllimin verdiyi sinif kodunu daxil edin — …".
   Enter the code ("Sinif kodu") → "Qoşul"; a "Çıx" button leaves a class.
   Latest exam results are listed ("Nəticə elan olunmayıb" if hidden).
6. "Uşaq PIN-ləri": per child "PIN qoyulub" / "PIN yoxdur", with "Təyin et",
   "Dəyiş" and "Sil".
7. "Master PIN": "Cari PIN", "Yeni PIN", "Yeni PIN-i təsdiqlə" → "Yadda Saxla".
8. "Hesab": "Valideyn Panelindən Çıx", "Bütün Məlumatları Sıfırla".

**Child mode:**
1. "Ad və Avatar" (backend child): propose a new name and avatar → "Təsdiq üçün
   Göndər". It waits for a parent ("— valideyn təsdiqini gözləyir.").
2. "Mənim PIN-im" (backend child): "Yeni PIN", "Yeni PIN-i təsdiqlə" → "Yadda
   Saxla". No parent approval and no current PIN needed.
3. "Tema": the theme grid and the switch "Üzən tema düyməsini göstər".
4. "Hesab": "Çıxış" (goes to the profile gate).

---

## 9. Themes (`lib/themes.ts`, `components/ThemeFab.tsx`)

- Theme names as shown: "Defolt", "Okean", "Meşə", "Gün Batımı", "Şəkər",
  "Lavanda", "Rəngarəng", "İllüstrasiyalı".
- **"İllüstrasiyalı" is every child's default.** It uses drawn artwork (kids,
  trophy, wallet, animal avatars) and adds the greeting banners on Habits and
  Social. Other themes only change colours.
- A theme is chosen **per child, per device** [LOCAL]. Ways to change it:
  - the round palette button at the bottom-right ("Tema seç" → window "Tema Seç");
  - "Tənzimləmələr" → "Tema".
- "Bu düyməni gizlət" (in the window) shrinks the button to a small tab on the
  right edge; "Tənzimləmələr" has the same switch, named "Üzən tema düyməsini göstər".
- Parents never see the theme button and always see "Defolt".

---

## 10. İmtahan paneli `/imtahan-paneli` (`pages/ExamPanelPage.tsx`)

- Full-screen layout without the app menu (logo, "İMTAHAN PANELİ", the child's
  name, buttons "Uşağı dəyiş" and "Çıxış"). "Çıxış" goes back to `/daxil-ol`;
  it does not log the family out.
- Needs the family login. First "Kim imtahan verir?" / "Profilini seç": pick a
  backend child (their PIN if set: "<Ad>, PIN-ini daxil et").
- Shows **only SİMART's (admin) exams**, grouped "İndi yazıla bilər", "Gələcək
  imtahanlar", "Təhvil verilənlər", "Vaxtı keçənlər". Teacher exams stay at
  `/imtahanlar`.
- Warning: "İmtahan tam ekranda açılır. Başqa tab və ya proqrama keçsən, ya da
  tam ekrandan çıxsan xəbərdarlıq ediləcək — 3-cü dəfə imtahan avtomatik təhvil
  veriləcək."
- Each exit shows "İmtahan ekranından çıxdın (N/3)" with "İmtahana qayıt". On
  the 3rd exit the exam is handed in automatically.
- iPhone Safari cannot go full screen, so only app/tab switches are counted.

---

## 11. Quiz player `/quiz`, `/quiz/:pin` (`pages/QuizPlayPage.tsx`)

- No account. "Viktorinaya qoşul" — "Ekrandakı oyun PIN-ini yaz" (6 digits).
  Scanning the host's QR code opens `/quiz/<pin>` directly.
- Then "Oyunda görünəcək adını yaz" → "Qoşul".
- Lobby: "Adını ekranda gör. Müəllim başladanda sual burada çıxacaq."
- After answering: "Cavab qəbul olundu!" / "Digərlərini gözləyirik...". Then the
  reveal "Düzdür!" / "Səhvdir" (unless the host hides answers).
- A double-points question first plays a bomb animation ("İKİQAT XAL!").
- End: "Viktorina bitdi!" with the rank (or "Nəticələr müəllim elan edəndə burada
  görünəcək.") and "Yeni oyuna qoşul". Quiz players earn no XP.

---

## 12. Teacher panel (`components/TeacherShell.tsx`)

- Login `/muellim/giris` ("Müəllim girişi"). Accounts are created by the admin;
  there is no signup.
- Menu:
  - "İmtahanlar" `/muellim`
  - "Viktorinalar" `/muellim/viktorinalar`
  - "Siniflər" `/muellim/sinifler`
  - "Mesajlar" `/muellim/mesajlar` (unread badge)
  - "Dərslər" `/muellim/dersler`
  - "Qiymətləndirmə" `/muellim/qiymetlendirme`
  - "Şifrə" `/muellim/sifre`
  - "Çıxış" button at the bottom.
- İmtahanlar / Viktorinalar (`components/exam/ExamsManager.tsx`):
  - "Yeni imtahan" / "Yeni viktorina";
  - card buttons "Dərc et", "Təyin et", "Nəticələr", "Nəticələri elan et",
    "Redaktə", "Kopyala", and a delete icon;
  - for quizzes, "Canlı başlat" opens the host screen `/muellim/quiz/:id` (QR,
    6-digit PIN, "Başlat", "Növbəti sual", "Nəticələri elan et", "Panelə qayıt").
- Siniflər: "Sinfin adı" → "Sinif yarat".
  - Each class shows its join code with copy, "Yeni kod yarat", delete, and a
    student list ("Sinifdən çıxar").
  - Parents type the code in their "Tənzimləmələr".
- Dərslər: "Canlı dərs başlat" (pick "Sinif", "Mövzu", then "Dərsi başlat").
  - Room controls: "Geri al", "Lövhəni təmizlə", "Dərsi bitir".
  - Per student: "Danışmağa icazə ver" / "Mikrofonu bağla", "Lövhədə yazmağa
    icazə ver" / "Qələmi geri al".
- Mesajlar: "Yeni söhbət", "Yeni qrup" (with "Yalnız müəllim yaza bilər"). The
  teacher can delete any message ("Mesajı sil").
- Şifrə: "Cari şifrə", "Yeni şifrə" (at least 8 characters), "Şifrəni dəyiş".

---

## 13. Partner panel `/partners` (`pages/PartnerDashboardPage.tsx`)

- Login `/partners/login` ("Tərəfdaş Paneli").
- Dashboard "Tərəfdaş Paneli" — "Uşağın təqdim etdiyi kodu oxut və ya əllə daxil et":
  - "Kamera ilə Oxut" (stop: "Kamera Skanını Dayandır");
  - or "Kodu əllə daxil et" + "Axtar";
  - the voucher details ("Kod", "Yaradılıb", "Təhvil tarixi") and "Təhvil Verildi".
- A reward voucher cannot be handed over until a parent approves it ("Bu sorğu
  hələ valideyn tərəfindən təsdiqlənməyib.").
- "Mükafat Təklifləri": "Yeni Təklif" ("BAŞLIQ", "TƏSVİR (OPSİONAL)", "XP DƏYƏRİ",
  "İKONA", "Göndər"). Statuses:
  - "Admin Baxışını Gözləyir"
  - "Təsdiqinizi Gözləyir" (then "Təsdiqlə" / "Rədd Et")
  - "Təsdiqləndi · Yayımlandı"
  - "Admin Rədd Etdi"
  - "Rədd Etdiniz · Admin Baxacaq"

  "Tarixçə (N)" expands the history.
- "Çıxış" is in the header.

---

## 14. Admin panel (`components/AdminSidebar.tsx`)

- Login `/admin/login`. The admin password is not in the repo, so these pages
  were read from code only.
- Menu:
  - "Məzmun" `/admin`
  - "Vərdişlər" `/admin/habits`
  - "Hesablar" `/admin/accounts`
  - "Mükafat Təklifləri" `/admin/proposals`
  - "Kitablar" `/admin/books`
  - "Mesajlar" `/admin/messages`
  - "İmtahanlar" `/admin/exams` (tabs İmtahanlar | Viktorinalar)
  - "Qiymətləndirmə" `/admin/grading`
  - "Müəllimlər" `/admin/teachers`
- "Məzmun" ("İdarəetmə Paneli"):
  - stats "Playlistlər", "Videolar", "Valideyn üçün", "Uşaq üçün";
  - buttons "YouTube-da Yeni Video Axtar" and "Yeni Playlist";
  - "Yeni Videolar" review list, and a "Silinmiş" tab with "Bərpa et".
- The admin's logout is the "Çıxış" icon in the "Məzmun" page header.
- "Hesablar" has the tabs "Aktiv" and "Deaktiv edilmiş".

---

## 15. Live banner, unread badges, offline behaviour

- **Live lesson banner** (`components/lesson/LiveLessonBanner.tsx`): on every
  family page for a backend child (not in parent mode, not on `/dersler`), a red
  strip at the top: "Canlı dərs: <mövzu> (<müəllim>) — qoşulmaq üçün toxun".
  Tapping opens the room. It checks every 30 seconds.
- **Unread badges:** a red number on "Mesajlar" (child sidebar, teacher sidebar,
  max "99+"). The header bell has a red dot for unseen notifications.
- **Offline / connection lost** (`components/ui/ConnectionBanner.tsx`): a red bar
  with a Wi-Fi-off icon at the very top of the screen.
  - Default text: "Bağlantı kəsildi, yenidən qoşulur…" (chat, lesson rooms).
  - Quiz player: "Bağlantı kəsildi, yenidən qoşulur… Xalların saxlanılıb."
  - Quiz host: "… Oyun serverdə davam edir: suallar vaxtı bitəndə özü açılır."
  - Exam: "İnternet yoxdur — cavabların bu cihazda saxlanılır, bağlantı bərpa
    olunanda göndəriləcək." After pressing hand-in offline: "İnternet yoxdur —
    cavabların saxlanılıb, bağlantı bərpa olunanda avtomatik təhvil veriləcək."
    The save state shows "Cihazda saxlanılıb".
  - Network errors elsewhere: "İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda
    yenidən cəhd edin." (`lib/net.ts`).
- Pages whose data didn't load show messages such as "Vərdişlər yüklənmədi —
  backend işə düşübmü?". This is developer wording that users may see.

---

## 16. Sample questions and answers

1. **"Oyunlar hardadır? Menyuda görmürəm."** — "Oyunlar" yalnız uşaq profilində
   görünür. Valideyn rejimindəsinizsə, "Tənzimləmələr" → "Valideyn Panelindən
   Çıx" basın və uşaq profilini seçin. Telefonda aşağı paneldə "Oyunlar" da var.
2. **"Analitikaya necə girim?"** — "Ailə qapısı"nda (/aile-qapisi) valideyn
   kartını seçin və Master PIN-i daxil edin; "Analitika Paneli" açılacaq.
3. **"Uşaqlar arasında necə keçim?"** — Valideyn rejimində yan menyunun aşağısındakı
   uşaq seçicisindən, və ya "Ailə Üzvləri" → uşaq → "Bu Profilə Keç". Uşaq özü
   profil qapısından (/aile-qapisi) başqa profili seçə bilər; PIN varsa, onu yazmalıdır.
4. **"Master PIN-i necə dəyişim?"** — Valideyn rejimində "Tənzimləmələr" →
   "Master PIN": cari PIN, yeni PIN və təsdiq, sonra "Yadda Saxla".
5. **"Uşağa öz PIN-ini necə qoyum?"** — Valideyn: "Tənzimləmələr" → "Uşaq PIN-ləri"
   → "Təyin et". Uşaq özü: "Tənzimləmələr" → "Mənim PIN-im".
6. **"Yeni vərdiş necə əlavə edim?"** — Valideyn rejimində "Vərdişlər" səhifəsində
   "Yeni Vərdiş" düyməsi. Ailə üçün ən çox 5 vərdiş, hər biri ən çox 10 XP.
7. **"Uşağımı müəllimin sinfinə necə qoşum?"** — Valideyn rejimində "Tənzimləmələr"
   → "Siniflər və imtahanlar": müəllimin verdiyi kodu yazın, "Qoşul" basın.
8. **"Mükafat sorğusunu harada təsdiqləyim?"** — "Tənzimləmələr" → "Mükafat
   Təsdiqləri" (valideyn rejimində). ✓ təsdiqləyir, ✗ ləğv edib XP-ni qaytarır.
9. **"Cib pulunu necə göndərim?"** — Valideyn rejimində "Tənzimləmələr" → "Cib Pulu
   Göndər": məbləği yazıb "AZN Göndər".
10. **"Tema necə dəyişir?"** — Uşaq profilində sağ aşağıdakı rəng palitrası
    düyməsini basın, və ya "Tənzimləmələr" → "Tema". Uşaqlar üçün standart tema
    "İllüstrasiyalı"dır.
11. **"Videolar niyə bağlandı?"** — Bir gündə hər 2 video bitəndən sonra 15 dəqiqəlik
    istirahət başlayır ("Fokus rejimi"). Sayğac bitəndə "Animasiyaya Qayıt" düyməsi çıxır.
12. **"Canlı dərsə necə qoşulum?"** — Müəllim dərsə başlayanda yuxarıda qırmızı
    "Canlı dərs" zolağı çıxır, ona toxunun. Və ya "Dərslər" → "Qoşul" → "Dərsə qoşul".
13. **"SİMART imtahanları niyə 'İmtahanlar' bölməsində deyil?"** — SİMART-ın öz
    imtahanları "İmtahan paneli"ndədir (/daxil-ol → "İmtahan paneli"). "İmtahanlar"
    bölməsində yalnız müəllimlərin sinif imtahanları var.
14. **"Valideyn uşağın mesajlarını görə bilərmi?"** — Bəli, yalnız oxumaq üçün:
    valideyn rejimində "Uşaq Mesajları" bölməsi.
15. **"Hesabdan necə çıxım?"** — "Valideyn Panelindən Çıx" və uşağın "Çıxış"
    düyməsi yalnız profil seçiminə qaytarır. Cihazı tam təmizləmək üçün yalnız
    "Bütün Məlumatları Sıfırla" var (valideyn "Tənzimləmələr" → "Hesab").
16. **"Telefonda menyu hardadır?"** — Aşağı paneldə "Daha" düyməsi və ya səhifə
    başlığındakı ☰ düyməsi tam menyunu açır.

---

## 17. Things to treat carefully (known gaps)

- `CLAUDE.md` is out of date in two places. The custom-habit form lives on
  `/vərdişlər` in parent mode (not "Tənzimləmələr"), and `/analitika` no longer has a
  parent YouTube playlist card.
- `/tənzimləmələr` is not PIN-guarded as a route. Its parent cards appear only
  in parent mode; a child sees the child view.
- Sample data shown to real users:
  - "Farid" on the focus screen title;
  - "KB" initials in some page headers;
  - Home's habit count and streak come from local/sample data;
  - the decorative "Valideyn Şərti Cib Pulu" card.
- Notifications, video notes, themes and the child's local streak are per
  device [LOCAL].
- Admin screens were not checked in a browser (no password available).
