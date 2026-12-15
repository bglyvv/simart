# SİMART family app: habits, XP, focus mode, screen time, leagues, wallet, games, social, watch progress

Fact sheet for training the SİMART help model. Every fact comes from the code as of 2026-12-14. File paths are relative to the repo root.
Backend: `backend/internal/family/*.go`. Frontend: `frontend/src/...`.
Where the code and the project notes (`CLAUDE.md`) disagree, the code is used and the difference is noted under "Notes on CLAUDE.md".

## 0. Basics that apply to every section

### Two modes on one device
- **Child mode** is the normal view of the family app.
- **Parent mode** starts after the parent enters the family PIN at "Valideyn Keçid Qapısı" on the family gate (`/aile-qapisi`). The store flag is `authedAsParent` in `frontend/src/store/useAppStore.ts`.

### Sidebar labels (`frontend/src/data/sidebarNav.json`)

| Label | Route | Who sees it |
|---|---|---|
| "Ana Səhifə" | `/ana-sehife` | both modes |
| "Analitika Paneli" | `/analitika` | parent mode only |
| "Vərdişlər" | `/vərdişlər` | both modes |
| "Videolar" | `/animasiya` | both modes |
| "Oyunlar" | `/oyunlar` | child mode only |
| "Sosial" | `/sosial` | both modes |
| "Liqalar" | `/liqalar` | both modes |
| "Cüzdan" | `/cüzdan` | both modes |
| "Tənzimləmələr" | `/tənzimləmələr` | both modes |

`frontend/src/components/Sidebar.tsx` hides `parentOnly` items in child mode and `childOnly` items in parent mode.

### "Tənzimləmələr" (Settings) has two views
`/tənzimləmələr` is not a PIN-gated route. It only needs a logged-in family (`frontend/src/App.tsx`, `RequireFamily`).
- In parent mode it shows the parent cards: "Mükafat Təsdiqləri", "Cib Pulu Göndər" and others.
- In child mode it shows the child's own settings view (`frontend/src/pages/SettingsPage.tsx`).

### Synced and local-only children
- A **synced child** was created through a real account (signup or login), so it has a server id. Its data lives on the server.
- A **local-only child** has no server id. Every page then uses demo data saved only on that device.
- A new local-only profile starts with demo values: 1,250 XP, a 7-day streak and a 15.50 AZN wallet balance (`createChildProfile` in `useAppStore.ts`).
- Most of this sheet describes synced children. Differences for local-only children are noted where they matter.

### Child ownership
Every child endpoint checks that the child belongs to the caller's family (`ownedChildID`, `backend/internal/family/common.go`).
- Another family's child: 403.
- Unknown or deactivated child: 404 `Child '…' was not found.`

### The XP ledger
A child's real XP is the sum of their rows in `xp_transactions` (`totalXP`, `common.go`).
- **Adds XP:** habit completions, game plays, and refunds of rejected rewards.
- **Spends XP:** reward redemptions and donations.

Anything that spends XP checks the balance inside one database transaction while holding a per-child lock (`lockChild`, `pg_advisory_xact_lock`). So the same XP can't be spent twice, even with two tabs open.

The XP number on screen is re-read from the server every time a page shell loads (`useSyncXp` in `frontend/src/components/AppShell.tsx`, `GET /api/habits/children/{childId}/xp`).

### Error messages
Many server errors are in English. Some pages translate known ones into Azerbaijani; others show the English text as it comes. Both kinds are listed per feature below.

---

## 1. Habits ("Vərdişlər") and XP

**Who:** the child ticks off habits. A parent in parent mode can also create the family's own habits.
**Where:** `/vərdişlər` (`frontend/src/pages/HabitsPage.tsx`). Page title "Gündəlik Vərdişlər", subtitle "{name} üçün bugünkü tapşırıq matrisi".

### What's on the page
- **"Bugünkü Tərəqqi"**: tasks done today out of all tasks ("{done} / {total}") with a progress bar.
- **Four tiles**: "Ümumi xal" (total XP), "Aktiv vərdiş" (number of tasks), "Tamamlanan" (done today), "Ardıcıl seriya" ("N gün").
- **One card per habit category**, for example "Fiziki Sağlamlıq".
  - Each card shows "{done} / {n} tamamlandı".
  - Each task row shows its title, an optional note and "+N XP".
  - A family-made task without a note shows the note "Ailənizin fərdi vərdişi".
- **"Həftəlik Seriya"** card: a "🔥 N GÜN" badge and seven day circles labelled "B.e", "Ç.a", "Ç", "C.a", "C", "Ş", "B" (Monday first).
- **XP card**: "{xp} XP" and "Növbəti: {threshold} XP" (the next league threshold) with a progress bar.
- **"Bugünkü Xülasə"** card: "Bugünkü ekran vaxtı" (see section 3).

### How the child completes a habit
1. Tap a task row. It turns green with a check mark.
2. XP is added. A toast says "{title} tamamlandı! +N XP".
   - With a streak bonus the toast says "{title} tamamlandı! +N XP (D günlük seriya bonusu!)".
   - A floating "+N XP" badge appears; with a bonus it also says "🔥 D gün seriya +B XP".
3. Tap the same row again to undo it. The completion and the XP it paid are both removed (`uncompleteHabit`, `habits.go`).

The page always completes habits for **today**, using the device's local date (`todayIso()`). The child can't tick off yesterday's habits from the UI.

