# Live lessons ("Dərslər") — fact sheet

Source: the code as of 2026-12-14. Backend: `backend/internal/lesson/` (`service.go`,
`handlers.go`, `hub.go`, `migrations/0001_lesson.sql`). Frontend: `frontend/src/pages/TeacherLessonsPage.tsx`,
`TeacherLessonRoomPage.tsx`, `LessonsPage.tsx`, `LessonRoomPage.tsx`,
`frontend/src/components/lesson/` (`LiveLessonBanner.tsx`, `LessonParts.tsx`, `Whiteboard.tsx`),
`frontend/src/lib/lessonService.ts`, `lessonRtc.ts`, `whiteboard.ts`.
All Azerbaijani text below is quoted exactly from these files.

## Overview

- A teacher teaches one of their own classes live, with a shared whiteboard and voice.
- Voice and board strokes go directly between browsers (WebRTC). The teacher's browser is the hub:
  each student connects only to the teacher. The SİMART server never carries audio. It only
  coordinates: who is present, raised hands, mic and pen permissions, connection setup, a copy of
  the board for students without a direct link, and the saved board pictures
  (`backend/internal/lesson/service.go`, package comment; `frontend/src/lib/lessonRtc.ts`).
- Students start muted and view-only. The teacher gives the mic or the pen.
- The board is saved as a PNG picture before each clear and when the lesson ends. The pictures
  appear in the lesson history for the teacher and the class's students.

Who can use it:
- **Teachers**, in the teacher panel (login `/muellim/giris`), menu item "Dərslər" → `/muellim/dersler`
  (`frontend/src/components/TeacherShell.tsx`).
- **Students (children)**, in the family app, menu item "Dərslər" → `/dersler`. This menu item is
  child-only (`"childOnly": true` in `frontend/src/data/sidebarNav.json`).
- A student only sees lessons of classes they are a member of right now. Joining a class is done
  with the teacher's class code (by the parent, in the exam module's classes feature, not in this
  service). The lesson service checks membership in `class_members` on every request
  (`service.go`, `lessonFor`; `handlers.go`, `childLessons`).
- Parents: there is no parent view of lessons. The live banner is hidden in a parent session
  (`LiveLessonBanner.tsx`: hidden when `authedAsParent`).
- A child profile that is not registered with the backend (local-only, no account) cannot use
  lessons. `/dersler` shows: "Dərslər qeydiyyatdan keçmiş uşaq profili üçündür. Valideyn hesabı ilə
  daxil olun." (`LessonsPage.tsx`). The room page shows "Dərslər qeydiyyatdan keçmiş uşaq profili
  üçündür." (`LessonRoomPage.tsx`).

## 1. Teacher starts a lesson

Where: `/muellim/dersler` (`TeacherLessonsPage.tsx`). Page title "Dərslər", subtitle
"Canlı dərs: lövhə və səsli ünsiyyət".

