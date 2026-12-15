# SİMART exam module: fact sheet (exams, classes, grading, live quiz)

Source of truth: the code as of 2026-12-14. Backend is the Go `exam` service in
`backend/internal/exam/` (`model.go`, `authoring.go`, `taking.go`, `drafts.go`,
`classes.go`, `quiz.go`, `quiz_handlers.go`, `service.go`, migrations
`0001`–`0004`). Frontend paths are relative to `frontend/src/`. Azerbaijani UI
text is quoted exactly. Where `CLAUDE.md` and the code differ, the code is
stated and the difference is noted.

Glossary used in the UI: "İmtahan" = exam, "Viktorina" = live quiz, "Sinif" =
class, "Sinif kodu" = class join code, "Təyin et" = assign, "Təhvil ver" = hand
in, "Qiymətləndirmə" = grading, "Nəticələri elan et" = release (declare)
results, "Qaralama" = draft, "Dərc et" = publish, "Kopyala" = copy, "bal" =
exam points, "xal" = quiz points.

---

## 1. Who does what (roles)

| Role | Can do | Where |
|---|---|---|
| Admin (SİMART) | create/edit exams and quizzes, assign exams to **all children** (optional age range), see results, release results, grade open answers, host live quizzes, manage teacher accounts | `/admin/exams` (tabs "İmtahanlar" / "Viktorinalar", `?tab=quiz`), `/admin/grading`, `/admin/teachers`, host screen `/admin/quiz/:sessionId` |
| Teacher ("Müəllim") | same authoring, but assigns exams **only to their own classes**; creates and manages classes; grades; hosts quizzes | `/muellim` ("İmtahanlar"), `/muellim/viktorinalar`, `/muellim/sinifler`, `/muellim/qiymetlendirme`, host screen `/muellim/quiz/:sessionId`; login `/muellim/giris` |
| Parent | joins a child to a class with the code, leaves a class, sees the child's latest results | "Tənzimləmələr" (`/tənzimləmələr`), card "Siniflər və imtahanlar" (`components/exam/ClassesCard.tsx`) |
| Child | takes teacher (class) exams in the family app; takes admin exams in the İmtahan paneli | `/imtahanlar`, `/imtahanlar/:assignmentId`; `/imtahan-paneli`, `/imtahan-paneli/:assignmentId` |
| Anonymous quiz player | joins a live quiz with a PIN or QR, no account | `/quiz`, `/quiz/:pin` |

- Teachers cannot sign up; the admin creates teacher accounts (identity
  service, `/admin/teachers`).