### Catalog vs family tasks
- **Admin catalog:** categories and tasks are created by the SİMART admin and shared by every family (`createHabitCategory`, `addCatalogTask`). The admin's catalog tasks have no XP cap.
- **Family tasks** ("custom" habits): made by a parent for their own family.
- Categories are listed in title order (`habitCategories`).
- A family task assigned to certain children is shown only to those children.

### How a parent creates a family habit
Source: `NewHabitCard` in `HabitsPage.tsx`.
1. Enter parent mode with the PIN.
2. Open `/vərdişlər` and press "Yeni Vərdiş".
3. Fill in the fields:
   - "KATEQORİYA" (pick an existing category);
   - "BAŞLIQ" (title);
   - "QEYD (OPSİONAL)" (optional note);
   - "XP (maks. 10)";
   - "KİMƏ AİD OLSUN" (which children; this picker appears only when the family has more than one synced child).
4. Press "Yarat". Success toast: "\"{title}\" vərdişi əlavə edildi."
5. "Ləğv et" closes the form.

### Rules and numbers

| Rule | Value | Source |
|---|---|---|
| Family tasks per family | at most 5 (`maxFamilyTasks`) | `habits.go`; `MAX_FAMILY_TASKS` in `frontend/src/lib/habitsService.ts` |
| XP per family task | 1–10 (`maxFamilyTaskXP = 10`) | `habits.go`; `MAX_TASK_XP` |
| Children per family task | at least one | `habits.go` |
| Times a task can pay out | once per child per day; completing again the same day just reports what was already paid (`completeHabit`) | `habits.go` |

- **Streak bonus** (`streakBonus`, `habits.go`): if the child did the same task on consecutive days, the bonus is `min(days − 1, 5)` XP.
  - Day 1 gets +0, day 2 +1, day 3 +2 … day 6 and later +5.
  - XP paid = the task's XP + the bonus. Example: a 3-XP task done 7 days in a row pays 3, 4, 5, 6, 7, 8, 8.
- **Weekly streak "Həftəlik Seriya"** (`computeStreak`, `habits.go`):
  - The "N GÜN" count is the number of consecutive days on which the child completed at least one habit.
  - Today counts once it has a completion. If today has none yet, the streak is still alive from yesterday.
  - One day with no completion resets it.
  - The week runs Monday to Sunday. Each day is "done" (green check), "today" (clock), "missed" (red X: a past day with no completion) or "upcoming" (grey).
  - The weekly streak is a different thing from the per-task streak bonus.

### Errors and messages
- **Form checks in the browser:**
  - "Kateqoriya seçin."
  - "Vərdişin başlığı tələb olunur."
  - "XP 1 ilə 10 arasında olmalıdır."
  - "Ən azı bir uşaq seçin."
- **At the 5-task limit:** the button is disabled and reads "Limitə çatdınız (5/5)". The server would answer 409 `Family '…' already has the maximum of 5 custom habits.`
- **Over 10 XP on the server:** 400 `XP value N exceeds the maximum of 10 for a family-created habit.`
- **Load failure:** "Vərdişlər yüklənmədi — backend işə düşübmü?"
- **No categories yet:** "Hələ heç bir vərdiş kateqoriyası yoxdur."

### What it does NOT do
- A parent, admin or child can't change the XP amount at completion time. The amount is automatic.
- A family habit can't be edited or deleted from the app; there is no endpoint for it.
- No double-XP weekends or streak multipliers. The only bonus is the per-task +1/day, capped at +5.
- No AI camera or tooth-brushing detection on this page.
- The child can't create habits.

### Example questions
- "Mən necə xal qazanıram?" — Vərdişlər səhifəsində tapşırığa toxun. Tamamlayanda tapşırığın XP-si sənə yazılır.
- "Səhv basdım, necə geri qaytarım?" — Eyni tapşırığa yenidən toxun. Tamamlanma silinir və həmin XP geri götürülür.
- "Seriya bonusu nədir?" — Eyni tapşırığı ardıcıl günlərdə etsən, ikinci gündən hər gün üçün +1 XP əlavə alırsan, ən çoxu +5 XP.
- "Həftəlik seriyam niyə sıfırlandı?" — Bir gün heç bir vərdiş tamamlamadın. Bir gün buraxılsa, seriya yenidən başlayır.
- "Valideyn öz vərdişini necə əlavə edir?" — Valideyn PIN ilə daxil olur, Vərdişlər səhifəsində "Yeni Vərdiş" düyməsini basır. Ən çoxu 5 vərdiş, hər biri ən çoxu 10 XP.
- "Dünənki vərdişi bu gün qeyd edə bilərəmmi?" — Xeyr. Səhifə yalnız bugünkü tapşırıqları qeyd edir.
- "Eyni vərdişi gündə iki dəfə edib iki dəfə XP ala bilərəmmi?" — Xeyr. Hər tapşırıq gündə bir dəfə XP verir.
- "Uşaq özü vərdiş yarada bilərmi?" — Xeyr, bunu yalnız valideyn rejimində valideyn edir.

---

## 2. Focus mode and the video-limit lock

**Who:** the child. The app triggers it automatically; there is no parent control.
**Where:** `/focus-mode` (`frontend/src/pages/FocusModePage.tsx`). The trigger is on `/animasiya` (`frontend/src/pages/AnimationsPage.tsx`).

### How it works
1. The child watches videos on "Videolar" (`/animasiya`).
2. Every 2nd video **completed** in one day (the 2nd, 4th, 6th, …) starts a 15-minute lock (`VIDEOS_PER_LOCK = 2`, `LOCK_MINUTES = 15`, `AnimationsPage.tsx`).
   - Only the first time a video reaches 100% counts. Rewatching an already-completed video doesn't count.
   - The count of videos completed today is kept on the device (`videoCompletionDates`).
