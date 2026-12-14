# SİMART fact sheet: videos ("Animasiya") and content

Source of truth: the code as of 2026-12-14. Paths are relative to the repo root.
Where the code and `CLAUDE.md` disagree, the code is followed and the difference is noted.

Key files:
- Child page: `frontend/src/pages/AnimationsPage.tsx` (route `/animasiya`)
- Custom player: `frontend/src/components/YoutubePlayer.tsx`
- API client: `frontend/src/lib/contentService.ts`
- Per-child local state (progress, notes, completion dates): `frontend/src/store/useAppStore.ts`
- Focus lock page and guard: `frontend/src/pages/FocusModePage.tsx`, `frontend/src/data/focusMode.json`, `frontend/src/routes/Guards.tsx` (`RequireNotFocusLocked`)
- Admin page: `frontend/src/pages/AdminDashboardPage.tsx` (route `/admin`), labels in `frontend/src/data/adminAuth.json`
- Backend: `backend/internal/content/content.go`, `backend/internal/content/youtube.go`

---

## 1. Where the videos come from

- Every video comes from the SİMART YouTube channel (handle `@Simartaz`, set in `backend/internal/content/youtube.go`; channel page https://www.youtube.com/@Simartaz).
- Videos always play from YouTube through an embedded player. The app stores no video files. A video is only a YouTube id, a title and a duration (`backend/internal/content/content.go`, `videoDTO`).
- Under the player the app says the video is watched on YouTube: "YouTube-da izlənilir" (`AnimationsPage.tsx`).
- New channel videos do NOT appear in the app automatically. An admin must find them with a sync and confirm each one (see section 8).

What the app does NOT do:
- No uploading of videos by anyone (children, parents or admins).
- No downloading or offline viewing.
- No videos from other channels shown to children as suggestions. (Admins could technically import another public YouTube playlist; see 8.3.)

## 2. Playlists and audiences

Each playlist has an audience: `child` ("Uşaq") or `parent` ("Valideyn") (`AUDIENCE_LABEL` in `AdminDashboardPage.tsx`; the backend accepts only `parent` or `child`, `content.go`).

Known playlists (from the frontend seed `frontend/src/data/playlists.json` and `CLAUDE.md`; the live list is whatever the admin has active and may differ):

| Playlist | Audience |
|---|---|
| "Valideyn Bələdçisi" (a podcast series of talks for parents) | parent |
| "AI - süni intellekt" | child |
| "3D animasiyalar" | child |
| "Hekayələrin sehri - illustrativ Animasiyalar" | child |
| "Tədbirlər" | child |

Note: `CLAUDE.md` records that the real "Tədbirlər" playlist was soft-deleted at one point and later found restored; whether it is visible today depends on the live data, not the code.

Rules (`content.go`, `playlists` handler; `AnimationsPage.tsx`):
- The child page asks only for `child` playlists (`fetchPlaylists('child')`). Parent playlists never show on `/animasiya`.
- Only active (not deleted) playlists and their active videos are shown.
- A video that is not in any playlist is never shown to families, even though admins can confirm videos with no playlist ("Heç biri").
- Videos inside a playlist are shown in the admin-set order (`sort_order`).
- The audience shown to families is the playlist's audience. A video also has its own audience field (set by the admin), but the family library groups videos only by their playlist.

## 3. The video page for children ("Videolar" / "Animasiya Mərkəzi")

Who and where: a child, in the family app, route `/animasiya`. The sidebar item is "Videolar" (`frontend/src/data/sidebarNav.json`). The page title is "Animasiya Mərkəzi" (`frontend/src/data/animations.json`), with the subtitle "Cari seriya: Animasiya — <video title>".

Access: the family must be logged in and a child profile chosen (`RequireFamily`), and there must be no active focus lock (`RequireNotFocusLocked`; see section 6).

Steps:
1. Open "Videolar" in the menu.
2. The right panel "Animasiya Kitabxanası" lists the child playlists. Each row shows the playlist name and either "N video" or, once something is finished, "X/N tamamlandı".
3. Tap a playlist to open it (only one is open at a time); tap it again to close it. The first playlist that has videos opens by itself, with its first video selected.
4. Tap a video to select it. A finished video has a check mark on its thumbnail.
5. Before playing, the player shows the video's own thumbnail, a play button and the title (no YouTube screen). Tap it to start.

Messages:
- While loading: "Yüklənir..."
- If the list can't be loaded: "Animasiyalar yüklənmədi — backend işə düşübmü?"

## 4. The custom player

File: `frontend/src/components/YoutubePlayer.tsx`.

- YouTube's own controls are turned off; SİMART draws its own: a position bar ("Video mövqeyi"), play/pause ("Oynat" / "Dayandır"), mute ("Səsi bağla" / "Səsi aç"), the time as `M:SS / M:SS`, and full screen ("Tam ekran"). Tapping the video itself also plays/pauses.
- For the first 3 seconds of playback the picture is covered by a dark screen (`START_SCREEN_BUFFER_SECONDS = 3`), and the video stops 6 seconds before its real end (`END_SCREEN_BUFFER_SECONDS = 6`). This hides YouTube's logo and its "suggested videos" end screen. So a few seconds at the start and end are not seen. This is on purpose.
- At the end, a dark screen with a replay arrow is shown; tapping it plays the video again from 0.

## 5. Progress, completion and XP

Rules (`AnimationsPage.tsx`, `YoutubePlayer.tsx`):
- Progress is the real playing position as a percentage of the video's length, measured about every 250 ms.
- Progress only goes up. Going back in the video, or replaying a finished one, never lowers it.
- A video counts as finished ("completed") when playback reaches the last 6 seconds. There is no "I watched it" button any more; completion is automatic.
- Under the player the page shows "İzlənilib: NN%" while partly watched, and "Tamamlandı" once finished. Nothing is shown before the first play.
- Finishing a video for the first time gives +3 XP, with confetti and the message "<video title> tamamlandı! +3 XP". A video already at 100% gives no XP again.
- Progress is saved per child. For a child with a real account it is also saved on the server (`/api/content/children/{childId}/watch-progress`, owned by the family service) and read back when the page opens, so it follows the child to another device. A child with no account keeps progress only on that device.
- Watching time counts toward the child's screen time ("Bugünkü ekran vaxtı" on the Habits page), only while the video is actually playing, for children with a real account.

Note on XP: the +3 XP is added to the child's XP counter in the app (`addXp(3)`); the code does not write it to the server's XP ledger.

What the app does NOT do:
- It tracks position, not time watched. Jumping to the end with the position bar still completes the video (and gives the XP once).
- No XP for partial watching.

## 6. The 2-video limit and Focus Mode

Rules (`AnimationsPage.tsx`: `VIDEOS_PER_LOCK = 2`, `LOCK_MINUTES = 15`):
- Every 2nd newly finished video in a day (2nd, 4th, 6th, ...) starts a 15-minute rest lock. It repeats; it is not a one-time daily cap.
- Only first-time completions count; replaying an already finished video does not.
- When the lock starts, the app goes to `/focus-mode` by itself.
- For a child with an account the lock is saved on the server, so it can't be skipped by reloading or switching device. A child with no account gets the same lock on that device only.
- While locked, opening `/animasiya` sends the child back to `/focus-mode`.

The Focus Mode page (`FocusModePage.tsx`, `frontend/src/data/focusMode.json`):
- Subtitle "2 Video Limitinə Çatıldı", badge "🔒 PLEYER BLOKLANDI".
- Text: "Ard-arda 2 video izlədiyin üçün tətbiq pleyeri 15 dəqiqəlik müvəqqəti istirahət rejiminə keçdi."
- A countdown ("Göz İstirahəti Sayğacı") and a locked button "Video Pleyer Kilidlidir (M:SS)".
- Break ideas under "💡 FASİLƏ ZAMANI NƏ EDƏ BİLƏRSƏN?": "1 stəkan təravətləndirici su iç" (+1 XP), "Pəncərədən uzağa bax və gözlərini qırp", "Otaqda 2 dəqiqəlik yüngül idman et".
- When the time is up: "Əla! Gözlərin istirahət etdi 🎉", the badge "🔓 AÇIQDIR", and the button "Animasiyaya Qayıt". Pressing it shows "Pleyerin kilidi açıldı!" and opens `/animasiya`.
- Opening `/focus-mode` with no active lock: a child with an account is sent back to `/animasiya`; a child without an account gets a 1-minute demo lock.

## 7. Minute-based notes ("Mənim Dəqiqə Qeydlərim")

Who and where: the child, on `/animasiya`, under the player.

Steps:
1. Start the video. Before the first play the note box is disabled and says "Qeyd əlavə etmək üçün əvvəlcə videonu başladın".
2. Type a note and press "Yadda Saxla" (or Enter). The message "Qeyd saxlanıldı." appears.
3. The note is saved at the exact minute the video was at, e.g. "0:31".
4. The list "Mənim Dəqiqə Qeydlərim" shows the notes of the current video only, sorted by their minute in the video (not by when they were written).
5. Tap a note to jump the video to that minute. If the video hasn't been started yet, it starts at that minute.
6. With no notes: "Bu video üçün hələ qeyd yoxdur — videonu izləyərkən maraqlı anları qeyd et."

Rules (`useAppStore.ts`, `addVideoNote`; `frontend/src/lib/formatTime.ts`):
- Notes are kept per child and per video, on this device only (local storage). They are not sent to the server, so they don't move to another device or browser.
- A brand-new profile starts with one sample note ("Suyun qorunması faktı" at "01:02") on the first child video.

What the app does NOT do: no editing or deleting of notes, no sharing notes, no notes from parents or teachers.

## 8. Parent guide ("Valideyn Bələdçisi")

Difference from `CLAUDE.md`: `CLAUDE.md` says `/analitika` shows a "Valideyn üçün" card listing the parent playlist's episodes as links to YouTube. **That card was removed in commit `583f5ec` (2026-11-24)**; `ParentDashboardPage.tsx` no longer loads any playlist. In the current code no family-facing page shows parent-audience playlists. Parents can watch the "Valideyn Bələdçisi" episodes on the SİMART YouTube channel itself.

## 9. Admin: content management (`/admin`)

Who: the SİMART admin only (admin login at `/admin/login`). Every write and the deleted-content lists need the admin token; a parent's token gets 403, no token gets 401 (`content.go`, `need(...)`). Page title "İdarəetmə Paneli", subtitle "Məzmun və auditoriya baxışı". Stat cards: "Playlistlər", "Videolar", "Valideyn üçün", "Uşaq üçün".

### 9.1 Sync and review
1. Press "YouTube-da Yeni Video Axtar" (shows "Axtarılır..." while working).
2. The server reads the whole channel through the YouTube Data API and returns every video not yet in the database (deleted ones count as known). It writes nothing (`sync` in `content.go`).
3. Results: "N yeni video tapıldı." or "Yeni video tapılmadı — kanal artıq tam sinxrondur." On failure: "YouTube-dan məlumat alına bilmədi." (or the server's error).
4. A "Yeni Videolar (N)" list appears: "Hər video üçün playlist (və ya "Heç biri") və auditoriya seçib təsdiqləyin." Each row has a playlist choice (every playlist, or "Heç biri" for none; it pre-selects the playlist the video was found in, if that playlist is already registered) and an audience choice ("Uşaq" / "Valideyn").
5. Press "Təsdiqlə" to add that one video ("<title> əlavə edildi."). Only confirmed videos are added.
- A video found in a channel playlist that isn't registered in SİMART comes with no suggestion.
- Calls to YouTube use API quota; the server needs `YOUTUBE_API_KEY`.

### 9.2 Playlists: create, delete, restore
- "Yeni Playlist" opens a form. "BU PLAYLIST YOUTUBE-DANDIR?" "Bəli" / "Xeyr".
  - "Bəli": paste "YOUTUBE PLAYLIST LİNKİ VƏ YA ID", press "Yoxla" (shows "Tapıldı: "<title>" (N video)" or "Playlist YouTube-da tapılmadı."), then "İdxal Et". This registers the playlist and adds all its videos that aren't in the app yet: ""<title>" playlisti yaradıldı — N video idxal edildi (M video artıq mövcud idi, keçildi)."
  - "Xeyr": a manual playlist without a YouTube id.
  - Fields: "BAŞLIQ", "AUDİTORİYA" ("Uşaq"/"Valideyn"), "TƏSVİR (OPSİONAL)", "RƏNG (BAŞLANĞIC)", "RƏNG (SON)".
  - Errors: "Başlıq tələb olunur.", "Playlist linki və ya ID daxil edin.", "Əvvəlcə "Yoxla" düyməsi ilə playlisti təsdiqləyin.", and from the server "Playlist '<id>' already exists." (409, also when that YouTube playlist was deleted earlier).
- A playlist's audience can't be changed after it's created ("Playlistlərin öz auditoriya nişanı (Valideyn/Uşaq) bu paneldən redaktə olunmur...").
- Delete: the trash button opens "Silinməni təsdiqləyin": "<title> playlisti silinsin? Bu playlistdəki N video da avtomatik silinəcək." with "Ləğv et" / "Sil". Deleting a playlist also hides all its active videos, in one step.
- Delete a single video: "<title> silinsin? Video ailə tətbiqindəki lentdən çıxarılacaq."
- Deletes are soft: nothing is erased. The "Silinmiş" tab lists deleted playlists and videos ("Silinmiş playlist yoxdur." / "Silinmiş video yoxdur." when empty).
- "Bərpa et" restores at once (no confirmation): ""<title>" bərpa edildi." Restoring a playlist brings back only the videos deleted together with it, not videos deleted separately earlier.
- A deleted video whose playlist is also deleted shows: "Bu videonun playlisti ("<title>") də silinib — təkcə videonu bərpa etsəniz, playlist bərpa olunana qədər görünməyəcək." with "Playlisti də bərpa et" or "Başqa playlist seç..." + "Köçür".

### 9.3 Moving videos
- Each video row has a playlist choice ("Playlisti dəyiş"), including "Heç biri". Changing it moves the video: "Playlist dəyişdirildi." / error "Playlist dəyişdirilə bilmədi."
- Move works for active and deleted videos. A video moved to "Heç biri" disappears from the family library (see section 2).

What the admin page does NOT do: no editing of a video's title or a playlist's name/audience after creation, no automatic adding of new channel videos, no automatic discovery of new channel playlists, no permanent delete.

---

## 10. Common errors (exact text)

| Where | Text | Meaning |
|---|---|---|
| `/animasiya` | "Animasiyalar yüklənmədi — backend işə düşübmü?" | The video list couldn't be loaded (server down or no connection). Try again later. |
| `/animasiya` note box | "Qeyd əlavə etmək üçün əvvəlcə videonu başladın" | Start the video first. |
| `/animasiya` | Sent to `/focus-mode` | A 15-minute rest lock is active. |
| `/focus-mode` | "Video Pleyer Kilidlidir (M:SS)" | Wait for the countdown. |
| `/admin` | "Playlistlər yüklənmədi — backend işə düşübmü?" | Admin list couldn't load. |
| `/admin` | "YouTube-dan məlumat alına bilmədi." | Sync failed. |
| `/admin` | "Playlist YouTube-da tapılmadı." | Wrong or private YouTube playlist id. |

## 11. Questions and answers

1. **Q:** Videolar haradan gəlir?
   **A:** Bütün videolar SİMART-ın YouTube kanalından (@Simartaz) gəlir və YouTube vasitəsilə oynadılır. Tətbiq video faylı saxlamır.
2. **Q:** Mən öz videomu yükləyə bilərəmmi?
   **A:** Xeyr. Tətbiqdə video yükləmək yoxdur; videoları yalnız admin SİMART kanalından əlavə edir.
3. **Q:** Videonu bitirəndə nə qədər XP alıram?
   **A:** Videonu ilk dəfə bitirəndə +3 XP. Eyni videonu yenidən izləsən, XP yenidən verilmir.
4. **Q:** Video nə vaxt "Tamamlandı" sayılır?
   **A:** Video son 6 saniyəyə çatanda avtomatik tamamlanmış sayılır. Düyməyə basmaq lazım deyil.
5. **Q:** Niyə 2 videodan sonra pleyer bağlandı?
   **A:** Gün ərzində hər 2 yeni video bitirəndə 15 dəqiqəlik istirahət başlayır. Vaxt bitəndə "Animasiyaya Qayıt" düyməsi ilə geri qayıda bilərsən.
6. **Q:** Qeydimi necə əlavə edim?
   **A:** Videonu başlat, qeydi yaz və "Yadda Saxla" bas. Qeyd videonun həmin dəqiqəsinə bağlanır; qeydə toxunsan video o dəqiqəyə keçir.
7. **Q:** Qeydlərim başqa telefonda görünəcəkmi?
   **A:** Xeyr. Qeydlər yalnız bu cihazda saxlanılır. İzləmə faizi isə hesabı olan uşaq üçün serverdə saxlanılır.
8. **Q:** Videonun əvvəli və sonu niyə qaranlıq görünür?
   **A:** Pleyer YouTube-un loqosunu və təklif olunan videolarını gizlətmək üçün ilk 3 saniyəni örtür və son 6 saniyədən əvvəl dayanır.
9. **Q (parent):** "Valideyn Bələdçisi" epizodlarını tətbiqdə harada izləyə bilərəm?
   **A:** Hazırda tətbiqdə valideyn playlistini göstərən səhifə yoxdur (Analitika səhifəsindəki kart silinib). Epizodlara SİMART-ın YouTube kanalında baxa bilərsiniz.
10. **Q (parent):** Kanala yeni video çıxanda uşağım onu dərhal görəcəkmi?
    **A:** Xeyr. Admin əvvəlcə yeni videonu tapıb təsdiqləməlidir; yalnız bundan sonra uşaq playlistlərində görünür.