Steps:
1. In the card "Canlı dərs başlat" ("Sinfin şagirdləri “Canlı dərs” bildirişi görəcək və bir kliklə
   qoşulacaq.") pick a class in "Sinif" (each option shows the class name and member count) and type
   a topic in "Mövzu" (placeholder "Dərsin mövzusu").
2. Press "Dərsi başlat" (shows "Başlayır..." while working). The button is disabled until a class is
   chosen and the topic is not empty.
3. The teacher is taken to the room `/muellim/ders/:lessonId`.

Rules:
- The topic must be 1–80 characters after trimming. Error: "Dərsin mövzusu 1–80 simvol olmalıdır."
  (`service.go`, `cleanTitle`; the input also has `maxLength={80}`).
- The class must be one of the teacher's own, not deleted. Error: "Siniflərinizdən birini seçin."
  (`handlers.go`, `startLesson`).
- **One live lesson per teacher at a time.** If one is already running, starting again returns the
  running lesson instead of creating a new one (`handlers.go`, `startLesson`). On the page, while a
  lesson is live the start form is replaced by a red "CANLI" card ("… · dərs davam edir") with the
  button "Dərsə qayıt".
- If the teacher has no classes yet, the page says: "Əvvəlcə “Siniflər” bölməsində sinif yaradın və
  kodu valideynlərə göndərin."
- The lesson starts immediately. There is no scheduling.

## 2. Student sees the "Canlı dərs" banner and joins

Banner (`frontend/src/components/lesson/LiveLessonBanner.tsx`, rendered in `AppShell`):
- A red strip at the top of the child's pages while a lesson of their class is live:
  "Canlı dərs: {topic} ({teacher name}) — qoşulmaq üçün toxun". Tapping it opens `/ders/:lessonId`.
- It checks every 30 seconds, so it can appear up to about 30 s after the teacher starts.
- It is not shown on `/dersler` itself, and not in a parent session. If several lessons are live, it
  shows the first one.

Lessons page `/dersler` (`LessonsPage.tsx`): title "Dərslər", subtitle "Müəllimlərinin canlı dərsləri
və lövhə şəkilləri". Each live lesson is a red "CANLI" card with the topic, teacher and class and a
"Qoşul" button. With none: "İndi canlı dərs yoxdur. Müəllim dərsə başlayanda burada görünəcək."
The list refreshes every 30 s.

Joining (`LessonRoomPage.tsx`):
1. The room first shows a card "Canlı dərs" with the tip "Müəllimin səsini eşitmək üçün qulaqlıq
   taxmaq tövsiyə olunur." and the button "Dərsə qoşul" (and a "Geri" link). The click is needed so
   the browser allows the teacher's voice to play.
2. While loading: "Dərsə qoşulur...". The student counts as present from their first update request
   (`hub.go`, `seenChild`).
3. Status lines under the header:
   - "Müəllim hələ qoşulmayıb..." — the teacher's room page is not open.
   - "Müəllimə qoşulur..." — the direct connection is being set up.
   - "Birbaşa bağlantı qurulmadı: səs yoxdur, lövhə bir neçə saniyə gecikmə ilə yenilənir." — the
     direct link failed: no voice, and the board is followed through the server's copy, a few
     seconds late. The app retries the connection every 15 s.
4. The header shows "CANLI", the topic, "{teacher} · {class}", the elapsed time ("12 dəq",
   "1 saat 5 dəq"), "Əl qaldır" and "Çıx" (back to `/dersler`).
5. The right side lists people: "DƏRSDƏ (n)" (present; "Hələ heç kim qoşulmayıb." when empty) and
   "AYRILIB (n)" (left).

Presence rule: someone counts as present while their page keeps polling; after 35 s without it they
are shown as left and their raised hand is lowered (`hub.go`, `presenceWindow`, `sweep`).

## 3. The whiteboard

Component: `frontend/src/components/lesson/Whiteboard.tsx`; model: `frontend/src/lib/whiteboard.ts`.

- A white 16:9 board (1600×900, the same size as the saved picture), scaled to the screen.
- Tools (button labels): "Qələm" (pen), "Marker" (semi-transparent, thicker), "Pozan" (eraser),
  "Xətt" (line), "Düzbucaqlı" (rectangle), "Dairə" (ellipse), "Mətn" (text).
- 6 colours (dark grey, red, blue, green, amber, purple) and 4 thicknesses.
- Text: click on the board, type in the box ("Mətn yazın, Enter"), press Enter (or click away) to
  place it; Escape cancels. Max 500 characters.
- Strokes are shown live to others while being drawn, not only when finished.
- Teacher only: "Geri al" (undo: removes the teacher's own last item, or the last item if the
  teacher has none) and "Lövhəni təmizlə" (clear). Students have no undo or clear.
- The toolbar is shown only to someone who can draw. Students without the pen only watch.
- A student with the pen can draw only over a working direct connection
  (`canDraw={!!me?.pen && direct}` in `LessonRoomPage.tsx`). Without a direct link they cannot draw.
- The teacher's browser accepts a student's strokes only while that student holds the pen
  (`TeacherLessonRoomPage.tsx`, `onStudentMessage`).
- There is one board page per lesson (no multiple pages).

## 4. Raising a hand

- Student: the "Əl qaldır" button; when raised it reads "Əli endir" (`LessonRoomPage.tsx`).
- Teacher: raised hands are sorted to the top of the student list with a ✋ icon, and a line
  "✋ {n} şagird əl qaldırıb" appears (`TeacherLessonRoomPage.tsx`, `LessonParts.tsx`).
- Rules (`backend/internal/lesson/hub.go`):
  - Raising a hand works only after joining. Error: "Əvvəlcə dərsə qoşulun." (`handlers.go`, `raiseHand`).
  - When the teacher gives that student the mic or the pen, the hand is lowered automatically
    (`setPermissions`).
  - A student who leaves (35 s without polling) has the hand lowered.

## 5. Teacher gives the mic or the pen

Where: the student list in the teacher's room. Each present student has two round buttons
(`LessonParts.tsx`, `ParticipantList`):
- Mic: "Danışmağa icazə ver" / "Mikrofonu bağla".
- Pen: "Lövhədə yazmağa icazə ver" / "Qələmi geri al".
- Under each name: "Səs qoşulub", "Səs qoşulmadı" or "Qoşulur…" (the direct link state).

On the student's side:
- With the mic allowed, a button appears: "Danışırsan" (mic on) / "Səssiz" (the student muted
  themselves). The mic is sent only while the teacher allows it, the student has not muted
  themselves, and the direct link is connected.
- With the pen allowed: "Müəllim sənə lövhədə yazmağa icazə verdi." and the toolbar appears.
- In the list, other students show a mic icon ("Danışa bilər") or pen icon ("Lövhədə yaza bilər").

Rules:
- Only the teacher can change permissions; error if the student never joined: "Şagird dərsdə deyil."
  (`handlers.go`, `setPermissions`).
- Several students may have the mic or the pen at once; the code has no limit.
- Who hears whom (`lessonRtc.ts`): every student hears the teacher plus every other student who is
  speaking, mixed in the teacher's browser. A student never hears their own voice back. The teacher
  hears all speaking students.

Teacher's own mic (room header):
- "Mikrofon açıq" (on) / "Səssiz" (muted) toggle; "Mikrofon yoxdur" when the mic could not start.
- "Səsi aktiv et" appears if the browser blocked audio playback; pressing it turns the sound on.

## 6. Clearing the board and ending the lesson

Clear ("Lövhəni təmizlə" in the toolbar, `TeacherLessonRoomPage.tsx`):
- Confirmation "Lövhəni təmizlə": "Lövhənin indiki şəkli dərs tarixçəsində saxlanılacaq, sonra lövhə
  hamı üçün təmizlənəcək." — buttons "Təmizlə" / "Ləğv et".
- The current board is saved as a picture first, then cleared for everyone. Success:
  "Lövhənin şəkli saxlanıldı və lövhə təmizləndi."
- If saving the picture fails, the board is NOT cleared and the teacher sees
  "Lövhə şəkli saxlanılmadı: {reason}".

End ("Dərsi bitir" in the header):
- Confirmation "Dərsi bitir": "Lövhənin şəkli saxlanılacaq və dərs bütün şagirdlər üçün bitəcək." —
  buttons "Dərsi bitir" / "Ləğv et".
- The board is saved as a picture, the lesson ends for everyone, and the teacher goes back to
  `/muellim/dersler` with "Dərs bitdi. Lövhə şəkli dərs tarixçəsində saxlanıldı."
- Students see "Dərs bitdi" — "Lövhənin şəklinə “Dərslər” bölməsindəki dərs tarixçəsindən baxa
  bilərsən." — with "Dərslərə qayıt".

Rules:
- An empty board is not saved (no picture when nothing was drawn) (`snapshot()` in
  `TeacherLessonRoomPage.tsx`).
- Note: when ending, the lesson ends even if saving the picture failed; the teacher then sees the
  save error, followed by the same success message. (Code behaviour in `finish()`.)
- At most 50 board pictures per lesson: "Bir dərsdə ən çox 50 lövhə şəkli saxlanıla bilər."
  (`handlers.go`, `maxBoardImages`). Each picture is a PNG up to 8 MB ("Şəkil ən çox 8 MB ola bilər.",
  "Şəkil PNG olmalıdır.").
- Actions in an ended lesson are refused: "Dərs artıq bitib." (`service.go`, `liveRoom`).
- **Automatic end:** if the teacher's room page has been closed for 10 minutes, the lesson ends on its
  own (`hub.go`, `abandonAfter`). No board picture is saved in that case (the picture is made in the
  teacher's browser).
- Closing or reloading the teacher's page does not end the lesson; students reconnect automatically
  when the teacher's page comes back.
- A server restart drops the live part (presence, hands, permissions); lessons still open in the
  database are reopened at start-up (`service.go`, `Restore`), and the browsers reconnect. Saved
  pictures are in the database and are not lost.

## 7. Lesson history with pictures

Where: "Keçirilmiş dərslər" on `/muellim/dersler` (teacher) and `/dersler` (student)
(`LessonParts.tsx`, `LessonHistory`).
- Each past lesson shows topic, class, teacher, date and time, duration and "{n} lövhə". Click to
  expand and see the pictures "Lövhə 1", "Lövhə 2", …
- Click a picture to enlarge ("Böyüt"; close with "Bağla"), or "Yüklə" to download it as a PNG.
- Empty states: "Hələ keçirilmiş dərs yoxdur." and "Bu dərsdən lövhə şəkli saxlanılmayıb."
- Error: "Lövhə şəkilləri yüklənmədi."
- Up to the 100 newest lessons are listed (`handlers.go`, `listLessons`).
- A student sees the history only for classes they are in now; after leaving a class, its lessons
  disappear from their list. Lessons of a deleted class are hidden from students.

## Browser and microphone needs

- A modern browser with WebRTC and Web Audio. The teacher's computer does the voice mixing for the
  whole class, so the teacher's tab must stay open during the lesson.
- The browser asks for microphone permission: the teacher when the room opens, a student the first
  time the teacher gives them the mic.
- Teacher, mic refused or missing: "Mikrofona icazə verilmədi. Brauzerin ünvan sətrindən icazə verib
  səhifəni yeniləyin." The lesson still works without the teacher's mic (button "Mikrofon yoxdur").
- Student, mic refused: "Mikrofona icazə verilmədi. Brauzerin ünvan sətrindən icazə ver."
- Headphones are recommended for students (echo).
- Connections use public STUN servers; an optional TURN relay can be configured by the operators
  (`LESSON_TURN_URLS` etc.) for very strict networks. Without a direct connection a student gets no
  voice and cannot draw, but still sees the board with a few seconds' delay.
- Lost internet: a red "Bağlantı kəsildi, yenidən qoşulur…" banner shows and the page reconnects
  on its own.
- Other errors: "Dərs tapılmadı." (wrong lesson, or not your class), "Uşaq tapılmadı.",
  "Əlaqə alınmadı." (generic).

## What the app does NOT do

- No recording of voice or video; only board pictures are saved.
- No camera (video) and no screen sharing.
- No scheduled lessons; a lesson starts immediately when the teacher presses "Dərsi başlat".
- Only one board page per lesson; no multiple pages, no image or file upload onto the board.
- No chat inside the lesson (teacher messaging is a separate feature, "Mesajlar").
- Parents cannot watch or join lessons.
- Students cannot start lessons, undo or clear the board, or unmute themselves without the teacher's
  permission.
- No limit on class size is enforced in code, but the teacher's browser carries everyone's voice, so
  large classes depend on the teacher's computer and network.
- Not tested in practice (per the project notes): real microphones, two different machines or
  networks, the fallback for a failed direct connection, and phones.

## Example questions and answers

1. **Q:** Canlı dərsi necə başladım? (teacher)
   **A:** "Dərslər" bölməsində sinfi və mövzunu seçin, "Dərsi başlat" düyməsini basın.
2. **Q:** Dərsə necə qoşulum? (student)
   **A:** Səhifənin yuxarısındakı qırmızı "Canlı dərs" zolağına toxun və ya "Dərslər"də "Qoşul" bas, sonra "Dərsə qoşul" düyməsini bas.
3. **Q:** Mən niyə danışa bilmirəm?
   **A:** Şagirdlər səssiz başlayır. "Əl qaldır" bas; müəllim sənə danışmağa icazə verəndə "Danışırsan" düyməsi görünəcək.
4. **Q:** Lövhədə necə yazım?
   **A:** Müəllim sənə qələm verməlidir. Onda "Müəllim sənə lövhədə yazmağa icazə verdi." yazısı və alətlər görünəcək.
5. **Q:** "Birbaşa bağlantı qurulmadı" nə deməkdir?
   **A:** Müəllimlə birbaşa əlaqə qurulmadı: səs yoxdur, lövhə bir neçə saniyə gecikmə ilə görünür. Tətbiq bağlantını özü yenidən yoxlayır.
6. **Q:** Lövhəni təmizləsəm yazılanlar itəcək?
   **A:** Xeyr. Təmizləmədən əvvəl lövhənin şəkli dərs tarixçəsində saxlanılır.
7. **Q:** Dərs bitəndən sonra lövhəni harada görə bilərəm?
   **A:** "Dərslər" bölməsində "Keçirilmiş dərslər" siyahısında dərsi açın; şəkilləri böyüdə və "Yüklə" ilə endirə bilərsiniz.
8. **Q:** Dərsi yazmaq (video çəkmək) olar?
   **A:** Xeyr. Səs və video yazılmır; yalnız lövhənin şəkilləri saxlanılır. Kamera və ekran paylaşımı da yoxdur.
9. **Q:** Can I schedule a lesson for tomorrow?
   **A:** No. Lessons start immediately; there is no scheduling.
10. **Q:** Müəllim səhifəni bağlasa dərs bitir?
    **A:** Dərhal yox. Müəllim qayıdanda hamı yenidən qoşulur. Amma müəllim 10 dəqiqə qayıtmasa, dərs özü bitir.
11. **Q:** "Mikrofona icazə verilmədi" yazır, nə edim?
    **A:** Brauzerin ünvan sətrindəki icazə işarəsindən mikrofona icazə verin (müəllim isə sonra səhifəni yeniləsin).

## Differences from CLAUDE.md (code wins)

- CLAUDE.md says "Clearing and ending both save a picture first." In code, an empty board saves no
  picture, and ending goes ahead even if the picture failed to save (clearing does not).
- CLAUDE.md does not mention that a lesson ends automatically after the teacher is away 10 minutes,
  that a teacher has only one live lesson at a time, the 50-picture cap, or that a student without a
  direct connection cannot draw even with the pen. All are in the code as described above.