3. The app jumps to `/focus-mode`. The page shows:
   - subtitle "2 Video Limitinə Çatıldı" and the badge "🔒 PLEYER BLOKLANDI";
   - a countdown labelled "Göz İstirahəti Sayğacı";
   - the text "Ard-arda 2 video izlədiyin üçün tətbiq pleyeri 15 dəqiqəlik müvəqqəti istirahət rejiminə keçdi.";
   - a suggestion list "💡 FASİLƏ ZAMANI NƏ EDƏ BİLƏRSƏN?" with "1 stəkan təravətləndirici su iç" (+1 XP), "Pəncərədən uzağa bax və gözlərini qırp" and "Otaqda 2 dəqiqəlik yüngül idman et" (`frontend/src/data/focusMode.json`);
   - a disabled bar "Video Pleyer Kilidlidir (mm:ss)".
4. While the lock is active, opening `/animasiya` sends the child back to `/focus-mode` (`RequireNotFocusLocked`, `frontend/src/routes/Guards.tsx`). For a synced child the lock is stored on the server (`focus_sessions`), so a reload or another device doesn't escape it.
5. When the time is up the page shows "✓", "Əla! Gözlərin istirahət etdi 🎉", the badge "🔓 AÇIQDIR" and the button "Animasiyaya Qayıt". The button shows the toast "Pleyerin kilidi açıldı!".

### Rules (`focus_games.go`)
- A lock can last 1–180 minutes on the server. The app always asks for 15.
- Starting a lock while one is active returns the same lock; locks never stack.
- Opening `/focus-mode` with no active lock sends a synced child to `/animasiya`.
- A local-only child who opens `/focus-mode` with no lock gets a 1-minute demo lock (`startFocusLock(1)`).

### What it does NOT do
- Parents can't change the 15 minutes or the 2-video rule, unlock early, or start a lock by hand.
- It only limits the in-app video player. It doesn't lock the phone, other apps, games or other pages.
- For a synced child, the "+1 XP" from the suggestion list is only added to the number on screen. It is not saved on the server, so the next page load puts the XP back to the server total.

### Example questions
- "Videolar niyə bağlandı?" — Bu gün 2 video tam izlədin, ona görə pleyer 15 dəqiqəlik istirahətə keçdi.
- "Nə qədər gözləməliyəm?" — 15 dəqiqə. Qalan vaxt Fokus səhifəsindəki sayğacda görünür.
- "Səhifəni yeniləsəm kilid açılar?" — Xeyr, kilid serverdə saxlanılır və vaxt bitənə qədər qalır.
- "Valideyn kilidi vaxtından əvvəl aça bilərmi?" — Xeyr, tətbiqdə belə imkan yoxdur.
- "Kilid zamanı oyun oynaya bilərəmmi?" — Kilid yalnız video pleyerə aiddir.
- "Hər 2 videodan sonra kilid olur?" — Bəli: bir gündə 2-ci, 4-cü, 6-cı tamamlanan videodan sonra.

---

## 3. Screen time ("Bugünkü ekran vaxtı")

**Who:** the child sees it. Anyone on the device can open `/vərdişlər`.
**Where:** recorded on `/animasiya`, shown on `/vərdişlər` in the "Bugünkü Xülasə" card as "Bugünkü ekran vaxtı".

### How it works
- While a video is actually **playing** in the SİMART player, the real seconds are added up. They are sent to the server about every 10 seconds, when the video changes, and when the page closes (`AnimationsPage.tsx`).
- Each report can add 1–300 seconds (`maxScreenTimeDelta`, `focus_games.go`). The total is kept per child per day (`screen_time_entries`); the day is the device's local date.
- **Display format** (`formatScreenTime`, `HabitsPage.tsx`): "1s 40dq" means 1 hour 40 minutes ("s" = saat, "dq" = dəqiqə). Under an hour it shows only minutes, e.g. "12dq".
- A local-only child sees a fixed demo value, not real time.

### What it does NOT do
- Only video time in this app's player counts. Games, other pages, other apps, YouTube itself and total phone use are not measured.
- No daily screen-time limit, and no history graph or weekly report.
- The video-limit lock is based on completed videos, not on screen time.

### Example questions
- "Ekran vaxtı nəyi hesablayır?" — Yalnız tətbiqdə video izlədiyin vaxtı (video oynayarkən).
- "Oyun oynadığım vaxt da sayılır?" — Xeyr, yalnız video izləmə vaxtı.
- "'1s 5dq' nə deməkdir?" — 1 saat 5 dəqiqə.
- "Valideyn ekran vaxtına limit qoya bilərmi?" — Xeyr, belə funksiya yoxdur.
- "Ekran vaxtı nə vaxt sıfırlanır?" — Hər gün ayrıca hesablanır, yeni gündə sıfırdan başlayır.

---

## 4. Leagues ("Liqalar"): tiers and the reward store

**Who:**
- The child sees the league and redeems rewards.
- A parent approves or rejects the requests (parent mode, "Tənzimləmələr").
- In parent mode the reward buttons read "Yalnız Uşaq Üçün": the parent can't redeem as the child.

**Where:** `/liqalar` (`frontend/src/pages/LeaguesPage.tsx`). Title "Liqalar və Mükafatlar", subtitle "Topladığın xalları real hədiyyələrə çevir".

### League tiers
Source: thresholds in `LEAGUE_TIERS`, `useAppStore.ts` (`[1000, 2000, 4000, 8000]`); labels in `frontend/src/data/leagues.json`.