- Each author sees and edits only their own exams/quizzes (`ownedExam` in
  `authoring.go`: 404 if missing, 403 if another author's).
- Classes are teacher-only: an admin token gets 403 on `/api/classes`
  (`teacherOf` in `service.go`). The admin has no classes.
- Teachers see only a child's **first name** in results and the grading queue
  (`firstName` in `authoring.go`); the admin sees the full name.
- Taking an exam needs a family (parent) token and the child must belong to
  that family (`ownedChild` in `service.go`). Only children with a backend
  account (synced profile) can take exams; `ExamsPage.tsx` shows "İmtahanlar
  qeydiyyatdan keçmiş uşaq profili üçündür. Valideyn hesabı ilə daxil olun."
  otherwise.

Teacher sidebar (`components/TeacherShell.tsx`): "İmtahanlar", "Viktorinalar",
"Siniflər", "Mesajlar", "Dərslər", "Qiymətləndirmə", "Şifrə".
Admin sidebar entries for this module (`components/AdminSidebar.tsx`):
"İmtahanlar", "Qiymətləndirmə", "Müəllimlər".
Child sidebar (`data/sidebarNav.json`): "İmtahanlar" → `/imtahanlar`
(child-only item).
Panel chooser `/daxil-ol` (`pages/PanelChooserPage.tsx`): "İmtahan paneli" —
"SİMART imtahanları — tam ekranda"; "Müəllim paneli" — "İmtahanlar,
viktorinalar və siniflər".

---

## 2. Question data shape (what a generated question must fit)

This is the exact JSON the backend accepts in `POST /api/exams` and
`PUT /api/exams/{examId}` (`examIn`/`questionIn`/`optionIn` in `model.go`).
Validation is `examIn.validate` / `questionIn.validate` in `model.go`. The
editor (`components/exam/ExamEditor.tsx`) checks the same rules first, but the
backend has the final word.

### 2.1 Exam / quiz object

```json
{
  "kind": "exam",                 // "exam" or "quiz"; never changes after creation
  "title": "…",                   // required, 1–150 characters (trimmed)
  "description": "…",             // optional, max 2000 characters
  "timeLimitMinutes": 30,         // exams only: null = no limit, else 1–300; forced null for quizzes
  "showResultsImmediately": true, // exams: default true
  "quizRevealEach": true,         // quizzes: default true
  "quizRevealEnd": true,          // quizzes: default true
  "quizAutoAdvance": false,       // quizzes: default false
  "questions": [ … ]              // 1–100 questions, in order (position = array order)
}
```

### 2.2 Question object

```json
{
  "type": "single",          // "single" | "multiple" | "open"
  "text": "…",               // required, 1–2000 characters
  "points": 5,               // exams: integer 1–100; quizzes: ignored, stored as 1
  "timeLimitSeconds": 20,    // quizzes: 5–120 (default 20 if missing); exams: forced null
  "modelAnswer": "…",        // open questions in exams: optional, max 2000 chars, only graders see it; quizzes: forced ""
  "doublePoints": false,     // quizzes only ("2× xal"); forced false in exams
  "options": [               // single/multiple: 2–6 options; open: forced empty
    { "text": "…", "isCorrect": true },   // option text 1–300 characters
    { "text": "…", "isCorrect": false }
  ]
}
```

Rules (all from `model.go`):

- `single`: **exactly one** option with `isCorrect: true`
  (error "tək cavablı sualda düz bir doğru variant olmalıdır.").
- `multiple`: **at least one** correct option ("ən azı bir doğru variant
  seçin."). All options may be correct.
- `open`: exams only. In a quiz: "viktorinada açıq sual ola bilməz." Options
  are dropped. The child's written answer may be up to 5000 characters
  (`maxOpenAnswerRunes`).
- Options: 2–6 ("2–6 variant olmalıdır."), each with text up to 300
  characters ("hər variantın mətni olmalıdır (ən çox 300 simvol).").
- Points (exams): integers 1–100 ("bal 1–100 olmalıdır."). The exam's maximum
  score = sum of all question points. There is no per-option point value and
  no negative points field.
- Quiz time per question: 5–120 seconds ("vaxt 5–120 saniyə olmalıdır."). The
  editor's dropdown ("Vaxt") offers only 5, 10, 20, 30, 60, 90, 120 ("… san");
  the API accepts any integer in 5–120.
- Text is trimmed of spaces at both ends before validation. Errors are
  prefixed with the question number: e.g. "Sual 3: bal 1–100 olmalıdır."
- Other validation errors: "Növ 'exam' və ya 'quiz' olmalıdır.", "Başlıq
  tələb olunur (ən çox 150 simvol).", "Təsvir ən çox 2000 simvol ola bilər.",
  "Vaxt limiti 1–300 dəqiqə olmalıdır.", "Ən azı 1, ən çox 100 sual
  olmalıdır.", "növ 'single', 'multiple' və ya 'open' olmalıdır.", "mətn tələb
  olunur (ən çox 2000 simvol).", "nümunə cavab ən çox 2000 simvol ola bilər."
- Editor-side messages (`ExamEditor.tsx`): "Başlıq daxil edin.", "Ən azı bir
  sual əlavə edin.", "Sual N: mətn daxil edin.", "Sual N: boş variant var.",
  "Sual N: bir düzgün variant seçin.", "Sual N: ən azı bir düzgün variant
  seçin.", "Sual N: bal 1–100 olmalıdır."
- There is no field for images, explanations per option, tags, difficulty or
  subject. Plain text only.

How it is stored (`migrations/0001_exam.sql`, `0002`, `0003`):
`exam_questions(type, text, points, time_limit_seconds, model_answer,
double_points, position)` and `exam_options(text, is_correct, position)`.
Correctness is a boolean per option. Children never receive `isCorrect` or
`modelAnswer` while taking (`takerView` in `authoring.go`).

Editor labels (`ExamEditor.tsx`): question type select "Tək düzgün cavab"
(single), "Bir neçə düzgün cavab" (multiple), "Açıq sual (yazılı cavab)"
(open, exams only); "Bal"; "Vaxt"; "2× xal" (tooltip "Düzgün cavab iki qat
xal qazandırır"); placeholders "Sualın mətni", "Variant 1…", "Nümunə cavab
(yalnız yoxlayan görür, istəyə bağlı)"; hints "Düzgün variantı seçin." /
"Bütün düzgün variantları işarələyin."; buttons "+ Variant əlavə et" (shown
while fewer than 6), "Sual əlavə et" (while fewer than 100), "Yadda saxla",
"Ləğv et"; header "Suallar (N)" and, for exams, "Cəmi: N bal". Fields
"Başlıq", "Təsvir (istəyə bağlı)", "Vaxt limiti, dəqiqə (istəyə bağlı)"
(placeholder "Limitsiz"). Questions can be moved up/down ("Yuxarı"/"Aşağı")
and deleted ("Sualı sil"; the last one can't be deleted).

---

## 3. Exam lifecycle for authors (admin and teachers)

Page: `components/exam/ExamsManager.tsx` (shared by admin and teacher).

1. "Yeni imtahan" opens the editor. A new exam is saved as a draft
   ("Qaralama" badge). Toast: "Yeni imtahan yaradıldı."
2. "Dərc et" publishes it ("Dərc olunub" badge; toast "Dərc olundu."). Only a
   published exam can be assigned (else 409 "Əvvəlcə imtahanı dərc edin.").
3. "Təyin et" opens the assign dialog (section 5).
4. "Nəticələr" opens the results table (section 8).
5. "Nəticələri elan et" appears only when results are hidden and not yet
   released (section 9).
6. "Redaktə" edits; "Kopyala" makes an editable draft copy titled
   "<title> (kopya)" (toast "Nüsxə yaradıldı."); the trash button deletes after
   a confirm: "İmtahanı silmək?" — "… siyahıdan və uşaqların ekranından
   yığışdırılacaq. Artıq verilmiş cavablar və nəticələr saxlanılır." (soft
   delete).

Hint text on the page: teacher — "İmtahanı dərc edin, sonra sinfinizə təyin
edin. Açıq sualları "Qiymətləndirmə" bölməsində yoxlayırsınız."; admin —
"İmtahanı dərc edin, sonra bütün uşaqlara (istəsəniz yaş aralığı ilə) təyin
edin."

Card line: "N sual · M bal · K dəq · Yeniləndi <date>".

### Locking ("Başlanılıb — suallar kilidlidir")

- An exam is locked once **any child has started an attempt** (`Locked` =
  an attempt exists, `authoring.go`). Quizzes are never locked.
- Locked: questions, options, points and the time limit can't change. The
  editor shows: "Bu imtahana artıq başlanılıb, ona görə suallar dəyişdirilə
  bilməz — yalnız başlıq və təsvir. Sualları dəyişmək üçün siyahıda "Kopyala"
  ilə yeni nüsxə yaradın."
- Code detail (differs slightly from that banner): on a locked exam the
  backend also still saves the result-visibility switch
  (`showResultsImmediately`, and the quiz switches), not only title and
  description.
- Publishing has no "unpublish" in the UI.

---

## 4. Classes and join codes

### Teacher side — `/muellim/sinifler` (`pages/TeacherClassesPage.tsx`, `classes.go`)

- Title "Siniflər", subtitle "Valideynlər kodu daxil edib uşağını sinfə
  qoşur".
- Create: type "Sinfin adı" and press "Sinif yarat". Name 1–80 characters,
  else "Sinfin adı tələb olunur (ən çox 80 simvol).". Toast: "\"<ad>\"
  yaradıldı. Kod: <KOD>".
- Each class shows its member count ("N şagird") and its join code with
  buttons "Kodu kopyala" (toast "Kod kopyalandı."), "Yeni kod" (title "Yeni kod
  yarat"; toast "Yeni kod: <KOD>. Köhnə kod artıq işləmir."), "Sinfi sil",
  "Şagirdlər" (member list with age "N yaş" and "qoşulub <date>"; button
  "Sinifdən çıxar").
- Empty member list: "Hələ şagird qoşulmayıb. Kodu valideynlərə göndərin."
- Delete confirm "Sinfi silmək?": "… silinəcək və kodu işləməyəcək. Başlanmamış
  təyinatlar uşaqlardan gizlənəcək; artıq verilmiş cavablar və nəticələr
  qalır." (soft delete).
- A class can be renamed through the API (`PATCH /api/classes/{id}`).

Join code format (`model.go`): 6 characters from
`ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no 0/O, 1/I/L lookalikes). Codes are
unique. Typed codes are upper-cased and spaces and dashes are removed, so
"abc-123" style input works and lower case works.

### Parent side — "Tənzimləmələr" (Settings) card "Siniflər və imtahanlar" (`components/exam/ClassesCard.tsx`)

- Text: "Müəllimin verdiyi sinif kodunu daxil edin — sinfin imtahanları
  uşağın "İmtahanlar" bölməsində görünəcək."
- Steps: choose the child ("UŞAQ"), type the code ("Sinif kodu"), press
  "Qoşul". Toast: "<uşaq> "<sinif>" sinfinə qoşuldu." Joining the same class
  twice is harmless.
- Each joined class shows the class name and teacher name, with "Çıx" to
  leave (toast "\"<sinif>\" sinfindən çıxıldı.").
- "SON NƏTİCƏLƏR": the child's exams with "<bal> / <maks> · +N XP", or "Nəticə
  elan olunmayıb" when graded but hidden, or the status label. This list
  includes both class and admin exams (no source filter).
- Errors: "Bu kodla sinif tapılmadı." (404, wrong or deleted code), "Uşaq
  tapılmadı.", "Uşaq bu sinifdə deyil." (leaving a class the child isn't in).
- The "Tənzimləmələr" page is behind the parent PIN.
- Parents never see the class's join code in this list.

Effects: a class member sees the class's assignments. After leaving (or being
removed, or the class being deleted), not-yet-started class exams disappear;
exams already started stay visible to the child (`visibleAssignments` in
`taking.go`). Chat and live lessons also use class membership.

---

## 5. Assigning an exam (AssignModal) and start/due times

Dialog "Təyin et: <title>" (`components/exam/AssignModal.tsx`; rules in
`assignmentIn.validate`, `authoring.go`).

- "MÖVCUD TƏYİNATLAR" lists existing assignments: class name, or "Bütün
  uşaqlar" / "Bütün uşaqlar · 7–10 yaş"; then "Başlayır: …", "Son tarix: …",
  "N təhvil / M başlayıb". The trash button ("Təyinatı sil") shows only while
  nobody has started; the API refuses otherwise with 409 "Artıq başlanmış
  təyinatı silmək olmaz."
- "YENİ TƏYİNAT":
  - Teacher: pick a class ("Sinif seçin", options "<ad> (N şagird)"). Only
    classes not already assigned are offered. With no classes: "Əvvəlcə
    "Siniflər" bölməsində sinif yaradın."
  - Admin: optional age range "Yaş:" with "ən az" / "ən çox" (3–18). Note
    under it: "Admin imtahanı bütün uşaqlara (seçilsə, yalnız bu yaşda
    olanlara) görünür." Age is computed from the child's date of birth on
    the day; a child with no date of birth sees all-children admin exams.
  - Both: "Başlama vaxtı (istəyə bağlı)" and "Son tarix (istəyə bağlı)"
    (date-time pickers). With a start time set: "Başlama vaxtına qədər imtahan
    uşaqlara "Gələcək" kimi görünür, son 24 saatda geri sayım göstərilir və
    vaxt çatanda avtomatik açılır."
  - Button "Təyin et"; toast "İmtahan təyin olundu."
- One assignment per exam per class, and only one all-children assignment per
  admin exam (409 "Bu imtahan artıq təyin olunub.").
- Errors: "Sinif seçin.", "Admin imtahanı bütün uşaqlara təyin olunur (sinif
  seçilmir).", "Yaş aralığı yalnız admin imtahanları üçündür.", "Yaş 3–18
  arasında olmalıdır.", "Minimum yaş maksimumdan böyük ola bilməz.", "Başlama
  vaxtı gələcəkdə olmalıdır.", "Son tarix gələcəkdə olmalıdır.", "Son tarix
  başlama vaxtından sonra olmalıdır.", "Sinif tapılmadı.", "Viktorina təyin
  olunmur, canlı keçirilir." (quizzes can't be assigned).
- An assignment can't be rescheduled; remove it (while nobody started) and
  assign again.

---

## 6. Where children see exams: family `/imtahanlar` vs İmtahan paneli

The split is by author (`?source=` filter in `childExams`, `taking.go`):

| | Family app `/imtahanlar` | İmtahan paneli `/imtahan-paneli` |
|---|---|---|
| Exams shown | **teachers' class exams only** (`source=class`) | **admin (SİMART) exams only** (`source=admin`) |
| File | `pages/ExamsPage.tsx` | `pages/ExamPanelPage.tsx` |
| Taking screen | `ExamTakePage` inside the family app | `ExamTakePage mode="panel"`, full screen, no sidebar |
| Exit tracking | no | yes (3 exits hand in) |
| Groups | "Gələcək imtahanlar", "Yazılacaq imtahanlar", "Yoxlanılır", "Nəticələr", "Vaxtı keçənlər" | "İndi yazıla bilər", "Gələcək imtahanlar", "Təhvil verilənlər", "Vaxtı keçənlər" |

Notes:
- `/imtahanlar`'s subtitle says "Müəllimlərinin və SİMART-ın imtahanları",
  but the page loads only class exams; admin exams are in the İmtahan paneli
  (code wins; `CLAUDE.md` also says admin exams no longer appear in
  `/imtahanlar`).
- Empty state in `/imtahanlar`: "Hələ imtahan yoxdur" — "Müəllimin sinif
  kodunu valideyn "Tənzimləmələr" bölməsində daxil edəndə, sinfin imtahanları
  burada görünəcək." Empty state in the panel: "SİMART yeni imtahan təyin
  edəndə burada görünəcək."
- Status labels (`STATUS_LABEL`, `lib/examService.ts`): upcoming "Gələcək",
  new "Yeni", in_progress "Davam edir", pending_review "Yoxlanılır", graded
  "Qiymətləndirilib", expired "Vaxtı keçib". In the panel a graded exam with
  hidden results shows "Təhvil verilib".
- Card hints: "Müəllim yoxlayır" (waiting for grading), "Nəticələr elan
  olunandan sonra görünəcək" (hidden results).
- `expired` = the due date passed before the child started.

### İmtahan paneli entry

1. `/daxil-ol` → "İmtahan paneli". Without a family login it goes to
   `/giris?next=/imtahan-paneli` (the normal family login), then back.
2. "Kim imtahan verir?" / "Profilini seç": the child taps their profile. If the
   child has a PIN, "<ad>, PIN-ini daxil et" (4 digits) appears, with "Geri".
   With no backend child: "Hesabda qeydiyyatlı uşaq profili yoxdur. Əvvəlcə
   "Ailə paneli"ndə uşaq əlavə edin."
3. The list shows the notice: "İmtahan tam ekranda açılır. Başqa tab və ya
   proqrama keçsən, ya da tam ekrandan çıxsan xəbərdarlıq ediləcək — 3-cü
   dəfə imtahan avtomatik təhvil veriləcək. Cavabların avtomatik yadda
   saxlanılır."
4. Header buttons: "Uşağı dəyiş", "Çıxış". The chosen child is remembered for
   the browser tab (sessionStorage).

---

## 7. Taking an exam (child)

File: `pages/ExamTakePage.tsx`; server: `startAttempt`, `saveAnswers`,
`submitAttempt` (`taking.go`, `drafts.go`).

### Before starting
Info card: "N sual, cəmi M bal"; "<K> dəqiqə vaxtın var — başlayandan sonra
saat işləyir" or "Vaxt limiti yoxdur"; "Başlama vaxtı: …"; "Son tarix: …";
"İmtahanı bir dəfə təhvil vermək olar"; "Cavabların avtomatik yadda
saxlanılır — internet kəsilsə belə itməz". Button "Başla" (or "Davam et" for
an attempt in progress).

### Start time and countdown (`components/exam/StartCountdown.tsx`)
- Before `startsAt` the exam is "Gələcək" and locked. More than 24 hours
  before: "Başlayır: <date>". In the last 24 hours: a live "Başlamağa
  HH:MM:SS". On the exam's own page: "İmtahanın başlamasına qalıb" with a big
  countdown and "Vaxt çatanda imtahan avtomatik açılacaq"; "Başla" is
  disabled. At zero the page reloads the list itself and "Başla" turns on.
- **The exam does not start by itself.** "Avtomatik açılacaq" means it becomes
  available: at zero "Başla" turns on, and the child presses "Başla" to start.
  The exam's own timer starts only then. "Başlamağa HH:MM:SS" is a live
  countdown (hours, minutes, seconds left), not a fixed text.
- The countdown uses the server's `startsInMs`, so a wrong device clock
  doesn't matter.
- Starting early is refused: 409 "İmtahan hələ başlamayıb."

### During
- One question per screen; "Əvvəlki" / "Növbəti"; last screen "Təhvil ver".
- Multiple choice hint: "Bir neçə düzgün cavab ola bilər — hamısını seç."
  Open answer placeholder: "Cavabını bura yaz..." (max 5000 characters).
- Questions keep the author's order; options are shown without correct marks.
- One attempt per child per assignment (unique in the database). A second
  start resumes the same attempt.

### Time limit and deadline (`deadline` in `taking.go`)
- Deadline = start time + time limit, or the due date, **whichever comes
  first**. The timer starts when the child presses "Başla", not at the
  assignment's start time.
- The page counts down with the server's clock offset; at zero it shows "Vaxt
  bitdi — cavablar təhvil verilir." and hands in.
- The server accepts answers until deadline + 30 seconds grace
  (`submitGrace`).
- After that, the server hands the attempt in **from the autosaved answers**,
  stamped with the deadline (`finalizeAttempt`, `drafts.go`). This also runs
  in a 2-minute background sweep and whenever lists/results/grading queues
  are read, so a child who never comes back still gets a result.
- A late hand-in or autosave answers 409 "İmtahanın vaxtı bitib, saxlanılan
  cavablar təhvil verildi." (autosave) or simply shows the result (submit);
  answers sent after the deadline don't count, autosaved ones do.

### Autosave and lost connection
- Answers autosave to the server 1.5 s after each change (`AUTOSAVE_DELAY`)
  and are also kept in the browser's localStorage as a backup.
- Status chips: "Saxlanılır…", "Yadda saxlanıldı", "Cihazda saxlanılıb"
  (offline).
- Another tab or device resumes the saved answers ("Davam et").
- Offline banner text: "İnternet yoxdur — cavabların bu cihazda saxlanılır,
  bağlantı bərpa olunanda göndəriləcək." and, after pressing hand in, "İnternet
  yoxdur — cavabların saxlanılıb, bağlantı bərpa olunanda avtomatik təhvil
  veriləcək." Toast: "İnternet yoxdur — bağlantı bərpa olunanda cavablar
  avtomatik təhvil veriləcək."
- A failed hand-in retries every 5 s (`SUBMIT_RETRY`) and on reconnect.
- Generic offline error: "İnternet bağlantısı yoxdur. Bağlantı bərpa olunanda
  yenidən cəhd edin." (`lib/net.ts`).

### Hand-in
- Confirm "Təhvil vermək?": "N sual cavabsız qalıb. " or "Bütün suallara
  cavab verdin. " + "Təhvil verəndən sonra cavabları dəyişmək olmaz."
  Buttons "Geri qayıt" / "Təhvil ver".
- After hand-in: "Təhvil verildi". If open answers wait: "Müəllim açıq
  suallardakı cavablarını yoxlayandan sonra yekun bal və XP burada
  görünəcək." If results are hidden: "Bal, düzgün cavablar və XP nəticələr
  rəsmi elan olunandan sonra burada görünəcək."
- If shown at once: "<bal> / <maks>", "+N XP qazandın! " and "Əla nəticə! 🎉"
  (score ≥ 80%) or "Yaxşı iş, davam et!", with confetti/XP burst.
- Handing in twice is harmless (the second returns the result).
- Errors: "Bu imtahan artıq təhvil verilib." (409), "İmtahanın son tarixi
  keçib." (409), "İmtahan tapılmadı." (404), "Cavab ən çox 5000 simvol ola
  bilər." (400).

### Exits / full screen (İmtahan paneli only)
- "Başla" requests full screen. Every exit counts once: hiding the tab
  (visibility change), the window losing focus (another app/window), or
  leaving full screen. Each is recorded on the server
  (`POST /api/exam-attempts/{id}/violations`, limit 3 in `model.go`).
- Warning overlay: "İmtahan ekranından çıxdın (N/3)" — "İmtahan zamanı başqa
  tab və ya proqrama keçmək, tam ekrandan çıxmaq olmaz. Daha K dəfə çıxsan,
  imtahan avtomatik təhvil veriləcək." Button "İmtahana qayıt".
- The **3rd exit hands the exam in** ("İmtahan ekranından 3 dəfə çıxdın —
  imtahan təhvil verildi."). If offline, the local count decides.
- Authors see the count in the results ("ÇIXIŞ" column; "İmtahan ekranından N
  dəfə çıxıb" and "(imtahan avtomatik təhvil verilib)" at 3+).
- Limits: a web page can't block switching, only notice it. iPhone Safari
  has no full-screen API, so there only tab/app switches count. Exits are not
  tracked in the family app's `/imtahanlar`.

---

## 8. Scoring

From `scoreChoice`, `gradeSubmission`, `finishAttempt` (`model.go`,
`taking.go`):

- **Single choice:** full points only if exactly the one correct option is
  picked; otherwise 0.
- **Multiple choice (exams): partial credit**:
  `max(0, (correct picked − wrong picked) / total correct) × points`, rounded
  to 2 decimals. Example: 4 points, 2 correct options; picking both = 4;
  one correct = 2; one correct + one wrong = 0; picking all options with 2
  correct of 4 = 0.
- Duplicate picks count once; option ids not in the question are dropped.
- **Unanswered** choice question = 0.
- **Open answer:** waits for hand grading; an **empty** open answer gets 0
  automatically and isn't graded.
- Attempt score = sum of points; max score = sum of question points.
- Status: with no open answer waiting the attempt is "graded" at once;
  otherwise "pending_review" ("Yoxlanılır") until graded.
- Scores show with a comma for decimals (e.g. "4,5"; `formatScore`).

## 9. Hand grading of open answers

Pages: `/muellim/qiymetlendirme` ("Qiymətləndirmə" — "Açıq suallara bal və rəy
verin") and `/admin/grading` ("Qiymətləndirmə" — "Admin imtahanlarındakı açıq
cavablar"); component `components/exam/GradingQueue.tsx`; server
`gradingQueue`, `gradeAttempt`, `validateGrades` (`taking.go`).

1. The queue lists the author's attempts in "pending_review", oldest first:
   exam title, child name (teacher: first name), class, hand-in time.
2. For each open question: the question, "Nümunə cavab:" (the model answer, if
   any; only graders see it), and the child's answer. Already-scored ones
   show "Qiymətləndirilib: X / Y".
3. The grader enters "Bal" (0 to the question's points; the field steps by
   0.5, and decimals with a comma or dot are accepted; stored to 2 decimals)
   and an optional "Rəy (istəyə bağlı, uşaq görəcək)" (feedback, max 2000
   characters).
4. "Qiymətləndir" saves all of that attempt's open answers at once. Toast:
   "<ad>: X / Y bal, +N XP" (XP part only when paid).
- Every waiting open answer must get a grade in the same request, once each:
  "Bütün açıq cavablara bal verin.", "Yalnız yoxlanılmamış açıq cavablara bir
  dəfə bal verin.", "Bal 0 ilə sualın balı arasında olmalıdır.", "Rəy ən çox
  2000 simvol ola bilər."; client check "\"<sual>\" üçün 0–N arası bal yazın."
- Grading an attempt that isn't waiting: 409 "Bu cəhd yoxlanılmağı gözləmir."
- Grades can't be changed after saving (no regrade in the app).
- Empty queue: "Yoxlanılacaq cavab yoxdur." — "Açıq suallı imtahan təhvil
  veriləndə burada görünəcək."
- The child sees per question "X / Y" (or "Yoxlanılır"), "Müəllimin rəyi:
  …", and never the model answer.

## 10. Results view for authors

"Nəticələr: <title>" (`components/exam/ResultsModal.tsx`, `examResults`):
columns include "ŞAGİRD", "SİNİF" ("Hamı" for admin all-children), status,
score, "TƏHVİL", "ÇIXIŞ". Click a row for the full attempt (answers with
correct marks, the score or "Yoxlanılır", exits); "Bütün nəticələr" goes
back. No one: "Hələ heç kim başlamayıb." Authors always see scores, even when
hidden from children.

## 11. Result visibility and release

- Exam switch in the editor's "Nəticələr" box: "Təhvildən dərhal sonra
  nəticəni göstər" (default on).
  - On: "Uşaq təhvil verən kimi balını, düzgün cavabları və XP-ni görür (açıq
    suallar yoxlanandan sonra)."
  - Off: "Bal, düzgün cavablar, rəylər və XP gizli qalır — siz "Nəticələri
    elan et" düyməsini basana qədər." The child sees only their own picks/text:
    "Sənin cavabların aşağıdadır. Düzgün cavablar və ballar nəticələr elan
    olunanda görünəcək."
- Card markers: "Nəticələr uşaqlardan gizlidir" / "Nəticələr elan olunub
  (<date>)".
- "Nəticələri elan et" confirm: "Nəticələri elan etmək?" — "… uşaqlar
  ballarını, düzgün cavabları və rəyləri görəcək, qazandıqları XP hesablarına
  yazılacaq. Hələ yoxlanılmamış açıq cavablar yoxlananda dərhal görünəcək.
  Bunu geri qaytarmaq olmur." Buttons "Ləğv et" / "Elan et"; toast
  "Nəticələr elan olundu."
- Release is one-way and repeat-safe. Quizzes can't be released this way
  ("Viktorinanın nəticələri canlı oyunda elan olunur.").

## 12. Exam XP

- `examXP` (`model.go`): `round(5 + percent / 5)`, clamped to **5–25**, where
  percent = score / max score × 100. 0% → 5 XP, 50% → 15 XP, 100% → 25 XP.
  Same curve as the mini-games.
- Paid **once**, when the attempt is fully graded **and** results are visible
  (immediately, or at "Nəticələri elan et"). Written to the family's XP ledger
  (`xp_transactions`, reason "İmtahan: <title>", source `exam_attempt` keyed by
  the attempt id, so a retry can't pay twice).
- Hidden results also hold back the XP (its amount would reveal the score).
- Live quizzes give **no XP** (players are anonymous).

---

## 13. Live quiz ("Viktorina")

Backend hub `quiz.go` (in memory), handlers `quiz_handlers.go`; frontend
`components/exam/QuizHost.tsx`, `pages/QuizPlayPage.tsx`,
`components/exam/DoublePoints.tsx`, `components/exam/TimeBar.tsx`,
`lib/quizService.ts`.

### Authoring
- Same editor, `kind: "quiz"`: only "Tək düzgün cavab" and "Bir neçə düzgün
  cavab"; each question has "Vaxt" (5–120 s, default 20) and an optional "2×
  xal" toggle; no points field, no time limit for the whole quiz, no open
  questions.
- Quizzes have no publish/assign step in the UI: "Canlı başlat" starts a game
  directly. Page hint: "Viktorinanı canlı başladın: uşaqlar ekrandakı QR kodu
  skan edib və ya PIN yazıb hesabsız qoşulur."
- Switches (editor "Nəticələr" box):
  - "Hər sualdan sonra düzgün cavabı və xalları göstər" (default on): "Kahoot
    kimi: hər sualdan sonra düzgün cavab və liderlər." / off: "Oyun boyu nə
    düzgün cavab, nə xal, nə də sıra görünür."
  - "Vaxt bitəndə avtomatik növbəti suala keç" (default off): on — "Vaxt
    bitəndə (və ya hamı cavab verəndə) nəticə 5 saniyə göstərilir, sonra
    növbəti sual özü başlayır."; off — "Vaxt bitəndə oyun dayanır; növbəti
    suala siz keçirsiniz."
  - "Sonda nəticələri və bütün cavabları avtomatik göstər" (default on): off —
    "Oyun bitəndə nəticələr gizli qalır; siz ekranda "Nəticələri elan et"
    basanda görünür."
- "Keçirilmiş oyunlar" lists the last 50 finished games: title, date, "N
  oyunçu", and the top 3 (🥇🥈🥉 nickname (score)).

### Hosting (big screen)
1. "Canlı başlat" creates a session with a 6-digit PIN (never starting with
   0) and opens `/admin/quiz/:id` or `/muellim/quiz/:id`.
2. Lobby: a QR code for `<site>/quiz/<PIN>` with "Kameranı QR koda tutun", "və
   ya açın: <site>/quiz", the PIN ("PIN 123456"), "N sual · Oyunçular
   qoşulduqca burada görünəcək. Hamı hazır olanda başladın.", "Oyunçular
   gözlənilir...", button "Başlat".
3. Question: "Sual i / n", the text, a seconds counter, the green time bar,
   "N / M cavab verib", "Bir neçə düzgün cavab var" for multiple. Button
   "Cavabları göstər" reveals early.
4. Reveal: answer counts per option, correct marks (if shown), top-5
   leaderboard; "Növbəti sual" or "Nəticələr" (or the auto-advance line
   "Növbəti sual N saniyəyə başlayır…"). Hidden mode: "Düzgün cavablar və
   xallar sonda göstəriləcək".
5. End: "Qaliblər" podium and "Düzgün cavablar" review; or, if hidden, "N
   oyunçu iştirak etdi. Nəticələr və düzgün cavablar hələ gizlidir — hazır
   olanda elan edin." with "Nəticələri elan et". "Panelə qayıt" goes back.
- "Bitir" (header) ends the game at any time (answers already given in the
  current question are counted).
- The host screen follows the same reveal switches as the phones (it is
  usually projected).

### Playing (anonymous, phone)
1. Open `/quiz` ("Viktorinaya qoşul" — "Ekrandakı oyun PIN-ini yaz",
   placeholder "PIN") or scan the QR (goes to `/quiz/<PIN>`). Wrong length:
   "PIN 6 rəqəmdir."
2. Type a nickname ("Oyunda görünəcək adını yaz", placeholder "Ad", 2–20
   characters) and press "Qoşul".
3. Lobby: "Qoşuldun, <ad>! 🎉" — "Adını ekranda gör. Müəllim başladanda sual
   burada çıxacaq." and "N oyunçu qoşulub".
4. Question: tap an option (single) or select all and press "Göndər (N)"
   (multiple: "Bir neçə düzgün cavab var — hamısını seç, sonra göndər.").
   Then "Cavab qəbul olundu!" — "Digərlərini gözləyirik...".
5. Reveal: "Düzdür!" with "+points" (and a "2×" tag), "Səhvdir", or "Vaxt
   bitdi". Hidden mode: "Cavabın qəbul olundu" / "Vaxt bitdi" and "Düzgün
   cavablar və xallar sonda göstəriləcək."
6. End: medal and "<N>-ci/cü/… yer" (e.g. "3-cü yer"), "<ad> · X xal",
   leaderboard, "Cavabların" review with "Düzgün: …" and "· cavab vermədin";
   button "Yeni oyuna qoşul". Hidden: "Viktorina bitdi!" — "Nəticələr müəllim
   elan edəndə burada görünəcək." (the phone waits and updates by itself).
- The player token is kept in sessionStorage per PIN, so a refresh rejoins
  the same player.

### Rules and numbers (`quiz.go`, `model.go`)
- **Points by speed:** a correct answer earns
  `round(1000 × (1 − 0.5 × elapsed/limit))`, i.e. **500–1000**; instant = 1000,
  at the last moment = 500. Wrong or no answer = 0.
- **Double points ("2× xal"):** a correct answer is ×2 (1000–2000).
- **All-or-nothing in the quiz:** multiple choice must match the correct set
  exactly; single must have exactly one pick. (Exams give partial credit;
  quizzes don't.)
- One answer per question ("Artıq cavab vermisiniz."). Answers are accepted
  up to the limit + 0.5 s ("Vaxt bitdi.").
- When every player has answered, the question is revealed at once.
- **Bomb intro:** a double-points question first shows a 4-second intro
  (phase `intro`, `introDuration`) on the host screen and phones: the bomb
  drops in, the fuse burns, it explodes and "2× İKİQAT XAL!" appears; the
  question's timer starts only after it. Then the question has a "2× xal"
  badge.
- **Auto-advance:** the reveal stays 5 s (`revealPause`), then the next
  question starts, or the game ends after the last one. The host can still
  move on earlier.
- **Time bar:** a green bar empties under the question on both screens,
  timed from the server's remaining time.
- Ranking: by score; equal scores share a rank; join order breaks display
  ties. Leaderboard during the game: top 5.
- Max 100 players ("Viktorina doludur (ən çox 100 oyunçu)."). Nicknames are
  unique ignoring case ("Bu ad artıq götürülüb, başqa ad seçin."); "Ad 2–20
  simvol olmalıdır.". Join attempts are rate-limited (30 per minute per
  client): "Çox cəhd edildi. Bir az sonra yenidən yoxlayın."
- Late joiners can join until the game ends and start at 0.
- Other errors: "Bu PIN ilə aktiv viktorina tapılmadı." (404), "Viktorina
  artıq bitib." (410), "Oyunçu tapılmadı, yenidən qoşulun.", "Hazırda sual
  yoxdur.", "Bu addım indi mümkün deyil.", "Yalnız viktorina canlı keçirilə
  bilər.", "Viktorinada sual yoxdur.", player screen "Bu oyun artıq bitib və
  ya tapılmadı." with "Yenidən qoşul"; host "Bu oyun artıq yoxdur.".
- **Live updates:** long-polls (`?after=<version>`, up to 25 s each), not
  websockets. On a lost connection the phone retries every 2 s or at once
  when back online, and catches up; missed questions score 0; the score is
  kept. Banner: "Bağlantı kəsildi, yenidən qoşulur… Xalların saxlanılıb."
  (player) and "Bağlantı kəsildi, yenidən qoşulur… Oyun serverdə davam edir:
  suallar vaxtı bitəndə özü açılır." (host).
- **In memory:** running games live in the server's memory (one instance). A
  server restart loses running games. Finished games stay viewable 30 minutes;
  idle games are dropped after 3 hours. Only nicknames, scores and ranks are
  saved to the database when a game ends.

---

## 14. What the app does NOT do

- No question images, audio, formulas, per-option explanations, tags or
  difficulty levels; no question bank or random question order/shuffling.
- No negative marking (except that wrong picks cancel right picks within one
  multiple-choice question, never below 0).
- No open questions in quizzes; no partial credit in quizzes; no XP from
  quizzes; no quiz accounts.
- No retakes: one attempt per child per assignment.
- No regrading or editing a grade after saving; no un-release of results.
- No editing questions of a started exam (use "Kopyala").
- No rescheduling an assignment; no deleting an assignment someone started.
- No admin classes; teacher exams can't go to all children; admin exams can't
  go to a class.
- No blocking of tab/app switching (only detection); no full screen on
  iPhone Safari.
- No email/push notifications about exams or results.
- Live quizzes don't survive a server restart.
- Parents can't see a class's join code after joining, and can't take exams.
- LLM help: per the service notes, generated questions and suggested grades
  are planned in a separate assistant service; a suggestion never becomes a
  grade or XP without the author confirming it. No such feature exists in the
  exam code today.

---

## 15. Realistic questions and answers

**Exams (child/parent)**
1. *İmtahanı neçə dəfə yaza bilərəm?* — Bir dəfə. Hər təyinat üçün bir cəhd
   var; təhvil verəndən sonra cavabları dəyişmək olmur.
2. *İnternet kəsilsə cavablarım itəcək?* — Xeyr. Cavablar hər dəyişiklikdən
   1,5 saniyə sonra serverdə, həm də cihazda saxlanılır; bağlantı bərpa
   olunanda avtomatik göndərilir.
3. *Vaxt bitəndə nə olur?* — İmtahan avtomatik təhvil verilir; server vaxtında
   saxlanılmış cavabları qəbul edir (30 saniyə əlavə möhlətlə).
4. *Çox seçimli sualda birini düz tapsam bal alıram?* — Bəli, imtahanda qismən
   bal var: (düz seçimlər − səhv seçimlər) / düz variantların sayı × bal, 0-dan
   az olmur.
5. *Niyə balımı görmürəm?* — Ya müəllim açıq cavabları hələ yoxlayır
   ("Yoxlanılır"), ya da nəticələr gizlidir və "Nəticələri elan et" basılana
   qədər görünməyəcək.
6. *İmtahandan nə qədər XP qazanıram?* — round(5 + faiz/5), 5 ilə 25 arası:
   100% = 25 XP, 50% = 15 XP. XP bir dəfə, nəticə görünəndə yazılır.
7. *İmtahan panelində tabı dəyişsəm nə olur?* — Xəbərdarlıq çıxır və çıxış
   sayılır; 3-cü çıxışda imtahan avtomatik təhvil verilir.
8. *Müəllimin imtahanı İmtahan panelində niyə yoxdur?* — İmtahan paneli yalnız
   SİMART-ın (admin) imtahanlarını göstərir; müəllim imtahanları ailə
   tətbiqindəki "İmtahanlar" bölməsindədir.
9. *Uşağımı sinfə necə qoşum?* — Tənzimləmələr → "Siniflər və imtahanlar":
   uşağı seçin, müəllimin 6 simvollu kodunu yazın, "Qoşul" basın. Kiçik hərf və
   tire problem deyil.
10. *"Bu kodla sinif tapılmadı" nə deməkdir?* — Kod səhvdir, sinif silinib və
    ya müəllim yeni kod yaradıb (köhnə kod işləmir).

**Authors (teacher/admin)**
11. *Başlanmış imtahanın sualını necə dəyişim?* — Dəyişmək olmur; "Kopyala" ilə
    redaktə oluna bilən nüsxə yaradıb onu təyin edin.
12. *Açıq cavaba yarım bal verə bilərəm?* — Bəli, 0 ilə sualın balı arasında
    istənilən bal (məs. 2,5); rəy istəyə bağlıdır və uşaq onu görür.
13. *Bir sualda neçə variant ola bilər?* — 2-dən 6-ya qədər; tək cavablı
    sualda düz bir doğru, çox cavablıda ən azı bir doğru variant.
14. *Başlama vaxtı qoysam uşaq nə görür?* — İmtahan "Gələcək" olur, son 24
    saatda geri sayım göstərilir, vaxt çatanda özü açılır.
15. *Admin imtahanını sinfə təyin edə bilərəmmi?* — Xeyr. Admin imtahanı bütün
    uşaqlara (istəsə 3–18 yaş aralığı ilə) təyin olunur; sinif yalnız
    müəllimlər üçündür.

**Live quiz**
16. *Viktorinaya necə qoşulum?* — QR kodu skan edin və ya /quiz səhifəsində
    6 rəqəmli PIN-i yazın, sonra 2–20 simvollu ad seçin. Hesab lazım deyil.
17. *Xallar necə hesablanır?* — Düz cavab sürətə görə 500–1000 xal verir;
    "2× xal" sualında iki qat (1000–2000). Səhv cavab 0.
18. *Çox seçimli viktorina sualında yarım xal var?* — Xeyr, viktorinada bütün
    düz variantları dəqiq seçmək lazımdır, əks halda 0.
19. *Bomba animasiyası nədir?* — İkiqat xal sualından əvvəl 4 saniyəlik giriş;
    sualın vaxtı ondan sonra başlayır.
20. *Viktorinadan XP qazanılır?* — Xeyr, oyunçular anonimdir, XP verilmir.
21. *Server yenidən başlasa oyun nə olur?* — Davam edən oyun itir (oyun
    yaddaşda saxlanılır); yalnız bitmiş oyunların nəticələri saxlanılır.

---

## 16. Uncertain / not verified here

- Exact UI wording inside `ResultsModal.tsx` status/score columns beyond the
  headers quoted, and `AttemptReview.tsx`'s correct-mark labels other than
  "Seçilib", were not all read line by line.
- `CLAUDE.md` mentions sessionStorage for exam answers; the code keeps the
  local backup in **localStorage** (`ExamTakePage.tsx`, key
  `simart-exam-draft-<attemptId>`).
- Quizzes are saved as "draft" in the database and can be hosted while draft
  (the API doesn't check `status` for quizzes); the UI shows no publish step
  for quizzes.