| Tier label | XP needed |
|---|---|
| "Bürünc · 1K" | 1,000 |
| "Gümüş · 2K" | 2,000 |
| "Qızıl · 4K" | 4,000 |
| "Almaz · 8K" | 8,000 |

- The header says "Cari Status: {tier} Liqa", with a progress bar toward the next tier.
- The formula line reads "Liqa Tərəqqi Düsturu: XP = 1000 × 2^(L−1)".
- **Quirk:** with under 1,000 XP the header still shows "Bürünc Liqa", because the first tier is the fallback.
- The tier depends only on current total XP. Spending XP on rewards can lower the shown tier.
- A synced child's badge shows the real weekly habit streak: "🔥 N GÜNLÜK SERİYA".

### Reward store ("Mükafat Mağazası")
The rewards seeded on a fresh database (`seed.go`), listed cheapest first:

| Reward | Description | Cost |
|---|---|---|
| "Bambini Dondurma" | "1 pulsuz uşaq dondurması" | 250 XP |
| "Libra Kitab Mağazası" | "10 AZN-lik kitab endirimi" | 400 XP |
| "ToyWorld Mağazası" | "15 AZN-lik hədiyyə kartı" | 600 XP |
| "Genclik Parkı" | "2 nəfərlik giriş bileti" | 900 XP |

More rewards can appear: partner proposals that the admin publishes are added to the same catalog (partners service).

### How the child redeems a reward
1. On a card the child can afford, press "Xalları Dəyiş →".
2. A modal "Mükafatı Dəyiş" asks "{title} üçün N XP xərclənəcək. Davam edilsin?". Press "Təsdiqlə" ("Ləğv et" cancels).
3. The XP is taken **at once** and held. The request is "pending" (`redeemReward`, `economy.go`).
   - Toast: "{title} üçün sorğu göndərildi — valideyn təsdiqini gözləyir."
   - The card's button changes to "Təsdiq Gözlənilir".
4. If the reward belongs to a partner, a QR voucher with a code opens right away (`VoucherQrModal`). The partner can fulfil it only after a parent approves.

### How the parent approves or rejects
1. Enter parent mode and open "Tənzimləmələr". Find the card "Mükafat Təsdiqləri", with the text "Uşağınızın mükafat mağazasından etdiyi sorğular — təsdiqlədikdə xal geri qaytarılmır, ləğv etdikdə xal geri qaytarılır."
2. Each row shows the reward, the child's name and the XP. Press ✓ to approve or ✗ to reject.
   - Approve: the XP stays spent. Toast "Mükafat təsdiqləndi." The child's card then shows "Dəyişdirildi".
   - Reject: the full XP comes back as a refund. Toast "Mükafat ləğv edildi, XP geri qaytarıldı."
3. The card is hidden when nothing is pending.

### Rules
- **One redemption per reward per child.** While a request is pending or approved, that reward can't be redeemed again. Only a rejected reward can be tried again (`economy.go`, 409).
- The XP balance is checked on the server with the per-child lock.
- A card the child can't afford shows "🔒 Valideyn Təsdiqi ilə". Pressing it still opens the modal, and the server refuses (400).

### Errors and messages
Translated on `LeaguesPage.tsx` and `SettingsPage.tsx`:

| What happened | Text shown | Server error |
|---|---|---|
| Not enough XP | "Kifayət qədər XP yoxdur." | `This reward costs N XP; only M is available.` |
| Already redeemed or pending | "Bu mükafat artıq dəyişdirilib və ya təsdiq gözləyir." | 409 |
| Other failure | "Mükafat dəyişdirilə bilmədi." | — |
| Parent resolves a request twice | "Bu sorğu artıq həll edilib." | 409 |
| Other approval failure | "Əməliyyat uğursuz oldu." | — |
| Rewards fail to load | "Mükafatlar yüklənmədi — backend işə düşübmü?" | — |

### What it does NOT do
- No automatic prizes or AZN for reaching a tier.
- No "2× XP" streak multiplier. The old demo text "2× XP AKTİVDİR" is not a real mechanic; it appears only for local-only children.
- No leagues between children or demotion seasons. The tier is just a function of the child's own XP.
- A parent can't add rewards. The catalog comes from the seed and from admin-approved partner proposals.
- The info tooltip says codes open "mobil tətbiqdə" after parent approval. In fact there is no separate mobile app, and the QR code is shown right after redeeming; only fulfilment by the partner waits for approval.

### Example questions
- "Gümüş liqaya keçmək üçün neçə XP lazımdır?" — 2000 XP. Bürünc 1000, Qızıl 4000, Almaz 8000 XP.
- "Mükafatı aldım, amma XP-m azaldı, niyə?" — Sorğu göndərəndə XP dərhal ayrılır və valideyn təsdiqini gözləyir.
- "Valideynim sorğumu ləğv etsə nə olur?" — Bütün XP sənə geri qaytarılır və həmin mükafatı yenidən istəyə bilərsən.
- "Eyni mükafatı iki dəfə ala bilərəmmi?" — Xeyr. Təsdiqlənmiş və ya gözləyən mükafatı yenidən almaq olmur, yalnız ləğv edilmişi.
- "Valideyn sorğunu harada təsdiq edir?" — Valideyn rejimində Tənzimləmələr səhifəsində "Mükafat Təsdiqləri" kartında.
- "Liqaya keçəndə hədiyyə verilir?" — Xeyr, liqa yalnız XP səviyyəni göstərir.
- "Mükafata xərclədiyim XP liqamı aşağı salar?" — Bəli ola bilər, çünki liqa cari XP-yə görə göstərilir.
- "QR kodu harada istifadə edirəm?" — Mükafatın partnyorunda. Partnyor onu valideyn təsdiqindən sonra təhvil verə bilər.

---

## 5. Wallet ("Cüzdan"): balance, donations, allowance

**Who:**
- The child views the wallet and donates XP.
- A parent in parent mode sends pocket money from "Tənzimləmələr".

**Where:** `/cüzdan` (`frontend/src/pages/WalletPage.tsx`). Title "Uşaq Cüzdanı", subtitle "İkiqat girişli maliyyə cüzdanı idarəçiliyi".

### Balance
- Shown under "UŞAQ CÜZDAN BALANSI" as "N.NN AZN", with the child's XP next to it.
- Balance = sum of "in" entries − sum of "out" entries (`balance`, `economy.go`). A new synced child starts at 0.00 AZN.
- "Əməliyyat Tarixçəsi" lists the latest 30 entries, newest first; incoming entries in green with "+", outgoing in red with "−".
- "Bu Ayın Xülasəsi" shows "Daxil olan" and "İanə edilən". **Note:** it adds up the listed entries (up to 30) and does not filter by month.

### Donations
Campaigns seeded on a fresh database (`seed.go`):

| Campaign | Sponsor | XP cost | AZN amount |
|---|---|---|---|
| "Kimsəsiz Heyvanlara Sığınacaq Dəstəyi" | "Rəsmi Sponsor: PASHA Bank" | 500 XP | 5 AZN |
| "Meşə Salma Kampaniyası" | "Rəsmi Sponsor: Kapital Bank" | 300 XP | 3 AZN |

How the child donates:
1. Press "{xp} XP İanə Et", under which it says "({azn} AZN Real Pul Köçürüləcək)". There is no confirmation dialog.
2. The XP cost is spent, and an "out" wallet entry with the campaign's AZN amount is recorded (`donate`, `economy.go`).
   - Toast: "{campaign} üçün {azn} AZN ianə edildi! Təşəkkürlər 💜".
   - If the campaign has a partner sponsor, a QR voucher appears.

Donation rules:
- Only XP is checked. The AZN balance is not checked, so a donation can make the shown balance go negative.
- Donations can be repeated with no limit, as long as there is enough XP.

### Parent allowance ("Cib Pulu Göndər")
1. Enter parent mode, open "Tənzimləmələr" and find the card "Cib Pulu Göndər" ("Uşağınızın real cüzdan balansına birbaşa cib pulu yükləyin.").
2. Pick the child under "UŞAQ" (only with more than one synced child), type the amount (default 5) and press "AZN Göndər".
3. An "in" entry titled "Valideyn Cib Pulu" is added. Toast: "X.XX AZN cib pulu cüzdana əlavə edildi."

The amount must be 0.01–500 AZN (`grantAllowance`, `economy.go`).

### Errors and messages
- **Donations** (translated):
  - "Kifayət qədər XP yoxdur." (not enough XP);
  - "İanə edilə bilmədi." (any other failure).
- **Allowance:**
  - "Düzgün məbləğ daxil edin." for empty or ≤ 0 amounts;
  - above 500 AZN the server's English text is shown as is: `Amount N AZN is outside the allowed range (0.01-500).`

### What it does NOT do
- No real bank or card payments in the app. Balances, allowances and donations are entries in SİMART's own ledger. Any money handover is done by the parent or the sponsor partner outside the app.
- The child can't withdraw or spend AZN.
- No automatic or recurring allowance. The card "💰 Valideyn Şərti Cib Pulu" says "Almaz liqasına keçsən → 10 AZN cüzdana yüklənəcək" with a progress bar toward 8,000 XP, but **nothing credits the wallet automatically**; that is not built. There are also no automatic AZN credits for streaks.
- XP is never converted to AZN in the child's balance.

### Example questions
- "Cüzdanıma necə pul gəlir?" — Yalnız valideyn Tənzimləmələrdə "Cib Pulu Göndər" ilə əlavə edəndə.
- "Almaz liqasına çatanda 10 AZN gələcək?" — Xeyr, bu hələ avtomatik işləmir. Pulu yalnız valideyn əl ilə göndərə bilər.
- "İanə etmək üçün nə lazımdır?" — Kifayət qədər XP: heyvan sığınacağı üçün 500 XP, meşə salma üçün 300 XP.
- "İanədən sonra balansım niyə azaldı?" — İanə cüzdanda çıxış əməliyyatı kimi yazılır (5 və ya 3 AZN).
- "Valideyn ən çox nə qədər göndərə bilər?" — Bir dəfəyə 0.01 ilə 500 AZN arasında.
- "Cüzdandakı pulu xərcləyə bilərəmmi?" — Xeyr, tətbiqdə pul xərcləmə və ya çıxarma yoxdur.
- "Neçə dəfə ianə edə bilərəm?" — XP-n çatdıqca istənilən qədər.

---

## 6. Mini-games ("Oyunlar")

**Who:** the child. "Oyunlar" is hidden from the sidebar in parent mode. The parent sees results on "Analitika Paneli" (`/analitika`).
**Where:** `/oyunlar` (`frontend/src/pages/GamesPage.tsx`). Title "Zəka Oyunları Mərkəzi", subtitle "{name} üçün Koqnitiv İnkişaf".

### The six games
Ids and titles come from `GAME_CATALOG` (`useAppStore.ts`); level settings from `frontend/src/lib/gameGenerators.ts`.

| Game | id | What it is | Asan / Orta / Çətin |
|---|---|---|---|
| "Memory Match" | memory | find matching picture pairs | 6 / 8 / 10 pairs |
| "Tangram" | tangram | pick the right shape arrangement | 4 rounds, 3 options / 5 rounds, 3 options with a near-miss / 6 rounds, 4 options with a near-miss |
| "Sudoku for Kids" | sudoku | digits or pictures | 4×4 with 6 blanks / 4×4 with 9 blanks / 6×6 with 16 blanks |
| "Puzzle Logic" | sequence | find the next item in a sequence | 5 / 6 / 7 rounds |
| "Rənglərin Sehri" | colors | repeat a colour sequence | 4 colours, up to 5 / 4 colours, up to 7 / 6 colours, up to 8; reverse rounds on 30% of Orta and 50% of Çətin rounds |
| "Söz Tapmacası" | words | build a word from letter tiles | 5 rounds; 0 / 1 / 2 extra decoy letters |

### Scores (0–100%, in `frontend/src/games/*.tsx`)
- **Memory:** 100 − (moves − pairs) × penalty, kept between 40 and 100. The penalty is 6 / 5 / 4 by level.
- **Sudoku:** 100 if the grid is valid, otherwise the share of blanks filled correctly.
- **Colors:** 100 if the full sequence is repeated, otherwise at most 95, based on how far the child got.
- **Puzzle Logic, Words, Tangram:** the share of rounds answered correctly.

### How the child plays
1. Each card shows the level badge ("Asan", "Orta" or "Çətin"), a hint, and the button "Oynamağa Başla ▶".
2. One card each day is marked "Günün oyunu". It's the same game for every child that day.
3. Opening a game starts the clock on the server (`startGameSession`, `game_sessions.go`). The modal title is "{game} · {level}".
   - Under it: "vaxt oyunu açanda başladı, bitirəndə dayanacaq".
4. Closing the game half way doesn't stop the clock. Toast: "Vaxt getməyə davam edir. Oyuna bu gün qayıda bilərsən."
   - The card then shows "Başlanıb, vaxt gedir: m:ss" and a "Davam et ▶" button.
   - Reopening gives the same puzzle, with the toast "Oyuna davam: vaxt … əvvəl başlayıb."
5. At the end the result screen shows:
   - "Nəticə: N%", "+X XP" and "Vaxt: m:ss";
   - "Yeni səviyyə: …" if the level went up;
   - "Bu oyunu bu gün oynadın. Sabah yeni tapşırıq gələcək." and the button "Bağla".
6. The card then shows "Bu gün oynanıldı" and "Bugünkü nəticə: N% · ⏱ m:ss · sabah yeni tapşırıq".

### One play per game per day
Source: `focus_games.go`, `game_sessions.go`.
- Each game can be completed **once per calendar day in Baku time** (Asia/Baku). There is no replay that day.
- A second try gets 409 with: "Bu oyunu bu gün artıq oynamısan. Sabah yeni tapşırıq olacaq."
- The header line reads "Bugünkü tapmacalar · {date} · N/6 oynanıldı. Hər oyun gündə bir dəfə, sabah yeniləri gələcək."
- A game opened but not finished by midnight is not resumed the next day; a new one starts.

### Daily puzzles
Puzzles are generated from a seed made of the date, the child, the game and the level (`dailySeed`, `frontend/src/lib/gameDaily.ts`). Each day brings new puzzles, and two children get different ones.

### Levels (`game_levels.go`, mirrored in `gameDaily.ts`)
- Every game starts at "Asan" (easy), and each game has its own level.
- **Two results in a row at 85% or more** move the child up one level (Asan → Orta → Çətin).
- **Two results in a row under 50%** move the child down one level.
- A result between 50 and 84 resets both counters.
- The level is worked out from the last 30 results of that game.
- A play never counts above the child's current level.
- The level is fully automatic; nobody can set it by hand.
- **Hints on the cards:**
  - "Ard-arda iki dəfə 85%+ topla, səviyyən qalxsın";
  - "Bir dəfə də 85%+ topla, səviyyən qalxacaq";
  - "Diqqətli ol: daha bir zəif nəticə səviyyəni endirər";
  - "Ən yüksək səviyyədəsən".
- **Level-change toasts:**
  - "Təbriklər! {game}: {level} səviyyəyə keçdin 🚀";
  - "{game}: səviyyə {level} oldu. Məşq et, yenə qalxacaqsan!"

### XP formula (`gameXP`, `gameXPAt`; computed on the server)
- base = round(5 + score / 5), kept between 5 and 25.
- XP = round(base × multiplier). The multiplier is ×1 for Asan, ×1.25 for Orta and ×1.5 for Çətin.

| Score | Asan | Orta | Çətin |
|---|---|---|---|
| 0% | 5 | 6 | 8 |
| 80% | 21 | 26 | 32 |
| 100% | 25 | 31 | 38 |

### Game time
- Time runs from opening to finishing, measured on the server (`durationSeconds`).
- It is shown in the game window, on the result screen, on the card ("⏱ m:ss") and in the parent dashboard's "Son Oyun Nəticələri".
- Time doesn't change the score or the XP.

### Weekly stats and the skill radar ("Bu Həftəki Nailiyyətlər")
Four tiles for the last 7 days:
- "Son 7 gündə oynanıldı" (games played);
- "Orta uğur nisbəti" (average score);
- "Ardıcıl oyun seriyası" (consecutive days with at least one game);
- "Oyunlardan qazanılan XP" (XP from games).

The **"Məşq et"** card suggests a game for the weakest skill, or a skill not played this week ("Bu həftə {skill} hələ yoxlanmayıb").

**"Bacarıq xəritəm"** is a radar of five skills over the last 7 days, with last week as a dashed line (`frontend/src/lib/gameStats.ts`):

| Skill | Games |
|---|---|
| Yaddaş | Memory Match |
| Məntiq | Sudoku for Kids + Puzzle Logic |
| Diqqət | Rənglərin Sehri |
| Məkan təfəkkürü | Tangram |
| Dil | Söz Tapmacası |

- **Skill score:** the average of score × level weight (Asan 0.7, Orta 0.85, Çətin 1).
  - 100% on Çətin = 100 points; 100% on Asan = 70 points (`SkillRadarInfo.tsx`).
  - A skill with no plays shows "—".
- **Parent dashboard (`/analitika`)** has the same radar under "Koqnitiv İnkişaf Xəritəsi".
  - Periods: "Gündəlik", "Həftəlik", "Aylıq" (1 / 7 / 30 days).
  - A trend badge compares with the previous period.
  - Stats: "OYNANAN OYUN", "AKTİV GÜN", "ORTA NƏTİCƏ", "ƏN GÜCLÜ SAHƏ", "GÜCLƏNDİRİLMƏLİ SAHƏ".

### Errors
- 409 for a second play today (text above).
- An unknown or finished session: 400 "Oyun sessiyası tapılmadı və ya artıq bitib."
- An invalid level: 400 "Çətinlik səviyyəsi easy, medium və ya hard olmalıdır."

On a 409 or 400 the game window closes and the history reloads.

### What it does NOT do
- No replays the same day, no extra plays bought with XP, no manual level choice.
- No multiplayer or competing against other children in games.
- Time and speed don't affect XP.
- No games outside these six; parents can't add games.

### Example questions
- "Eyni oyunu bu gün yenidən oynaya bilərəmmi?" — Xeyr, hər oyunu gündə bir dəfə oynaya bilərsən. Sabah yeni tapşırıq olacaq.
- "Səviyyəm necə qalxır?" — Eyni oyunda ard-arda iki dəfə 85% və ya daha çox topla.
- "Səviyyəm niyə düşdü?" — Ard-arda iki nəticə 50%-dən aşağı oldu.
- "Çətin səviyyə daha çox XP verir?" — Bəli: Orta ×1.25, Çətin ×1.5. Məsələn, 100% nəticə Asan-da 25, Orta-da 31, Çətin-də 38 XP verir.
- "Oyunu yarıda bağladım, nə olur?" — Vaxt getməyə davam edir. Bu gün "Davam et" ilə eyni tapmacaya qayıda bilərsən.
- "Tez bitirsəm daha çox XP alıram?" — Xeyr, vaxt yalnız göstərilir, XP-yə təsir etmir.
- "Bacarıq xəritəsində '—' nə deməkdir?" — O bacarığa aid oyun bu dövrdə oynanmayıb.
- "Valideyn səviyyəni dəyişə bilərmi?" — Xeyr, səviyyə nəticələrə görə avtomatik seçilir.
- "Günün oyunu nədir?" — Hər gün bir oyun "Günün oyunu" kimi işarələnir. Qaydaları digərləri ilə eynidir.

---

## 7. Social feed ("Sosial")

**Who:**
- Children post, like and comment.
- A parent in parent mode approves their own children's posts and sees the feed stats and the leaderboard.

**Where:** `/sosial` (`frontend/src/pages/SocialPage.tsx`). Title "Təhlükəsiz Sosial Mühit".

### Shared feed
The feed is shared by **every family** in the app. Children appear only by an anonymous handle and an avatar emoji, never by real name (`social.go`).

### How the child posts
1. Press "Yeni Paylaşım". This is shown only in child mode.
2. Write text in the box with the placeholder "Bu gün nə etdin? (real ad və ya yer yazma)". The limit is 280 characters, with a counter "N / 280".
3. Optionally pick one emoji picture (📖 🧩 🏃 🎨 ⚽ 🎵 🧪 🌱, or "∅" for none).
4. Press "Paylaş". Toast: "Paylaşım dərc edildi!". "Ləğv et" closes the box.

A new post is **pending** until a parent approves it (`createPost`).

### Likes and comments
- **Like:** tap "N Bəyənmə" (the heart). Tap again to unlike. A child can like a post only once.
- **Comments:**
  1. Tap "N Şərh" to open the comments; an empty post shows "Hələ şərh yoxdur.".
  2. Type into "Şərh yaz..." and press send.
  3. Comments are listed oldest first and are limited to 280 characters.

### How the parent approves posts
1. In parent mode, their own child's pending post shows a "Təsdiqlə" button.
2. Approved posts show "✓ Təsdiqləndi". Other people's pending posts show "Təsdiq Gözlənilir".
3. Parents get filter buttons "Hamısı" / "Gözləyən" / "Təsdiqlənmiş" and a "Lenta Statistikası" card ("Təsdiqlənmiş", "Gözləyən", "Ümumi Bəyənmə", "Ümumi Şərh").

### Handles
`socialHandle`, `social.go`.
- Each child has a fixed anonymous handle like "@UlduzKəşfiyyatçı_44": a word from a fixed list of 20 plus a number 0–99.
- The handle is worked out from the child's id, so it never changes and is the same on posts, comments and the leaderboard.
- A post keeps the handle and avatar it had when it was written.

### Leaderboard
- "🏆 TOP 10 Lider Lövhəsi" with the note "Avatar və təxəllüs əsasında sıralanır — real ad göstərilmir".
- It ranks the top 10 children across all families by total XP; only children with more than 0 XP appear.
- On the page it is shown only in parent mode (together with the "Lenta Statistikası" card). **A child can't see the leaderboard or the stats on their own screen**; a child still appears on it, under their handle, if they are among the top 10 by XP.

### Errors
- An empty post: "Paylaşım üçün mətn yazın."
- Server errors are shown in English as they come, e.g. `Caption must be 1-280 characters.` or `Comment must be 1-280 characters.`
- Load failure: "Sosial lenta yüklənmədi — backend işə düşübmü?"

### What it does NOT do
- **No AI moderation.** The subtitle "İki-mərhələli təhlükəsizlik və AI moderasiyası ilə qorunur" describes something that is not built. The only checks are the 280-character limit and parent approval.
- **Pending posts are not hidden.** They appear in the feed for everyone, marked "Təsdiq Gözlənilir".
- No photo or video uploads; only an optional emoji picture.
- No liking comments, and no replying to a specific comment in the UI.
- No editing or deleting posts or comments, no rejecting posts (only approving), no reporting or blocking, no private messages here (teacher messaging is a different feature).
- The feed shows the latest 20 posts.

### Example questions
- "Paylaşımım nə vaxt təsdiqlənir?" — Valideynin valideyn rejimində Sosial səhifəsində "Təsdiqlə" düyməsini basanda.
- "Başqaları mənim adımı görür?" — Xeyr, yalnız təxəllüsün (məsələn @BalacaAlim_12) və avatarın görünür.
- "Təxəllüsümü dəyişə bilərəmmi?" — Xeyr, təxəllüs avtomatik verilir və dəyişmir.
- "Paylaşımda neçə simvol yaza bilərəm?" — Ən çoxu 280.
- "Şəkil yükləyə bilərəmmi?" — Xeyr, yalnız hazır emoji şəkillərdən birini seçə bilərsən.
- "Paylaşımımı silə bilərəmmi?" — Xeyr, tətbiqdə silmək imkanı yoxdur.
- "Lider lövhəsi necə sıralanır?" — Bütün ailələrdəki uşaqların ümumi XP-sinə görə, ilk 10.
- "Lenta yalnız mənim ailəmdir?" — Xeyr, lenta tətbiqdəki bütün ailələr üçün ortaqdır.

---

## 8. Watch progress ("Videolar")

**Who:** the child.
**Where:** `/animasiya` (`frontend/src/pages/AnimationsPage.tsx`). The sidebar label is "Videolar"; the page library is "Animasiya Kitabxanası".

### How it works
- While a video plays, the app records how far into it the child is, as a percentage.
- Below the player it shows "İzlənilib: N%", or "Tamamlandı" at 100%.
- A video counts as complete when playback reaches its last 6 seconds. The player stops early there to hide YouTube's end screen (`END_SCREEN_BUFFER_SECONDS = 6`, `frontend/src/components/YoutubePlayer.tsx`).
- For a synced child the percentage is saved on the server and read back on other devices.
- The server keeps the **highest** percentage ever reported, so scrubbing back never lowers it (`upsertWatchProgress`, `focus_games.go`).
- Progress on a video the admin removed is kept but not listed.
- **XP:** the first completion of each video gives +3 XP, with the toast "{title} tamamlandı! +3 XP". A rewatch gives no more XP.
  - For a synced child this +3 XP is added only to the number on screen; it is not written to the server ledger. The next page load resets the shown XP to the server total, so in practice it doesn't stick.
- **Notes:** the child can save notes at a minute of the video in "Mənim Dəqiqə Qeydlərim". The notes are stored only on the device.

### What it does NOT do
- Progress counts the position in the video, not time actually watched. Jumping near the end counts as complete.
- Videos always play from YouTube; nothing can be downloaded.

### Example questions
- "Videonu yarıda saxladım, faiz itəcək?" — Xeyr, ən yüksək faiz saxlanılır.
- "Video nə vaxt tamamlanmış sayılır?" — Videonun son saniyələrinə çatanda.
- "Eyni videonu yenidən izləsəm XP alacam?" — Xeyr, XP yalnız ilk tamamlamada verilir.
- "Başqa cihazda da faizim görünür?" — Bəli, hesabla daxil olmusansa server faizi saxlayır.

---

## Notes on CLAUDE.md (where it disagrees with the code; the code is used above)

1. **Family habits are created on `/vərdişlər`, not in "Tənzimləmələr".** CLAUDE.md says "Tənzimləmələr" has a "Fərdi Vərdişlər" card. The form is now "Yeni Vərdiş" on `/vərdişlər`, shown only in parent mode, with a per-child picker.
2. **The XP on screen is synced to the server.** CLAUDE.md says the frontend's XP is never reconciled with the server. `AppShell.tsx` now overwrites it with the real ledger total on every page load.
3. **Social posts have parent approval.** CLAUDE.md's Social section doesn't mention it. The leaderboard and stats are shown only in parent mode. No "AI Filter" badge is shown, though the subtitle still mentions AI moderation.
4. **`/tənzimləmələr` is not PIN-gated as a route.** CLAUDE.md calls it parent-PIN-gated. The route only needs a logged-in family; the page shows parent cards only in parent mode.
5. **Games no longer show "Bu gün N dəfə" or "Yeni variant".** CLAUDE.md lists them from before the one-play-per-day rule. The current UI has no replays.
6. **Game axes differ between database and radar.** The `games` table seed stores axes `creativity` (Tangram) and `reaction` (Söz Tapmacası). The radar ignores those and maps by game id, as in the table in section 6.
