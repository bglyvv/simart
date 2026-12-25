# SİMART backend (Go, microservices)

The Go rewrite of the original ASP.NET Core backend. It was migrated
**incrementally**: each service took over its part of the API while a gateway
sent everything not yet ported to the .NET backend. **Every route is ported.**
The .NET backend was retired on 2026-11-30: its code is in git history up to
commit `ae8b65a`, and its Render service is deleted. The frontend talks only
to the gateway.

```
                     ┌──────────────────────────── gateway :8080 ────────────────────────────┐
  frontend ──HTTPS──►│ CORS · request ids · routing by path prefix · optional .NET fallback  │
                     └──┬────────────┬──────────────┬────────────────┬────────────────┬──────┘
                        │            │              │                │                │
              /api/identity/*  /api/books/*   /api/habits, focus,  /api/content/*  /api/partners/*
              logins, admin    /api/contact/* leagues, wallet,     playlists,      vouchers,
              account dir.     admin inbox    games, social,       YouTube sync    reward proposals
                        │            │        watch progress       │                │
                        ▼            ▼              ▼                ▼                ▼
                 identity :8081  site :8082   family :8084     content :8085   partners :8086
                        └────────────┴──────────────┼────────────────┴────────────────┘
                                                    ▼
                                    Neon Postgres (shared, same tables)
```

A sixth service, **exam** (:8087), serves `/api/exams*`, `/api/exam-*`,
`/api/classes*` and `/api/quiz*` (see "Exam module" below), a seventh,
**chat** (:8088), serves `/api/chat*` (see "Teacher messaging" below), an
eighth, **lesson** (:8089), serves `/api/lessons*` (see "Live lessons"
below), and a ninth, **mail** (:8090), serves `/api/mail*`
(see "Mail (shared inbox)" below). In production all nine run in one process (`cmd/all`, see
"Deploying").

## Services

| Service | Owns (tables) | Routes |
|---|---|---|
| **gateway** | — | everything; routes by prefix (optional `LEGACY_URL` fallback, unused now) |
| **identity** — accounts | `families`, `parents`, `children`, `child_profile_change_requests`, `password_reset_tokens`, `admins`, `partners`, `teachers`, `guide_progress` | `/api/identity/*`, `POST /api/admin/login`, `POST /api/partners/login`, `POST /api/partners/signup`, `/api/admin/partners*`, `/api/teachers/*`, `/api/admin/teachers*`, `/api/admin/families*`, `/api/admin/admins*`, `POST /api/admin/me/password`, `PATCH /api/admin/parents/{id}`, `PATCH /api/admin/children/{id}` |
| **site** — the public website (index page) | `books`, `book_authors`, `book_store_links`, `book_images`, `contact_messages` | `/api/books*`, `POST /api/contact/messages`, `/api/admin/contact-messages*` |
| **family** — the parental-control dashboard | `habit_categories`, `habit_tasks`, `habit_task_assignments`, `habit_task_questions`, `habit_task_question_options`, `habit_progress`, `habit_completions`, `xp_transactions`, `focus_sessions`, `screen_time_entries`, `rewards`, `reward_redemptions`, `donation_campaigns`, `wallet_transactions`, `games`, `game_results`, `game_sessions`, `social_posts`, `post_likes`, `social_comments`, `comment_likes`, `watch_progresses` | `/api/habits*`, `/api/focus*`, `/api/leagues*`, `/api/wallet*`, `/api/games*`, `/api/social*`, `/api/content/children/*` (watch progress) |
| **content** — videos (always played from YouTube) | `playlists`, `videos` | `/api/content/*` (playlists, sync and review, delete/restore, move) |
| **partners** | `vouchers`, `reward_proposals`, `reward_proposal_events` | `/api/partners/vouchers*`, `/api/partners/reward-proposals*`, `/api/admin/reward-proposals*` (partner login is identity's) |
| **chat** — teacher messaging | `chat_conversations`, `chat_members`, `chat_messages` | `/api/chat/teacher/*` (teacher token), `/api/chat/children/{childId}/*` (family token, or the child's own token) |
| **lesson** — live lessons | `lessons`, `lesson_boards` | `/api/lessons/teacher/*` (teacher token), `/api/lessons/children/{childId}/*` (family token, or the child's own token) |
| **mail** — the shared inbox | `mail_admin_signatures`, `mail_shared_signature` (the mails themselves stay in the mailbox) | `/api/mail/*` (admin token) |
| **exam** — exams, classes, live quizzes | `exams`, `exam_questions`, `exam_options`, `classes`, `class_members`, `exam_assignments`, `exam_attempts`, `exam_answers`, `quiz_sessions`, `quiz_players` | `/api/exams*`, `/api/exam-assignments*`, `/api/exam-attempts*`, `/api/exam-children*`, `/api/exam-grading`, `/api/classes*`, `/api/quiz*` (teacher login is identity's) |

### Service boundaries

A service writes only to its own tables. The exceptions are deliberate and
listed here, so they can be removed as the migration finishes:

- **family reads `children`** (identity's) for every ownership check ("does
  this child belong to the caller's family?") and for avatars on the social
  feed. It's a narrow read-only query on each request; an HTTP call to
  identity each time wasn't worth the latency. If the databases are ever
  split, replace it with an identity API or a replicated projection.
- **family reads `parents`** (identity's), only `EXISTS(... family_id, is_deleted)`
  in the same query as the `children` read: whether a child's family has a
  parent, for the Social gate (child accounts, 2026-12-21). Read-only.
- **family reads `videos`** (content's) to turn a YouTube id into a video id
  for watch progress.
- **family writes `vouchers`** (partners'): a reward redemption or donation
  issues its QR voucher in the same transaction as the XP spend, so a voucher
  never exists without its payment. To remove it, move issuing to an outbox
  event the partners service consumes.
- **partners writes `rewards`** (family's): approving a reward proposal
  publishes it into the reward catalog in the same transaction. Same fix: an
  outbox event family consumes.
- **partners reads `children` and `reward_redemptions`**: a voucher shows the
  child's name, and a reward voucher can only be fulfilled once the parent
  approved the redemption.
- **exam reads `children`** (ownership, name, age for admin exams' age range,
  and `school` to show authors their students' school)
  **and `teachers`** (a class's teacher name for parents), and **writes
  `xp_transactions`** (family's): a finished exam's XP is paid in the same
  transaction that marks the attempt graded, keyed by the attempt id so it is
  paid once. Same fix as above if the databases are split: an outbox event.
- **chat reads `classes` and `class_members`** (exam's; a teacher and a
  student may talk only while the student is in one of the teacher's
  classes), **`teachers`** and **`children`** (identity's; names, avatars,
  ownership). Read-only; no writes outside its own tables.
- **lesson reads `classes` and `class_members`** (a lesson is for one of the
  teacher's classes; a student may join while they're in it), **`teachers`**
  and **`children`** (names, avatars, ownership). Read-only.
- **resources (`cmd/all`'s admin page, not a service) reads only Postgres's own
  catalogs** (sizes, connection counts, row estimates), plus a bare `count(*)` of
  small tables without an estimate, whichever service owns them. It
  gets the live quiz and lesson counts from exam and lesson in memory
  (`LiveCounts`).
- **mail touches no other service's tables.** Its signature rows are keyed by
  the admin id from the token; it never reads `admins`.

### Improvements over the .NET behaviour

- **No double spending.** Redeeming, donating and completing a habit run in
  one transaction behind a per-child advisory lock
  (`pg_advisory_xact_lock`). In .NET the balance check and the spend were
  separate steps, so two simultaneous redeems could both pass the check.
- **Atomic multi-row writes.** Deleting or restoring a playlist (with its
  videos), importing a YouTube playlist and every reward-proposal step (status
  + history event + published reward) each run in one transaction.
- **A malformed video duration** in `POST /api/content/videos` is a 400, not a
  500 (.NET threw a `FormatException`).
- **One database round trip per statement** (pgx `QueryExecModeExec`, like
  Npgsql). pgx's default prepares each new statement per connection first,
  which doubled write latency against the distant Neon region.

## Compatibility with the .NET backend

- **Same database and tables.** The tables from before 2026-12 were created by
  the .NET backend's EF Core migrations (now only in git history); the Go
  services don't change them. Tables added since are created by the services'
  own SQL migrations (`internal/platform/migrate`, see "Migrations").
- **Same API.** Paths, status codes, JSON shapes (camelCase) and error bodies
  (`{"error": "..."}`, English or Azerbaijani exactly as before) match. Empty
  401/403/404 bodies match too. Before .NET was removed, 270 parity checks
  compared both backends side by side, all passing (the scripts are in git
  history at `ae8b65a`, `backend-go/scripts/`).
- **Same derived values.** Social handles use the same word list and the same
  GUID byte order as .NET's `Guid.ToByteArray()`; game XP, the habit streak
  bonus and the weekly streak follow the same formulas. Times are returned in
  UTC.
- **Same password hashes.** `internal/platform/password` reads and writes
  ASP.NET Core Identity's PBKDF2 format (v3: HMAC-SHA512, 100,000
  iterations). Accounts made by either backend log in on both.
- **Same tokens.** HS256, the same signing key, issuer and audience, `sub` +
  `email` + one of `familyId` / `adminId` / `partnerId`. A token from either
  backend works on both.
- **Legacy author columns.** `books.author_*` are still written (mirroring the
  first author) so the deployed .NET fallback keeps reading valid rows.

## Running locally

Needs Go 1.25+. From this folder:

```bash
cp .env.example .env        # then fill in DATABASE_URL and JWT_SIGNING_KEY
```

The quickest way is the whole backend in one process (the gateway on
`GATEWAY_PORT`, default 8080; the services on free loopback ports):

```bash
go run ./cmd/all
```

Or as separate processes, closer to a split deployment. Build them, then
start each in its own terminal (`.env` is read from the working directory):

```bash
go build -o bin/ ./cmd/...
```

```bash
./bin/identity
```

```bash
./bin/site
```

```bash
./bin/family
```

```bash
./bin/content
```

```bash
./bin/partners
```

```bash
./bin/gateway
```

Check everything is up:

```bash
curl http://localhost:8080/readyz
```

`frontend/.env.development` points `npm run dev` at the gateway
(`http://localhost:8080`).

Or with Docker (only the gateway is published):

```bash
docker compose up --build
```

**Windows note:** Windows may reserve a port range (check with
`netsh interface ipv4 show excludedportrange protocol=tcp`). If a service
can't bind, set its `*_PORT` (and the matching `*_URL` for the gateway) in `.env`.

## Configuration

All settings are environment variables; see `.env.example`. A container host
such as Render sets `PORT`, which wins over the per-service `*_PORT`.

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | all but gateway (optional for mail: only signatures need it) | the shared Neon DB; add `channel_binding=disable` |
| `JWT_SIGNING_KEY` | all but gateway | must equal the .NET backend's `Jwt:SigningKey` |
| `JWT_ISSUER`, `JWT_AUDIENCE` | all but gateway | default `SimartBackend` / `SimartFrontend` |
| `YOUTUBE_API_KEY` | content | YouTube Data API v3; sync / verify / import need it. Without it publish dates stay empty (see "Latest videos") |
| `RESEND_API_KEY`, `RESEND_FROM_ADDRESS`, `FRONTEND_BASE_URL` | identity | password-reset email |
| `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD` | identity | optional: creates the admin when no admin has that email; that admin's password can't be changed in the app, and without the variable `admin@simart.az` is the protected one (set both on a new database, or it has no admin) |
| `SEED_DEMO_CAMPAIGNS` | family | optional, default off: `1` seeds the two demo donation campaigns on a database without any |
| `CONTACT_RATE_LIMIT`, `CONTACT_RATE_WINDOW` | site | default 5 per `15m` per client |
| `IDENTITY_URL`, `SITE_URL`, `FAMILY_URL`, `CONTENT_URL`, `PARTNERS_URL`, `EXAM_URL`, `CHAT_URL`, `LESSON_URL`, `MAIL_URL` | gateway | the services' base URLs (ignored by `cmd/all`) |
| `LEGACY_URL` | gateway | optional fallback for unmatched routes; unset since .NET was retired |
| `INTERNAL_TOKEN` | all | shared secret: the gateway adds it, services require it (empty = off) |
| `CORS_ALLOWED_ORIGINS` | gateway | comma-separated |
| `LESSON_TURN_URLS`, `LESSON_TURN_USERNAME`, `LESSON_TURN_CREDENTIAL` | lesson | optional TURN relay for students on strict networks (STUN only without it) |
| `MAIL_USERNAME`, `MAIL_PASSWORD` | mail | the mailbox login; without them every mail endpoint answers 503 `not_configured` |
| `MAIL_IMAP_ADDR`, `MAIL_SMTP_ADDR` | mail | default `mail.your-server.de:993` (TLS; `:143` = STARTTLS) and `mail.your-server.de:587` (STARTTLS; `:465` = TLS) |
| `MAIL_FROM_NAME`, `MAIL_FROM_ADDRESS` | mail | sender, default `SİMART` and `MAIL_USERNAME` |
| `RENDER_API_KEY` | `cmd/all` | optional: Render's part of the admin page «Resurslar»; a read-only, single-workspace key |
| `RENDER_SERVICE_ID`, `RENDER_GIT_COMMIT` | `cmd/all` | set by Render itself: the service to report on, the deployed version |
| `MAIL_INSECURE_LOCAL` | mail | `1` = no TLS; refused unless both addresses are loopback (for `cmd/devmail`) |

## Migrations

`internal/platform/migrate` applies a service's SQL files at start-up. Each
service embeds its own (`//go:embed migrations/*.sql`): `identity` has
`0001_teachers.sql`, `0002_guide_progress.sql` (the guide tour's "already seen" state) `0003_child_accounts.sql` (child logins, invite codes, retired families), `0004_child_school.sql` (the child's school), `0005_parent_pin_optional.sql` (parent PIN optional) `0006_teacher_status.sql` (teacher signup status) and `0007_teacher_password_reset.sql` (`password_reset_tokens.teacher_id`), `0008_partner_signup.sql` (partner status, phone, business type, `password_reset_tokens.partner_id`), `0009_admin_token_version.sql` (`admins.token_version`), `exam` has `0001_exam.sql` and
`0002_visibility_and_focus.sql`, `0003_quiz_auto_advance_double_points.sql` and
`0004_assignment_starts_at.sql`, `chat` has `0001_chat.sql`, `lesson` has `0001_lesson.sql`, `mail` has `0001_signatures.sql`, `content` has `0001_video_published_at.sql` (`videos.published_at`), `family` has `0001_game_difficulty.sql` (adds a column to the .NET-era `game_results`) and `0002_game_sessions.sql` (game time), `0003_habit_catalog.sql` (the approved habit catalog) `0004_habit_questions.sql` (habit questions) `0005_habit_progress.sql` (habit parts) and `0006_habit_more_icons.sql` (icons for the other 15 habits). Files run in name order, each
in one transaction under an advisory lock, and are recorded in
`schema_migrations (service, version)`, so each runs once even when several
processes start together. To change the schema, add the next numbered file
(`0002_...sql`) to the owning service; never edit an applied one. The tables
from the .NET era come from the baseline (below), which runs before every
service's own migrations.

## Empty database: baseline and seed data

The backend can start on a completely empty Postgres database (a new Neon
project, for example) and end up with the full schema and the app's static
data. On the existing database, and on a pg_dump copy of it, all of this is
a no-op.

**Baseline schema** (`internal/platform/baseline`, applied by `app.Load`, so
by every command, before any service's migrations):
- `0000_dotnet_schema.sql` creates the 35 tables the removed .NET backend made
  with EF Core (`families`, `parents`, `children`, `habit_*`, `books*`,
  `playlists`, `videos`, `rewards`, `games`, `partners`, ...), with their
  constraints, indexes and foreign keys, exactly as they stood before the
  first Go migration. It was generated from `pg_dump --schema-only` of the
  live database with the Go migrations' tables, columns and indexes taken
  out. `__EFMigrationsHistory` is left out (nothing reads it).
- `0001_dotnet_seed.sql` inserts the habit category `physical` with its live
  id; `family/0003_habit_catalog` then renames it and adds the catalog.
- They are recorded as service `baseline` in `schema_migrations`.
  `migrate.ApplyBaseline` decides once: if no `baseline` version is recorded
  yet and `public.families` already exists, every baseline file is only
  recorded, never run. Otherwise the files run like any migration. A later
  baseline file would run normally, but don't add one: change the schema in
  the owning service.
- Then the services' migrations run unchanged on top. Checked on 2026-12-22:
  an empty Postgres 18 ends with a `pg_dump --schema-only` identical to the
  live database's, apart from `__EFMigrationsHistory`.

**Seed data** (each written at start-up only when its table has no rows at
all, deleted rows included, so an admin's edits and deletions are never
undone; rows go in with `ON CONFLICT DO NOTHING` and the live ids):

| Data | Where | Source |
|---|---|---|
| The admin | identity | `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` (no credentials in the repo) |
| Habit catalog: 3 categories, 23 tasks with notes, XP, parts and icons | family migrations `0003`–`0006` (+ baseline `0001`) | the migration SQL |
| 6 games | `family.SeedCatalogs` | `internal/family/seed/games.jsonl` |
| 4 league rewards, `partner_id` empty | `family.SeedCatalogs` | `internal/family/seed/rewards.jsonl` |
| 2 donation campaigns, only with `SEED_DEMO_CAMPAIGNS=1` | `family.SeedCatalogs` | `internal/family/seed/donation_campaigns.jsonl` |
| 5 books, 6 authors, 19 images (no store links) | `site.SeedBooks` | `internal/site/seed/*.jsonl`, bytes in `seed/images/<id>.<ext>` |
| 5 playlists, 54 videos (soft-deleted ones still deleted, `deleted_by` empty) | `content.SeedLibrary` | `internal/content/seed/*.jsonl` |

Not seeded: families, parents, children, teachers, the demo partner accounts
(no Go code creates them), exams, classes, posts and every other user row.

The `.jsonl` files are the live rows on 2026-12-22, one `row_to_json` object
per line, inserted with `jsonb_populate_record` (`internal/platform/seed`), so
ids, timestamps and numbers come back exactly. A key missing from a line
becomes NULL, not the column default: when a migration adds a `NOT NULL`
column without a default to a seeded table, add it to the seed file too. To
refresh a seed, export the rows the same way (never the personal tables).

**Bringing up a new database:**
1. Create the empty database and set `DATABASE_URL` (Neon: add
   `channel_binding=disable`), `JWT_SIGNING_KEY`, and `ADMIN_SEED_EMAIL` /
   `ADMIN_SEED_PASSWORD` for the first start.
2. Start the backend (`cmd/all`). The log shows the baseline, every
   migration, `seeded admin account`, `seeded the starter books`,
   `seeded catalogs` and `seeded the playlists and videos`.
3. `/readyz` lists every service `ok`. A second start logs none of these.

A copy of an existing database (pg_dump/restore) only gains the two
`baseline` rows in `schema_migrations` on its first start.

## Guide tour progress (identity)

The robot guide tour in the family app remembers, on the account, whether
the parent and each child have already finished or skipped it. Table
`guide_progress` (identity migration `0002`): one row per person, keyed by
`(subject, subject_id)` where `subject` is `parent` or `child` and
`subject_id` is the `parents.id` or `children.id` (so no foreign key), plus
`family_id`, `version` (1..1000), `status` (`completed`/`skipped`) and
`updated_at`. A PUT overwrites the row (latest write wins, even a lower
version). The frontend shows the tour when the stored version is missing or
lower than the tour's current version.

Both routes take a parent token for that family, or a child account's token
when `{familyId}` is the child's current family (since 2026-12-21; see "Child
accounts and linking"). A child sees and writes only its own entry: GET
returns `parent: null` and its own row only; a PUT for `subject: "parent"` or
another child is an empty 403.

- `GET /api/identity/families/{familyId}/guide` → 200
  `{"parent": {"version", "status", "updatedAt"} | null, "children": [{"childId", "version", "status", "updatedAt"}]}`.
  Only existing entries are listed; soft-deleted (deactivated) children and
  parents are left out.
- `PUT /api/identity/families/{familyId}/guide` with
  `{"subject": "parent", "version": 2, "status": "completed"}` or
  `{"subject": "child", "childId": "<uuid>", "version": 1, "status": "skipped"}`
  → 204. `"parent"` means the calling parent (a family can have two; each
  has its own entry, and GET returns the caller's).

Errors: 401 no or invalid token; 403 a token for another family (or not a
family token); 404 a malformed family id, a family that doesn't exist or is
deactivated, or a child that isn't an active child of this family; 400 bad
JSON (a non-integer version included), a subject other than
`parent`/`child`, a missing or malformed `childId` for `child`, a version
outside 1..1000 or a status other than `completed`/`skipped` (English
messages; the frontend maps errors itself).

## Child's school (identity)

Since 2026-12-21 a child can have a school: the plain school name, picked in
the frontend from its region's list or typed after "Digər". Optional
everywhere.

**Schema** (identity migration `0004_child_school.sql`, applied to Neon on
2026-12-21 by a local run):
- `children.school text NULL`;
- `child_profile_change_requests.school_change boolean NOT NULL DEFAULT false`
  and `new_school text NULL` (older requests read as "doesn't change the
  school").

**Validation** (same everywhere): trimmed; empty or blank → `null`; more than
200 characters (counted as characters, not bytes) after trimming → 400
`{"error":"Məktəbin adı ən çox 200 simvol ola bilər."}`.

**Contract:**
- `POST /api/identity/child/signup` takes an optional `school`
  (string or null).
- `childDTO` has `school: string|null`, so it appears wherever a child is
  returned: child signup/login (`child.school`), `/me` for both kinds
  (`child.school`, `children[].school`) and
  `GET /api/identity/families/{familyId}/children`.
- `POST /api/identity/children/{childId}/profile-change-requests`
  `{newName, newAvatarEmoji, newSchool?}`: the name is required (send the
  current one when only the school changes); `newAvatarEmoji` is not (see
  "No avatar" below), so send the current avatar to keep it. Only a
  present `newSchool` key changes the school; `null` or `""` clears it; a
  missing key leaves it. A parentless child's request is applied at once;
  a linked child's is applied when a parent approves (reject changes
  nothing).
- The request DTO (the 201 above, `GET .../profile-change-requests/pending`
  for a child and for a family) gains `changesSchool: bool`,
  `currentSchool: string|null` and `newSchool: string|null`. `newSchool` is
  meaningful only when `changesSchool` is true (then `null` means "clear");
  it is `null` when the request leaves the school alone. `currentSchool` is
  the child's school now (in the 201 of an at-once change, the value before
  it).
- `PATCH /api/admin/children/{childId}` `{name, city, school?}`: the same
  present-key rule (missing → unchanged, `null`/`""` → cleared). Name and city
  stay required.
- `GET /api/admin/families` and `.../deactivated`: each `children[]` entry
  has `school`.

Others read it straight from `children.school` (exam, for teachers' class
rosters; see "Service boundaries").

**Verified:** unit tests (trimming, the 200-character limit, the present-key
JSON rule, the admin PATCH 400) and 27 live checks through a local gateway
(signup with/without/empty/too long; `/me`, child login, the family list;
at-once change, missing key, null clear, too long; linked request pending
with the DTO fields, nothing applied before approval, approve, approve
without the key, approve with `""`, reject). The admin PATCH and directory
weren't called live (no admin password); their SQL was run directly on a
test child. Test rows were deleted (0 left).

## Child accounts and linking (identity)

Since 2026-12-21 a child can have its own account (email, password and an
optional 4-digit PIN, see "Optional PIN" below) and is linked to a parent
by an invite code. A family
has at most 2 parents and any number of children; a child is in exactly one
family. Children created the old way (by a parent, no login) keep working in
their family; the old `POST /api/identity/families/{familyId}/children`
(add a child without a login) is **removed** (now 405).

**Schema** (identity migration `0003_child_accounts.sql`, applied to Neon on
2026-12-21 by a local run):
- `children`: `email`, `password_hash`, `invite_code` (all nullable; set only
  for a child with a login; email stored trimmed and lower-case).
- `parents`: `invite_code` (set at signup; parents from before get one the
  first time they ask for it).
- `families`: `retired_at`, `merged_into` (see "Retired families").
- Unique indexes: `lower(email)` among active parents, `lower(email)` among
  active children with an email, and `invite_code` on each table.
- `password_reset_tokens`: `parent_id` is nullable, new `child_id`; exactly
  one of them is set (widened to parent/child/teacher by `0007`, see
  "Teacher password reset (identity)").

**One email = one account.** Parent signup and child signup run in a
transaction that takes `pg_advisory_xact_lock` on the normalised email and
checks both tables, so two signups with one email at once give one 201 and
409s (checked: 4 at once → one 201). The per-table indexes back it up. A
reactivated family whose member's email was registered again meanwhile is a
409 (`Ailəni bərpa etmək olmur: …`).

**Invite codes:** 8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no
0/O/1/I/L), stored without a dash, returned as `XXXX-XXXX`. Input accepts any
case, spaces and dashes. Link URL: `{FRONTEND_BASE_URL}/qosul/{CODE}` (8
characters, no dash); the QR encodes it. Codes are permanent until their
owner regenerates (the old one stops working at once). Preview and link are
rate limited together: 20 per 10 minutes per account and 60 per 10 minutes
per client IP (in memory) → 429 `{"error":"Çox cəhd edildi. Bir az sonra yenidən yoxlayın."}`.

**Tokens:** a child account's token has `sub` = childId and a `childId`
claim, no familyId (see "Child account tokens" below). Every parent-only
identity endpoint refuses it (403), including `verify-pin`/`change-pin`
(they now check for a parent token first).

#### No avatar (2026-12-21)

A child may have no avatar ("none" in the signup avatar grid).
- **Child signup:** `avatarEmoji` may be empty, blank, `null` or missing.
  The old 400 `Avatar seçin.` is gone; the name is still required
  (`Ad tələb olunur.`).
- **Profile-change requests:** `newAvatarEmoji` may be `""`, blank, `null`
  or missing, which removes the avatar. The name is still required: a blank
  `newName` now gets 400 `Ad tələb olunur.` (was `Ad və avatar tələb
  olunur.`). Both the at-once change of a parentless child and a parent's
  approval write `""`. The request DTO's `newAvatarEmoji` is `""` then.
- **Admin child edit** (`PATCH /api/admin/children/{id}`) never touches the
  avatar; unchanged.
- **Storage:** `children.avatar_emoji`, `child_profile_change_requests
  .new_avatar_emoji` and `social_posts.avatar_emoji` are `text NOT NULL`;
  "no avatar" is stored as `""`, so no migration and every reader keeps
  working.
- **Where a child's avatar comes back as `""`** (the frontend draws its own
  fallback there):
  - identity: `childDTO.avatarEmoji` (child signup/login, `/me` for both
    kinds, `GET /api/identity/families/{id}/children`), the profile-change
    request DTO's `newAvatarEmoji` (the admin family directory has no
    avatar field);
  - family/social: `avatarEmoji` on posts (`GET /api/social/posts`, the
    create 201; frozen at posting), comments (list and create; read live),
    and `GET /api/social/leaderboard` entries;
  - chat: members' `avatarEmoji` in conversations, messages'
    `senderAvatar`, and the teacher's student list `avatarEmoji`
    (`coalesce(…, '')`);
  - lesson: participants' `avatarEmoji` in the live room state;
  - exam, partners, content, site: don't return a child's avatar.

### Endpoints

Errors are `{"error": "<Azerbaijani text>"}`; where the frontend needs to
branch there is also a `"code"`.

`childDTO` (also returned by `GET .../families/{id}/children`, which gained
the two last fields):
`{childId, familyId, name, avatarEmoji, gender, dateOfBirth, city, hasPin, hasLogin, email|null}`.
`avatarEmoji` is `""` for a child with no avatar (see "No avatar" below).

- `POST /api/identity/child/signup` (no token)
  `{name, email, password, pin?, avatarEmoji?, gender: "boy"|"girl", dateOfBirth: "YYYY-MM-DD", city}`
  (`avatarEmoji` empty, blank, `null` or missing = no avatar, stored as `""`;
  `pin` missing or `""` = no PIN, see "Optional PIN")
  → 201 `childAccountDTO` = `{childId, familyId, email, token, child: childDTO, linked: false, parents: []}`.
  Creates a new parentless family. 400 (first problem only):
  `Ad tələb olunur.` · `Düzgün e-poçt ünvanı daxil edin.` ·
  `Şifrə ən azı 6 simvol olmalıdır.` · `PIN 4 rəqəmdən ibarət olmalıdır.` ·
  `Cinsi seçin (oğlan və ya qız).` ·
  `Doğum tarixini daxil edin.` · `Doğum tarixi gələcəkdə ola bilməz.` ·
  `Şəhər tələb olunur.`; bad JSON or a malformed date `Invalid JSON body.`;
  409 `Bu e-poçt artıq qeydiyyatdan keçib.` (a parent or child has it).
- `POST /api/identity/child/login` `{email, password}` → 200 `childAccountDTO`
  (with `token`, `linked`, `parents: [{parentId, fullName}]`). 400
  `E-poçt və şifrə tələb olunur.`; 401 `Incorrect email or password.` (the
  same text as the parent login on purpose, also for a deactivated account).
  Parent and child logins are separate: each only finds its own kind.
- `POST /api/identity/signup` (parent): unchanged, except its 409
  (`Email '…' is already registered.`) now also covers a child's email, and
  `pin` is optional since 2026-12-22 (see "Optional PIN").
- `GET /api/identity/me` (parent or child token):
  - parent → `{kind: "parent", parentId, familyId, fullName, email, token, children: [childDTO], parents: [{parentId, fullName}]}`.
    `token` is always a fresh token: a link can move a parent into another
    family, and the old token still names the old one. `/me` works with that
    stale token (it looks the parent up by `sub`), so the frontend should
    replace its token from every `/me` and link/unlink response.
  - child → `{kind: "child", childId, familyId, email, child: childDTO, linked, parents}`
    (no token; a child token doesn't name a family, so it never goes stale).
  - 401 (empty) when the account has been deactivated; 403 for other token kinds.
- `GET /api/identity/invite` → `{code: "ABCD-2345", url: "…/qosul/ABCD2345"}`;
  `POST /api/identity/invite/regenerate` → a new `{code, url}`. Parent or
  child token; 403 otherwise.
- `GET /api/identity/invite/{code}` (parent or child token, rate limited) →
  `{kind: "parent"|"child", name}` (a parent's full name or a child's name).
  400 `Kod düzgün deyil. Kod 8 simvoldan ibarətdir, məsələn ABCD-2345.`;
  404 `Bu kodla hesab tapılmadı.`
- `POST /api/identity/link` `{code}` (rate limited): a child token with a
  parent's code, or a parent token with a child's code → 200, the caller's
  `/me` shape (with a fresh `token` for a parent). Let C be the child, FC its
  family, P the parent, FP P's family:
  - C already in FP → 409 `{"error":"Bu hesablar artıq bağlıdır.","code":"already_linked"}`.
  - FC has no parent → C moves into FP. FC is retired if nobody is left.
  - FC has 1 parent and FP has only P (no children, no other parent) → P
    moves into FC as its second parent; FP is retired.
  - FC has 2 parents → 409 `{"error":"Bu uşağın ailəsində artıq iki valideyn var.","code":"family_full"}`.
  - otherwise → 409 `{"error":"Bağlamaq mümkün deyil: hər iki hesabın artıq başqa üzvləri olan ailəsi var.","code":"both_have_families"}`.
  - a child token with a child's code → 400 `{"error":"Uşaq hesabını yalnız valideynin kodu ilə bağlamaq olar.","code":"wrong_code_kind"}`;
    a parent token with a parent's code → 400 `{"error":"Valideyn hesabını yalnız uşağın kodu ilə bağlamaq olar.","code":"wrong_code_kind"}`.
  - 400 malformed code, 404 unknown code (texts as in the preview).
- `POST /api/identity/families/{familyId}/children/{childId}/unlink` (parent
  token of that family) → 200 the parent's `/me` shape. The child moves into
  a new parentless family and keeps all its data. 403 (empty) another family
  or a child token; 404 `Uşaq tapılmadı.`; 409
  `{"error":"Yalnız öz hesabı olan uşağı ailədən ayırmaq olar.","code":"no_login"}`
  for a child without its own login.
- `POST /api/identity/forgot-password` `{email, kind?: "parent"|"child"|"teacher"|"partner"}`:
  `parent`, `child` and a missing kind find the **parent or child account that
  has the email**, whichever it is (since 2026-12-23): the picked kind is
  looked up first, then the other. An email is unique across the two, and
  people pick the wrong one. The token, the email and the link's `kind` follow
  the account found; the answer never shows that the kinds differed. There is
  no fallback to or from teachers and partners, whose emails may repeat a
  parent's. Link: `{FRONTEND_BASE_URL}/sifre-sifirla?token={token}&kind=parent|child`;
  every reset email has a line «Hesab növü: Valideyn | Uşaq | Müəllim |
  Partnyor», and for a parent or child tells them to pick that type at login. `kind: "teacher"` was added on 2026-12-22, see "Teacher password
  reset (identity)"; `kind: "partner"` too, see "Partner signup, approval
  and password reset (identity)". Still always 204 for an unknown email,
  rate-limited (429) since 2026-12-22. 400
  `kind 'parent', 'child', 'teacher' və ya 'partner' olmalıdır.` for another kind. The
  reset token row records which table; `POST /api/identity/reset-password`
  is unchanged for parent and child tokens.

**What a child token may call in identity** (its own child id only; another
child id is an empty 403): `POST /api/identity/children/{childId}/verify-pin`,
`.../set-pin` (a child must send `currentPin` when it has a PIN — 400
`Hazırkı PIN yanlışdır.` — and can't clear it: `newPin: null` → 400
`PIN 4 rəqəmdən ibarət olmalıdır.`; a parent can still set or clear without
the old PIN), `POST .../profile-change-requests`,
`GET .../profile-change-requests/pending`, the guide routes (see above),
`/me`, `/invite*`, `/link`.

**Profile changes of a parentless child** are applied at once: the 201
response has `status: "approved"`, and any older pending request (from
before an unlink) is closed as `rejected`. With a parent in the family they
stay `pending` until a parent approves, as before.

#### Optional PIN (2026-12-22)

The family gate was removed from the app, so PINs protect nothing in the
frontend and signup no longer asks for one.

- **Signup**, `POST /api/identity/signup` (parent) and
  `POST /api/identity/child/signup`: `pin` may be missing or `""`, and the
  account is created with no PIN (`pin_hash` NULL). Any other value must be
  exactly 4 digits (a blank `"    "` counts as malformed), and is stored as
  before, so older clients that still send a PIN keep working. Malformed →
  400 `PIN 4 rəqəmdən ibarət olmalıdır.` (the parent signup used to answer
  in English, `PIN must be exactly 4 digits.`). Responses are unchanged;
  a child's `hasPin` is `false` when signed up without one.
- **Schema:** identity migration `0005_parent_pin_optional.sql` drops
  `NOT NULL` from `parents.pin_hash`. `children.pin_hash` was already
  nullable.
- **`POST /api/identity/verify-pin`** (parent): a parent with no PIN gets
  200 `{"valid": true}` for any PIN, the same rule the child endpoint
  already had.
- **`POST /api/identity/change-pin`** (parent) `{currentPin, newPin}`:
  - `newPin` not 4 digits → 400 `PIN 4 rəqəmdən ibarət olmalıdır.`
    (was `PIN must be exactly 4 digits.`);
  - a parent with no PIN sets one without `currentPin` (it is ignored) → 204;
  - a parent with a PIN and a blank `currentPin` → 400
    `Hazırkı PIN tələb olunur.`; a wrong one → 400 `Hazırkı PIN yanlışdır.`
    (was `Incorrect current PIN.`).
- **Child PIN endpoints** (`.../children/{childId}/verify-pin`, `set-pin`)
  are unchanged: no PIN means always valid, and a child account with no PIN
  sets one without `currentPin`.
- Login, `/me`, linking and everything else never read the PIN.

### Moving people between families

A link runs in one transaction: it locks both `families` rows (in id order),
then the parent row, then the child row (the same family-before-members order
as the admin's deactivate), re-checks that neither moved since it read them
(retrying up to 3 times if they did), counts members, and moves. So two links
at once can't put a third parent into a family (checked: two lone parents
linking the same child at once → one 200, one 409).

What moves with a person: their `children`/`parents` row's `family_id` and
their own `guide_progress` row's `family_id`. Everything else about a child
is keyed by `child_id` (habits, XP, games, wallet, exams, chats, lessons,
watch progress, profile-change requests) and follows it. Checked across the
services' SQL: the only tables with a `family_id` are `children`, `parents`,
`guide_progress` and `habit_tasks`. **`habit_tasks.family_id`** (a parent's
custom habits) is deliberately **not moved**: those habits belong to the
family, not to a person. When a lone parent joins a child's family, their old
family (which had no children, so the habits were never used) is retired with
its custom habits; when a child is unlinked, the family's custom habits stay
with the family, and the child's past completions of them stay in its
history.

### Retired families

A family emptied by a link is soft-deleted (`is_deleted = true`,
`deleted_at`, `deleted_by = NULL`) with `retired_at` set and `merged_into` =
the family it went into. Being soft-deleted, it is out of every active read
(the admin's active list, ownership checks, `familyExists`). The admin's
deactivated list skips it (`retired_at IS NULL`), and reactivate gives 404 for
it. Logins are unaffected: they find the person, whose row already points to
the new family.

### Admin directory

`GET /api/admin/families` lists parentless (child-only) families too (they're
ordinary families), and each child in `children` now has `email` (null
without a login) and `hasLogin`.

### Not built / not verified

- Real email delivery (Resend) for a child's reset was not sent: the local
  check ran with no Resend key; the reset itself was checked with a token
  inserted into the database.
- The admin endpoints weren't called live (no admin password here); the
  directory's SQL was checked directly.
- The Social gate and the child-token checks in other services are theirs
  (see "Child account tokens and the Social gate").

## Teacher signup and approval (identity)

Added 2026-12-22. Decided by the user: **public teacher signup, but the
account can't log in until an admin approves it.** Admin-created teachers are
still active at once.

**Schema** (`identity/0006_teacher_status.sql`): `teachers` gains
`status text NOT NULL DEFAULT 'active'` (`pending` | `active` | `rejected`,
checked), `school text NULL`, `reviewed_at`, `reviewed_by`. Every existing
teacher becomes `active` through the default, and the old admin-create INSERT
doesn't name the column, so code from before the change behaves as before.

**Status and deactivation are separate.** `is_deleted` (deactivate /
reactivate, unchanged) sits on top of the status: a deactivated teacher fails
login with the plain 401 whatever its status, approve/reject treat it as not
found (404), and reactivating brings back the status it had. Deactivate and
reactivate work for any status.

**Email:** unique among teachers only (the existing case-sensitive unique
index on stored, lower-cased emails, `INSERT … ON CONFLICT DO NOTHING`, so two
signups with one email can't both succeed; no advisory lock is needed for a
one-table check). A teacher may share an email with a parent or child
account, as admin-created teachers always could: the logins and tokens are
separate. A rejected or deactivated teacher keeps the email (signup again →
409); the admin can approve a rejected one instead.

**Password:** at least 8 characters, the teacher rule already used by
admin-create and password change (stricter than the family's 6, since a
teacher reaches many children's results).

### `POST /api/teachers/signup` (public)

Body: `{"fullName", "email", "password", "school"?}`.
- 201 `{"status":"pending"}`. **No token.**
- 400 (`{"error"}`):
  - «Ad Soyad tələb olunur (ən çox 100 simvol).»
  - «Düzgün e-poçt daxil edin.» (one `@`, a dot in the domain, no spaces,
    ≤ 200 characters; trimmed and lower-cased before checking)
  - «Şifrə ən azı 8 simvol olmalıdır.»
  - «Məktəbin adı ən çox 200 simvol ola bilər.» (`school` is optional;
    blank → null)
- 409 `{"error":"Bu e-poçtla müəllim hesabı artıq var.","code":"email_taken"}`
- 429 «Çox cəhd edildi. Bir az sonra yenidən yoxlayın.» — 10 signups per
  client IP per hour (in memory, per process).

### `POST /api/teachers/login` (changed)

The password is checked first, so the order is:
1. no such (non-deactivated) teacher, or a wrong password → 401
   `{"error":"E-poçt və ya şifrə yanlışdır."}` (as before; never says whether
   the email exists or what its status is);
2. `pending` → 403 `{"error":"Hesabınız hələ admin tərəfindən təsdiqlənməyib. Təsdiqdən sonra daxil ola biləcəksiniz.","code":"pending_approval"}`;
3. `rejected` → 403 `{"error":"Müəllim hesabı üçün müraciətiniz təsdiq edilmədi. Ətraflı məlumat üçün bizimlə əlaqə saxlayın.","code":"rejected"}`;
4. `active` → 200, unchanged (`{teacherId, fullName, email, token}`).

### Admin

- `GET /api/admin/teachers[?deactivated=true][&status=pending|active|rejected]`:
  every non-deactivated teacher (or the deactivated ones), of every status
  unless `status` is given (a bad value → 400). Each row is now
  `{teacherId, fullName, email, school, status, createdAt, reviewedAt,
  deactivatedAt?}`; `createdAt` is the signup date, `school` and
  `reviewedAt` may be null. Order: by name, as before.
- `POST /api/admin/teachers` (admin-create): unchanged, creates `active`.
  Its email check is the signup's (a dot in the domain is now required).
- `POST /api/admin/teachers/{id}/approve` → 204. `pending` or `rejected` →
  `active` (the admin may change their mind). Already active → 409
  «Bu müəllim artıq təsdiqlənib.»
- `POST /api/admin/teachers/{id}/reject` → 204. Only `pending` → `rejected`.
  Active → 409 «Təsdiqlənmiş müəllimi rədd etmək olmaz. Hesabı deaktiv
  edin.»; already rejected → 409 «Bu müraciət artıq rədd edilib.»
- Both: unknown, malformed or deactivated id → 404; no token 401; a
  non-admin token 403. Each records `reviewed_at`/`reviewed_by`, under a row
  lock.

### Not built

- ~~Password reset for teachers~~: built, see "Teacher password reset
  (identity)" below. The admin reset (`POST /api/admin/teachers/{id}/password`)
  still works too.
- No email to the teacher on approve/reject, and no notification to the
  admin on a new signup.

## Teacher password reset (identity)

Added 2026-12-22. It reuses the family flow (same endpoints, same token
table, same Resend mailer) rather than a parallel one.

**Schema** (`identity/0007_teacher_password_reset.sql`):
`password_reset_tokens.teacher_id uuid NULL` (FK `teachers`, `ON DELETE
CASCADE`, indexed). The owner check `ck_password_reset_tokens_owner` becomes
`num_nonnulls(parent_id, child_id, teacher_id) = 1`. Code deployed before
this change only writes `parent_id`/`child_id`, which still passes.

### `POST /api/identity/forgot-password` `{"email", "kind": "teacher"}`

- Always 204, whether or not a teacher has the email (no enumeration).
- The email is trimmed, lower-cased and matched case-insensitively
  (`lower(teachers.email)`).
- A token is made and the email is sent for any **non-deactivated** teacher,
  whatever its status (`pending`, `active`, `rejected`). Resetting doesn't
  let a pending or rejected teacher in: login still checks the status.
  A deactivated teacher gets nothing (still 204).
- 400 as for the other kinds: `kind 'parent', 'child', 'teacher' və ya
  'partner' olmalıdır.` for an unknown kind, `A valid email is required.`
  for a malformed email. 500 if Resend fails or isn't configured (as for
  parents).
- Rate limit: shared by every kind, see "Forgot-password rate limit" below.

**The email** (Resend, the same `RESEND_API_KEY` / `RESEND_FROM_ADDRESS`):
subject «SİMART — Müəllim hesabınızın şifrəsini sıfırlayın», addressed
«Hörmətli {fullName},» with «siz», says the link lasts 1 hour and the new
password needs at least 8 characters. The link is

    {FRONTEND_BASE_URL}/sifre-sifirla?token={token}&kind=teacher

Parent and child links carry `kind=parent|child` since 2026-12-23 (older ones
have no `kind`). The token itself works without `kind`: the
server knows the owner from the token row; `kind` is only for the
frontend (e.g. to go to `/muellim/giris` afterwards).

### `POST /api/identity/reset-password` `{"token", "newPassword"}`

- A teacher (or partner) token needs the teacher rule: fewer than 8 characters → 400
  `{"error":"Şifrə ən azı 8 simvol olmalıdır."}`. Parent and child tokens
  (and unknown tokens) keep the old rule and text, `Password must be at least
  6 characters.`, so their answers are exactly as before.
- Otherwise as before: unknown, used or expired → 400 `This reset link is
  invalid or has expired.`; success → 204. The teacher's `password_hash` is
  set and the token marked used in one transaction. If the teacher was
  deactivated after asking, nothing changes (204, token left unused), as for
  parents.
- The password check now runs after the token lookup (it needs the token's
  owner); for a blank token the order is unchanged (`token is required.`).

## Partner signup, approval and password reset (identity)

Added 2026-12-22. Decided by the user: **public partner signup, and the
account can't log in until an admin approves it**, the same shape as
teachers. Signup asks for a business name, email, password, phone and
business type (no contact person).

**Schema** (`identity/0008_partner_signup.sql`; `partners` is a .NET-era
table with `id, name, email, password_hash, created_at`):
- `partners` gains `status text NOT NULL DEFAULT 'active'` (`pending` |
  `active` | `rejected`, checked), `phone text NULL`, `business_type text
  NULL`, `reviewed_at`, `reviewed_by`. The six demo partners (and any older
  row) become `active` with no phone or type, so nothing changes for them.
  The partners service only reads `partners.name` (in its proposal join), so
  it is unaffected; the business name is stored in `name`.
- `password_reset_tokens.partner_id uuid NULL` (FK `partners`, `ON DELETE
  CASCADE`, indexed); the owner check becomes
  `num_nonnulls(parent_id, child_id, teacher_id, partner_id) = 1`.
- **No email index:** uniqueness among partners (case-insensitive) is
  enforced by the signup transaction (advisory lock on the lower-cased email,
  then a check), because a unique index could fail on existing rows. A
  partner may share an email with a family or teacher account.
- **No deactivation** for partners (none existed before; a rejected
  application can't log in). Not built.

**Business types** (`businessType` slugs; the frontend owns the labels):

| slug | meaning |
|---|---|
| `bookstore` | kitabxana / kitab mağazası |
| `cafe` | kafe / şirniyyat |
| `bank` | bank |
| `toy_store` | oyuncaq mağazası |
| `education` | kurs / tədris mərkəzi |
| `entertainment` | əyləncə mərkəzi |
| `other` | digər |

The list is checked in code (`partnerBusinessTypes` in
`internal/identity/partner_signup.go`), not by the database.

### `POST /api/partners/signup` (public)

Body: `{"businessName", "email", "password", "phone", "businessType"}`, all
required.
- 201 `{"status":"pending"}`. **No token.**
- 400 (`{"error"}`), checked in this order:
  - «Biznesin adı tələb olunur (ən çox 100 simvol).» (trimmed)
  - «Düzgün e-poçt daxil edin.» (the teacher email rule; trimmed and
    lower-cased first)
  - «Şifrə ən azı 8 simvol olmalıdır.»
  - «Düzgün telefon nömrəsi daxil edin (7–20 rəqəm; yalnız rəqəmlər, +,
    boşluq, - və mötərizə).» — digits, spaces, `-`, `(`, `)` and a leading
    `+` only, 7–20 digits. Stored trimmed with inner spaces collapsed, e.g.
    `+994 50 123 45 67`.
  - «Biznesin növünü seçin.» (missing or unknown slug; slugs are
    case-sensitive)
- 409 `{"error":"Bu e-poçtla partnyor hesabı artıq var.","code":"email_taken"}`
  (any status, any case).
- 429 «Çox cəhd edildi. Bir az sonra yenidən yoxlayın.» — 10 signups per
  client IP per hour (in memory, per process).

### `POST /api/partners/login` (changed)

The email is now matched case-insensitively. Order:
1. unknown email or wrong password → **401 with an empty body** (as before);
2. `pending` → 403 `{"error":"Hesabınız hələ admin tərəfindən təsdiqlənməyib. Təsdiqdən sonra daxil ola biləcəksiniz.","code":"pending_approval"}`;
3. `rejected` → 403 `{"error":"Partnyor hesabı üçün müraciətiniz təsdiq edilmədi. Ətraflı məlumat üçün bizimlə əlaqə saxlayın.","code":"rejected"}`;
4. `active` → 200, unchanged (`{partnerId, name, email, token}`).

### Admin

- `GET /api/admin/partners[?status=pending|active|rejected]` → 200, every
  partner (or those with the status), ordered by name. A bad status → 400
  «status 'pending', 'active' və ya 'rejected' olmalıdır.» Each row:
  `{partnerId, businessName, email, phone, businessType, status, createdAt,
  reviewedAt}`; `phone`, `businessType` and `reviewedAt` may be null.
- `POST /api/admin/partners/{id}/approve` → 204: `pending` or `rejected` →
  `active`. Already active → 409 «Bu partnyor artıq təsdiqlənib.»
- `POST /api/admin/partners/{id}/reject` → 204: only `pending` →
  `rejected`. Active → 409 «Təsdiqlənmiş partnyoru rədd etmək olmaz.»;
  already rejected → 409 «Bu müraciət artıq rədd edilib.»
- Both: unknown or malformed id → 404; no token 401; a non-admin token 403.
  Each records `reviewed_at`/`reviewed_by`, under a row lock.

### Password reset (`kind: "partner"`)

As for teachers ("Teacher password reset (identity)" above):
- `POST /api/identity/forgot-password {"email","kind":"partner"}` → always
  204; sends for any partner of any status (login still checks it). Email
  matched case-insensitively.
- The email: subject «SİMART — Partnyor hesabınızın şifrəsini sıfırlayın»,
  «Hörmətli {businessName},», «siz», 1-hour link, 8-character note. Link:

      {FRONTEND_BASE_URL}/sifre-sifirla?token={token}&kind=partner

- `POST /api/identity/reset-password` with a partner token needs 8
  characters (400 «Şifrə ən azı 8 simvol olmalıdır.»), then sets the
  partner's password and marks the token used in one transaction.

## Admin accounts (identity)

Added 2026-12-23: admins manage admins. Every admin is a full admin, and there
is no signup. Code: `admins.go`, `internal/platform/auth/revoke.go`.

All routes need an admin token (empty 401 without one, empty 403 for any other
account). Other errors are `{"error": Azerbaijani, "code"}`.
Admin: `{id, fullName, email, active, isSelf, isSeed, createdAt}`.

| Route | Answer |
|---|---|
| `GET /api/admin/admins` | 200 `{admins:[Admin]}`, active first, then by name |
| `POST /api/admin/admins` `{fullName, email, password}` | 201 Admin; 400 `invalid`; 409 `email_taken` (any case, deactivated admins included) |
| `PATCH /api/admin/admins/{id}` `{fullName}` | 200 Admin; 400 `invalid`; 404 `not_found` |
| `POST /api/admin/admins/{id}/deactivate` | 204; 404 (also when already deactivated); 409 `cannot_deactivate_self`, `last_admin` |
| `POST /api/admin/admins/{id}/reactivate` | 204; 404 (also when already active) |
| `POST /api/admin/admins/{id}/reset-password` `{password}` | 204 (a deactivated admin's too); 400 `invalid`; 404; own id 409 `use_change_password`; seeded admin 409 `seed_admin_password` |
| `POST /api/admin/me/password` `{currentPassword, newPassword}` | 200 `{token}`; 400 `invalid`, `wrong_password`; 429 `rate_limited`; seeded admin 409 `seed_admin_password` |

- **Rules:** passwords need 8+ characters and not only spaces; names 1-100
  characters. An admin gets 10 wrong current passwords per 15 minutes.
- **Login** refuses a deactivated admin with the same 401 as a wrong password.
- **Login limit** (`POST /api/admin/login`): 10 failed attempts per client IP
  and 30 per email in 15 minutes, then 429 `rate_limited`, the same for known
  and unknown emails. Successful logins don't count. In memory, so a restart
  clears it. The trade-off of the email limit: someone who knows an admin's
  email and has 3 or more IPs can keep that admin from logging in, right
  password or not, for as long as they keep trying. Sessions already open keep
  working.
- **Writes** run one at a time under an advisory lock, and check again there
  that the caller is still active with a current token (else an empty 401). So
  two admins deactivating each other always leave one, and a request that
  slipped past the token check can't change anything.
- **Seeded admin:** `ADMIN_SEED_EMAIL` only ever inserts a missing row. A
  restart never brings back a deactivated admin or an old password.
- **The seeded admin's password can't be changed in the app** by anyone: both
  password routes answer 409 `seed_admin_password`, whatever the body, before
  checking or counting anything. It is the admin whose email is
  `ADMIN_SEED_EMAIL` (any case; `admin@simart.az` when unset), `isSeed` in the
  API. Renaming, deactivating and reactivating it work as for anyone. If its
  password leaks, deactivate it; a new password needs the database. Changing
  `ADMIN_SEED_EMAIL` moves the protection to that email.

**Access ends at once.** `admins.token_version` is written into each admin
token (`adminVersion`; absent means 0, so older tokens stay valid until
revoked). Deactivating, reactivating and changing or resetting a password raise
it, and `Tokens.Parse` refuses lower versions with 401. The lowest accepted
versions are in memory on the shared `auth.Tokens`: identity loads them before
serving and once more 5 minutes later (a deploy overlap), and requests never
query the database for it.

This works in `cmd/all`, one process, which is how production runs. **A service
run as its own process never sees revocations**, not even after a restart,
because only identity loads them: there a revoked token works until it expires
(7 days). Before splitting the services or running two instances, load the
versions in each process too.

The SQL tests need a throwaway Postgres on this machine (they make and drop
their own database, never use `DATABASE_URL`, and are skipped without it):

```bash
IDENTITY_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres go test -race ./internal/identity
```

## Forgot-password rate limit (identity)

Added 2026-12-22, for every `kind`. After the 400 checks, each
`POST /api/identity/forgot-password` counts against **20 per client IP per
hour** and **5 per email per hour** (the trimmed, lower-cased email, across
kinds). Over either → 429 `{"error":"Çox cəhd edildi. Bir az sonra yenidən
yoxlayın."}`. Requests count whether or not the email has an account, so a
429 says nothing about registration. Normal requests still get 204. In
memory, per process (one instance today).

## Latest videos (content)

For the public landing page (2026-12-25), `internal/content/latest.go`.

### `GET /api/content/latest` (public)

200:

```json
{ "animations": [V, V, V], "podcasts": [V, V, V] }
```

`V` = `{ "youtubeId", "title", "duration", "playlistTitle", "publishedAt" }`.
`title` is as stored, `duration` is formatted as in `/playlists`, and
`publishedAt` is RFC 3339 in UTC, or `null` when it isn't known.

- Only active videos in an active playlist, at most 3 per list. An empty list
  is `[]`, never `null`.
- The **playlist's** audience decides the list: `child` = animations,
  `parent` = podcasts. A podcast must also be at least 10 minutes long
  (`minPodcastSeconds`), because those playlists also hold short teasers.
- Newest first by `published_at`, unknown dates last, then `sort_order` and id.
- No `Cache-Control`, like the other open JSON reads (`/playlists`, `/api/books`).

### `videos.published_at`

Migration `content/0001_video_published_at` adds it, nullable. It is the
video's own YouTube publish date, not when it was added to a playlist.

- **Import** saves it from the same `videos.list` call that gives durations.
- **`POST /api/content/videos`** looks it up (5 s limit). If that fails, the
  video is saved without a date and a warning is logged.
- **Start-up backfill:** after the seed, one background pass fetches missing
  dates, 50 videos a call, 2 minutes at most. It never blocks or fails the
  start, has no timer (Neon can sleep), and does nothing without
  `YOUTUBE_API_KEY`. A new database's seeded videos get their dates this way,
  so its lists are in no useful order for the first seconds. A video that
  YouTube no longer returns stays `null` and is asked for again at each start.

## Exam module

Exams (single choice, multiple choice and open questions) that children take
in the family app, classes, hand grading, XP, and live Kahoot-style quizzes.

- **Authors** are the admin and **teachers**. Teacher accounts live in
  identity (`teachers`, `teacherId` JWT claim); the admin creates them
  (`/api/admin/teachers`), or a teacher signs up and waits for the admin's
  approval (see "Teacher signup and approval (identity)"). Each author sees and edits only
  their own exams.
- **Reaching children:** a teacher's class has a 6-character join code (no
  0/O/1/I/L); a parent enters it for a child, or a child account for itself
  (`POST /api/classes/join`). A
  teacher assigns a published exam to a class; the admin assigns to all
  children, optionally an age range (from `children.date_of_birth`).
- **Start time:** an assignment may have `startsAt` (admin and teacher alike;
  it must be in the future, and a due date must come after it). Until then the
  child's list (`GET /api/exam-children/{childId}`) reports the exam as
  `status: "upcoming"` with `startsAt` and `startsInMs` (time left, measured on
  the server), and `start` answers 409 "İmtahan hələ başlamayıb.". Once the time
  passes it is `new` with no other change.
- **Taking:** `POST /api/exam-assignments/{id}/start` returns the questions
  without the answers; one attempt per assignment; an optional time limit and
  due date are enforced on the server (30 s grace).
- **Scoring:** single choice is all or nothing; multiple choice gets partial
  credit, `max(0, (right picked − wrong picked) / right total) × points`; open
  answers wait for the author's points (`/api/exam-grading`, then
  `POST /api/exam-attempts/{id}/grade`). An empty open answer is 0 at once.
- **XP:** when an attempt is fully graded, `round(5 + percent/5)` (5–25, the
  mini-games' curve) goes into `xp_transactions` (`source_type
  'exam_attempt'`), once.
- **Lost connections:** answers are autosaved while the child works
  (`PUT /api/exam-attempts/{id}/answers`, stored as `exam_answers` rows
  without points), and `start` returns them, so another tab or device
  resumes. When the time limit or due date (+30 s) passes, the server hands the
  attempt in from what was saved, stamped with the deadline, and scores it
  (XP included). This happens when the child's list, the attempt, the
  author's results or grading queue is opened, and by a background
  scheduler, so it happens even if the device never returns. A hand-in
  that arrives after the deadline is answered with the result graded from the
  saved answers (the late payload doesn't count); a repeated hand-in returns
  the result instead of an error, so a client can safely retry.
- **The expiry scheduler doesn't keep the database awake** (2026-12-22,
  `internal/exam/expiry.go`). It used to query every 2 minutes forever, so
  Neon never scaled to zero. Now it keeps the earliest deadline among open
  attempts in memory and runs no query while no timed attempt is open:
  - at start-up it sweeps once (hands in what expired meanwhile and loads the
    earliest deadline with one query), and once more 5 minutes later, for
    attempts started on the old instance during a deploy overlap;
  - `start` reports each attempt's deadline; an earlier one wakes it;
  - at deadline + 30 s grace + 5 s it hands in what expired, reads the next
    deadline, and sleeps again (at least 1 minute between sweeps, 1 minute
    after a failed one);
  - attempts with no time limit and no due date never wake it.
  A deadline can only move earlier through a new attempt (`due_at` can't be
  changed and the time limit is locked once anyone started), and early
  hand-ins need no update (a stale wake-up costs one query). One instance
  only, like the quiz hub.
- **Result visibility:** `showResultsImmediately = false` keeps the score,
  per-question points, correct answers, feedback **and XP** hidden from the
  child until the author declares the results (`POST /api/exams/{id}/release`,
  which also pays the XP held back meanwhile; attempts graded later show and
  pay at once). Quizzes have `quizRevealEach` (right answer and points after
  each question) and `quizRevealEnd` (podium and answer review at the end);
  with either off, nothing that gives the result away is sent to the screens,
  and with `quizRevealEnd` off the host declares them
  (`POST /api/quiz/sessions/{id}/release`). Results are saved either way.
- **Exam panel:** `GET /api/exam-children/{id}?source=admin` lists the
  admin's exams (the full-screen İmtahan paneli), `?source=class` the
  teachers' (the family app). `POST /api/exam-attempts/{id}/violations`
  counts exits from the panel (`exam_attempts.focus_violations`, shown to the
  author); the panel hands the exam in at 3.
- **Who acts for a child:** every child-scoped endpoint accepts a parent
  token for a child of its family (checked against `children.family_id` on
  each request) **or the child's own account token** (`childId` claim) when
  the child id is the token's; any other child id is 403. A child token
  carries no family id and none is needed: an unlinked (parentless) child has
  no restriction here. These are `GET /api/exam-children/{childId}`
  (both `?source=`), `POST /api/exam-assignments/{id}/start`,
  `PUT /api/exam-attempts/{id}/answers`,
  `POST /api/exam-attempts/{id}/violations`,
  `POST /api/exam-attempts/{id}/submit`, `GET /api/exam-attempts/{id}`,
  `GET /api/classes/children/{childId}`, `POST /api/classes/join` (a child
  token may leave `childId` out to join for itself) and
  `DELETE /api/classes/{classId}/children/{childId}` (leave). Authoring,
  grading, teacher class management and quiz hosting stay admin/teacher
  only (403 for family and child tokens).
- **Locking:** once anyone has started an exam its questions can't change
  (title and description can); "copy" makes an editable draft.
- **Live quiz:** single/multiple choice with 5–120 s per question. The host
  (admin or teacher) creates a session and gets a 6-digit PIN; players join
  with a nickname and no account (`POST /api/quiz/join/{pin}` returns a token
  for the `X-Player-Token` header; joins are rate-limited per IP). A correct
  answer scores 500–1000 by speed (time measured on the server); multiple
  choice is all or nothing; the reveal comes when time is up or everyone has
  answered. **State lives in memory** (`internal/exam/quiz.go`, the hub), so
  the exam service must run as **one instance**; a restart loses running
  quizzes. Only final standings are saved (`quiz_sessions`, `quiz_players`).
- **Auto-advance and double points:** `quizAutoAdvance` (per quiz) shows a
  question's results for 5 s once its time is up (or everyone answered), then
  starts the next question, or ends the quiz after the last, saving the
  results. The host can still skip ahead, and a stale timer never skips a
  question. `doublePoints` (per quiz question) doubles a correct answer's
  points (1000–2000). A double-points question is announced first: the
  session spends 4 s in phase `intro` (the screens play the bomb animation),
  and the question and its timer start only after it; answers sent during the
  intro are refused.
- **Updates are long-polls**, not SSE: `GET .../state?after=<version>`
  answers as soon as the session changes, or after 25 s (well under the
  servers' 60 s write timeout).
- Error messages from this service are Azerbaijani.
- **Students' school (2026-12-21):** wherever an author sees a student, the
  response also carries `school` (`children.school`, identity's column from
  `identity/0004_child_school.sql`), read in the same query that already reads
  the child's name. It is a string, or `null` when the child gave none:
  - `GET /api/classes/{classId}`: each `members[]` entry has `school`;
  - `GET /api/exams/{examId}/results`: each row has `school`;
  - `GET /api/exam-grading`: each item has `school`;
  - one attempt's result as the author sees it
    (`GET /api/exam-attempts/{attemptId}` for the author, and the response of
    `POST /api/exam-attempts/{attemptId}/grade`): `school` next to
    `childName`. The child's own view of that endpoint has neither field.

## Family custom habits: list and remove (family)

Added 2026-12-22 for the parent's Settings card (`internal/family/family_tasks.go`).
No migration. Both endpoints are **parent token only**: a child token, an
admin token or another family's parent gets an empty 403; no token 401.

- **`GET /api/habits/families/{familyId}/tasks`** → 200, the family's
  non-deleted custom habits (`habit_tasks.family_id = familyId`), sorted by
  category title then task title; `[]` when none:
  `[{ id, categoryId, categoryTitle, title, note (string|null), xpValue,
  childIds: [uuid] }]`. `childIds` are the children the habit was assigned to
  (`habit_task_assignments`). `habit_tasks` has no creation-time column, so
  there is no `createdAt`.
  (`GET /api/habits/categories?familyId=` still returns the same tasks mixed
  into their categories with `isCustom: true`; this endpoint is the flat list.)
- **`DELETE /api/habits/families/{familyId}/tasks/{taskId}`** → 204. Soft
  delete: `is_deleted = true`, `deleted_at = now()` (`deleted_by` stays NULL;
  it is a foreign key to `admins`). 404 `{"error":"Vərdiş tapılmadı."}` for an
  unknown id, a catalog task, another family's task or one already deleted (so
  a second delete is 404). A malformed id is an empty 404, like every path id.
- **What a delete changes:** the task leaves `GET /api/habits/categories`, and
  its rows leave `GET .../children/{id}/completions` and
  `GET .../children/{id}/progress` for every date. The rows themselves, the
  assignments and the XP already paid (`xp_transactions`) are kept, and the
  streak still counts those past days. Completing, stepping (+1 or -1) or
  un-completing (`DELETE .../completions/{taskId}`) a deleted task is refused
  with 404 `{"error":"Vərdiş tapılmadı."}` and changes nothing, so the XP
  already paid can't be taken back. The 5-per-family limit counts only
  non-deleted tasks, so a delete frees a slot.
- **Messages (2026-12-22):** every task 404 in the completion, progress and
  uncomplete endpoints is now «Vərdiş tapılmadı.» (was
  "Habit task '…' was not found."). Un-completing an unknown task id is 404
  too (was 204); a live task with nothing to undo is still 204. The custom
  habit `POST /api/habits/families/{familyId}/tasks` errors are Azerbaijani:
  «Vərdişin başlığı tələb olunur.», «XP müsbət ədəd olmalıdır.», «Ailənin
  vərdişi ən çox 10 XP ola bilər.» (400), «Kateqoriya tapılmadı.» (404),
  «Ailə ən çox 5 fərdi vərdiş yarada bilər.» (409), «Ən azı bir uşaq
  seçilməlidir.» (400).

## Habit questions (family)

Multiple-choice questions on **admin catalog** habits (`family_id IS NULL`),
decided with the user on 2026-12-17 (family service,
`internal/family/habit_questions.go`, migration
`family/0004_habit_questions.sql`: `habit_task_questions`,
`habit_task_question_options`). Parents' own habits never have questions.

- **Read (open, auth unchanged):** `GET /api/habits/categories` — every task
  carries `questions: [{ id, text, multiple, options: [{ id, text }] }]`,
  ordered by position, always an array (empty when none). **Never includes
  correctness.** `multiple` = more than one correct option. All catalog
  tasks' questions load in one query.
- **Admin only** (403 for any other token, 401 without one):
  - `GET /api/habits/tasks/{taskId}` → `{ id, categoryId, title, note,
    xpValue, isCustom: false, questions: [{ id, text, multiple, options:
    [{ id, text, isCorrect }] }] }`; 404 for an unknown, deleted or family
    task.
  - `PUT /api/habits/tasks/{taskId}` `{ title, note, xpValue, questions:
    [{ text, options: [{ text, isCorrect }] }] }` replaces the title, note, XP
    and **all** questions (delete + insert in one transaction; question and
    option ids are new after every save). 200 with the admin shape; 404 as
    above.
  - `POST /api/habits/categories/{categoryId}/tasks` takes the same optional
    `questions` and returns 201 with the admin shape.
  - Validation, 400 with Azerbaijani messages (shown as-is by the admin UI):
    title required, `xpValue > 0`, at most 10 questions, question text
    required, 2–6 options each with text, at least one correct option. (The
    catalog POST's title/XP messages were English before.)
- **Completion:** `POST /api/habits/children/{childId}/completions` takes an
  optional `answers: [{ questionId, optionIds }]`. A task without questions
  and a task already completed that day behave as before (no check). For a
  task with questions, each question passes only when the selected option set
  equals its correct set (a missing answer, an extra, unknown or another
  question's option is wrong). Any wrong → **422** `{ "error": "Bəzi cavablar
  yanlışdır.", "wrongQuestionIds": [...] }` (question order), nothing written,
  no XP. All right → the usual 200 completion and XP. The check runs inside
  the completion transaction, under the child's advisory lock. Answers are
  never stored; un-completing and completing again needs the answers again.

## Habit parts and animated icons (family)

Decided with the user on 2026-12-17 (family service,
`internal/family/habit_progress.go`, migration
`family/0005_habit_progress.sql`): a habit can be done in parts (the water
habit fills over 8 taps), with partial progress kept on the server per child
per day.

- **Columns:** `habit_tasks.target_count` (int, default 1, CHECK 1..20) and
  `habit_tasks.anim_icon` (null or one of the 23 keys below). The migration sets them on the 8
  `physical` ("Sağlam həyat və gigiyena") catalog tasks, matched by title:
  water 8/droplet, teeth 2/tooth, food 5/apple, movement 3/run, school bag
  3/backpack, sleep 1/moon, tidying 1/toybox, screen time 1/screen.
  Migration `family/0006_habit_more_icons.sql` then gives the 15 learning and
  social catalog tasks their own icons (target stays 1), matched by title in
  their category: `book`, `clock`, `checklist`, `magnifier`, `speech`,
  `question`, `puzzle`, `bulb` (learning) and `heart`, `hands`, `gift`,
  `ball`, `palette`, `leaf`, `dice` (social). So the allowed keys are these 23;
  every catalog task has one, and family tasks have none.
- **Table:** `habit_progress (child_id, task_id, log_date, count, updated_at)`,
  PK (child_id, task_id, log_date). A row exists only while count > 0.
- **Reads:** every task in `GET /api/habits/categories` and the admin task
  shape carry `targetCount` and `animIcon`.
  `GET /api/habits/children/{childId}/progress?date=YYYY-MM-DD` (family token,
  same ownership check as completions; `logDate=` also accepted) →
  `[{ taskId, count, targetCount }]` for tasks with count > 0; a task
  completed that day (through either endpoint) shows count = targetCount.
- **`POST /api/habits/children/{childId}/progress`** `{ taskId, logDate, step:
  1 | -1, answers? }` runs under the child's advisory lock (parallel taps are
  counted one after another):
  - `step: 1` below the target → stores count+1, 200 `{ count, targetCount,
    completed: false }`;
  - `step: 1` reaching the target → the same completion write as `POST
    .../completions` (shared `completeInTx`: answer check with 422
    `{ error, wrongQuestionIds }` and nothing written, then completion + XP
    with the streak bonus), 200 `{ count, targetCount, completed: true,
    completion: <completion result> }`;
  - `step: 1` when already complete → 200 with the existing completion
    (idempotent, no answer check);
  - `step: -1` → count−1 (min 0); if it was complete, the completion and its
    XP are removed. 200 `{ count, targetCount, completed: false }`.
  - 400 for a step other than ±1 or a missing `logDate`; 404 for an unknown
    task.
- **Existing endpoints:** `POST .../completions` on a task with
  `targetCount > 1` → 409 `{ "error": "Bu vərdiş hissə-hissə tamamlanır." }`.
  `DELETE .../completions/{taskId}` (uncomplete) now also takes the child's
  lock and deletes that day's progress row.
- **Admin:** `POST /api/habits/categories/{id}/tasks` and `PUT
  /api/habits/tasks/{id}` take optional `targetCount` (default 1 when
  omitted, on PUT too; 400 «Hissə sayı 1 ilə 20 arasında olmalıdır.») and
  `animIcon` (null/omitted/"" = none, otherwise one of the 23 keys; 400
  «Naməlum ikon.»).

## Habit writes: round trips and disconnects (family)

Every statement to Neon costs one network round trip (about 220 ms from a
local backend, about 1 ms from Render in Oregon), so the habit endpoints are
written for few round trips (`internal/family/habit_tx.go`):

- **Writes** (`POST .../progress`, `POST .../completions`): two pgx batches
  on one connection. The first is `begin` + the child's advisory lock + one
  read of everything needed (ownership, task, partial count, the day's
  completion and its XP, the last 12 days' completion dates for the streak)
  + the task's questions. The second is the writes + `commit`. Statements in
  a batch run in order, each with its own snapshot, so the reads still happen
  under the lock, in one transaction. The streak bonus is computed from the
  dates read (`streakFromDates`).
- **Uncomplete** is one batch: `begin` + lock + one CTE that deletes the
  completion, its XP and the day's progress only when the child is the
  caller's + `commit`.
- **Reads** (completions, progress, streak, screen time) check ownership in
  the same query as the data; categories send their three queries as one
  batch.
- Status codes and their order are unchanged: a bad body or query parameter
  still answers after the 404/403 ownership check.
- **Client disconnects:** the three habit writes run their database work on
  `context.WithoutCancel(r.Context())` with a 10 s timeout, so a tap that
  reached the server is saved even if the page is reloaded mid-request. (The
  gateway's reverse proxy does cancel the upstream request when the client
  goes away.)

Measured locally (gateway + Neon): a partial tap went from 8 statements /
~2.0 s to 2 round trips / ~0.5 s; the completing tap from 13 / ~3.0 s to
2 / ~0.55 s; uncomplete from 8 / ~1.9 s to 1 / ~0.25 s; each habit read from
2 / ~0.55 s to 1 / ~0.25 s.

## Child account tokens and the Social gate (family)

Child accounts (2026-12-21) log in with their own token: `sub` = childId, a
`childId` claim and **no familyId** (a child's family changes when it is
linked or unlinked). The family service resolves the child's family from
`children.family_id` on every request and caches nothing.

**Ownership** (`caller` in `internal/family/common.go`, used by
`ownedChild`/`ownedChildID` and habit_tx.go's `childPath`/`ownerOK` and
`uncompleteSQL`): a parent token owns the children of its family (as
before); a child token owns only itself. A child token naming any other
child gets an empty 403 before any lookup (so it can't tell whether that
child exists); its own deleted child is 404.

**A child token may call** (for itself only):
- habits: `GET /api/habits/categories` (with `familyId` = its current family
  or none; `childId` is forced to itself, another one is 403),
  `POST|GET .../children/{id}/completions`, `DELETE .../completions/{taskId}`,
  `POST|GET .../children/{id}/progress`, `GET .../streak`, `GET .../xp`;
- focus: `POST .../lock`, `GET .../lock/active`, `POST|GET .../screen-time`;
- leagues: `GET /api/leagues/children/{id}/rewards`, `POST .../rewards/{rewardId}/redeem`
  (a parentless child's redemption stays pending until a parent approves);
- wallet: `GET /api/wallet/donation-campaigns` (open), `GET .../balance`,
  `GET .../transactions`, `POST .../donations`;
- games: `POST|GET .../plays`, `GET .../levels`, `POST|GET .../sessions`;
- watch progress: `GET|POST /api/content/children/{id}/watch-progress`;
- social (only with a parent, see below): `GET /api/social/posts?childId=`,
  `POST .../children/{id}/posts`, `POST|DELETE .../posts/{postId}/like`,
  `GET /api/social/posts/{postId}/comments`, `POST .../posts/{postId}/comments`,
  `GET /api/social/leaderboard`.

**A child token can't call** (empty 403): `POST /api/habits/families/{familyId}/tasks`,
`GET /api/habits/families/{familyId}/tasks`, `DELETE /api/habits/families/{familyId}/tasks/{taskId}`,
`GET /api/leagues/pending-redemptions`, `POST /api/leagues/redemptions/{id}/approve|reject`,
`POST /api/wallet/children/{id}/allowance`, `POST /api/social/posts/{postId}/approve`,
and the admin catalog endpoints (`POST /api/habits/categories`,
`POST .../categories/{id}/tasks`, `GET|PUT /api/habits/tasks/{taskId}`).

**Social gate** (`socialGate`/`socialActor` in `social.go`): a parentless
child is a child whose family has no non-deleted `parents` row. Every
`/api/social` endpoint answers

    403 {"error":"Sosial bölməyə daxil olmaq üçün valideynini əlavə et.","code":"parent_required"}

- for a child token of a parentless child, before anything else (also before
  a 400 for a missing `childId`, and on approve);
- when acting as a parentless child (feed `childId`, post, like, unlike,
  comment), whatever the token, after the ownership check. With a parent
  token this can't normally happen (the caller is that family's parent).

Parent tokens are otherwise unaffected. It is read per request, so linking
opens Social at once and unlinking closes it. Not gated: a parentless
child's posts/XP already in the feed or leaderboard (none can be new, since
it can't post; the leaderboard still ranks it by XP).

## Adaptive mini-games

The six mini-games change every day and adapt to each child (family
service, `internal/family/game_levels.go`). Decided with the user: **fully
automatic levels**, **more XP for harder levels**, and **a new daily set
where every replay is a fresh variant**.

- **Levels:** each game has Asan/Orta/Çətin (`easy`/`medium`/`hard`). A
  child's level in a game is worked out from their last 30 results there:
  two in a row at the current level scoring 85%+ move up, two in a row under
  50% move down; everyone starts at easy. Results from before levels
  (`difficulty` NULL) count at the level the child was at.
- **Routes:** `GET /api/games/children/{childId}/levels` returns the level
  per game slug (with the current good/bad run). `POST .../plays` takes an
  optional `difficulty`; the play counts at `min(sent, current level)`, so
  a client can't claim a harder level for its XP, and the response carries
  the new `level`. `GET .../plays` shows each play's `difficulty`.
- **XP:** the existing `5 + score/5` (5–25) times 1, 1.25 or 1.5 by level.
- **One play per game per day** (asked for later; this replaced the replays
  above): `POST .../plays` returns 409 "Bu oyunu bu gün artıq oynamısan..."
  when the child already has a result for that game since midnight in Baku
  (`Asia/Baku`, worked out in Postgres). The check runs under the child's
  advisory lock, so two simultaneous plays can't both get in.
- **Game time** (asked next: the time starts when the game is opened and
  ends when it's completed). `POST /api/games/children/{childId}/sessions
  {gameId}` opens a game: it creates a `game_sessions` row (level fixed at
  the child's current level, `started_at` now), or returns today's
  unfinished one with `resumed: true`; 409 when the game was already
  completed today. `GET .../sessions` lists today's unfinished sessions.
  Both return `elapsedSeconds` measured on the server. `POST .../plays`
  takes an optional `sessionId`: the play then counts at the session's
  level, `game_results.started_at` is the session's start, and the session
  is closed (400 for an unknown, finished or other-game session). Plays
  carry `durationSeconds` (played_at − started_at; null without a session,
  so older clients keep working). Closing a game half way doesn't stop the
  clock.
- **Daily content is generated in the frontend** from a seed (date, child,
  game, level, replay number); the server only stores results and levels.

## Teacher messaging

WhatsApp-style chats between teachers and students (`internal/chat`).
Decided with the user: **teachers create the groups** (from students in their
classes); **no student-to-student private chats**; **parents can read**
their child's chats; **text only**.

- **Who can talk:** a teacher and a student share a chat only while the
  student is in one of the teacher's classes (checked on every request, so
  leaving a class or a deleted class ends access). A student who leaves loses
  the chat; the teacher keeps it read-only (sending answers 409).
- **Direct chats:** one per teacher and student (`POST .../direct` returns the
  existing one); either side can open it. An empty direct chat isn't listed
  until its first message.
- **Groups:** the teacher names them, picks students (a whole class with one
  click in the UI) and can switch on "only the teacher writes" (announcements;
  a student's send answers 403). `PUT /api/chat/teacher/groups/{id}` replaces
  name, setting and students; removed students lose the group at once.
- **Moderation:** the teacher can remove any message in their chats; it stays
  as "Mesaj silindi" and its text is never sent again. Students can't delete.
- **Read state:** each student has a read position per conversation
  (`chat_members.last_read_seq`), the teacher one per conversation
  (`chat_conversations.teacher_last_read_seq`). Lists carry unread counts;
  the frontend shows ✓/✓✓ from the others' positions.
- **Who may act as a student** on `/api/chat/children/{childId}/*`:
  - a **child token** acting as itself (token `childId` == `{childId}`,
    otherwise 403). Its family isn't checked, so a child with no parent
    linked chats like any other; access still depends only on class
    membership. A child token gets 403 on every teacher route.
  - the **family token** of the child's family (another family's → 403).
    This is the parent's read-only view, and also how children without their
    own login keep chatting. For those the server can't tell parent from
    child (the same trust level as the rest of the family app); the
    frontend's parent page is read-only and never marks messages read.
  - Unknown or deleted child → 404 «Uşaq tapılmadı.»
- **Live updates:** `GET .../sync?after=<version>` is a long-poll woken by an
  in-memory notifier (`notify.go`): every teacher and child has a version that
  changes when something they can see changes. Messages are in the database,
  so a restart loses nothing (clients see a new version and reload), but the
  service must run as **one instance**.
- **Limits:** 1–2000 characters per message, 30 messages a minute per sender,
  group names 1–60 characters, 1–100 students per group. Errors are in
  Azerbaijani.
- Checked with a 27-check end-to-end script against the local backend and the
  shared database (disposable data, deleted afterwards).

## Live lessons

A teacher teaches one of their classes live: a shared whiteboard, voice, and
the board saved as a picture (`internal/lesson`). Decided with the user:
**built-in voice with the teacher as hub** (no outside service), **teacher
controls** (students start muted and view-only, raise a hand, the teacher
gives the mic or the pen), **a class, started live**, pictures in the
**lesson history** of the class.

- **Media never touches the server.** Each student's browser opens one
  WebRTC connection, to the teacher's browser: audio both ways plus a data
  channel for the board. The teacher's browser mixes, per student, the
  teacher's mic plus every other student (never the student's own voice),
  plays the students locally, and relays board strokes (including a pen
  holder's) to everyone. Students send their mic only while allowed (the
  track is swapped without renegotiating). Fine for a class of ~25–30; the
  teacher's upload is about 40 kbit/s per student.
- **The server coordinates:** presence (a student joins with their first
  poll, counts as away 35 s after their last), raised hands, mic/pen
  permissions, the connection-setup messages (one offer from the student, one
  answer from the teacher, each after ICE gathering; per-person mailboxes,
  acknowledged by the next poll), a copy of the board the teacher uploads
  every ~2 s (for students whose direct connection fails: they see the board
  a little late and have no voice), and the board pictures (PNG, ≤ 8 MB,
  ≤ 50 per lesson, saved before every clear and when the lesson ends).
- **Live state is in memory** (`hub.go`, one instance). The long-poll is
  `GET .../lessons/{id}/state?v=<version>&s=<last signal>&epoch=<teacher page>`.
  A new teacher epoch (a reloaded teacher page) makes students connect again.
  After a restart, rooms for lessons still live in the database are reopened;
  a lesson whose teacher has been away 10 minutes ends on its own.
- **One live lesson per teacher**; starting another returns the running one.
- **Student routes** (`/api/lessons/children/{childId}/*`: lesson list and
  history, state/presence, hand, signals, board copy, board pictures, ICE)
  accept the family's parent token (the family must own the child, as
  before) or the child's own token (child accounts, 2026-12-21) acting as
  itself: another `childId` → 403. A child token has no familyId, so the
  family isn't checked for it, and an unlinked child has no extra limit;
  access to a lesson is still class membership. Teacher routes refuse child
  tokens.
- **ICE:** Google STUN by default; set `LESSON_TURN_*` to add a TURN relay
  for networks that block direct connections (no code change needed).
- Checked with a 27-check end-to-end script (access, presence wake-up,
  signals reach only their recipient, hands and permissions, the board copy,
  pictures, ending, history) and in the browser (see CLAUDE.md).

## Mail (shared inbox)

`internal/mail` lets the admin read and answer one mailbox (info@simart.az)
from the page at email.simart.az. The mailbox stays on its mail host: this
service reads it over IMAP and sends over SMTP. Only the signatures are in the
database; no other mail endpoint makes a query, so the inbox lets the database
sleep. Anything changed in another mail program shows up here and
the other way round.

**Access:** admin token only (401 without one, 403 for any other account).
Errors are `{"error": "<Azerbaijani>", "code"}`:

| Code | Status | Meaning |
|---|---|---|
| `not_configured` | 503 | no mailbox username or password is set |
| `mail_auth_failed` | 502 | the mail host refused the login (then no new try for a minute) |
| `mail_unavailable` | 502 | the mail host can't be reached or broke off |
| `send_failed` | 502 | the mail host refused the mail; it certainly didn't go out |
| `recipient_refused` | 502 | the host refused the addresses in `recipients`; nobody got the mail |
| `maybe_sent` | 502 | the host gave no answer after the whole mail was handed over: it may have gone out, so don't just send it again |
| `not_found` | 404 | unknown folder, mail or attachment |
| `stale` | 409 | the folder's `uidValidity` changed: load the list again |
| `invalid` | 400 | bad input |
| `too_large` | 413 | attachments over 20 MB in total |
| `rate_limited` | 429 | more than 60 sends an hour per admin (in memory; failed sends don't count, `maybe_sent` does) |

**Folders** are `inbox`, `sent`, `drafts`, `spam`, `trash`, matched to the
mailbox's own by SPECIAL-USE, then by common names. A missing one reads as
empty and is created when something is first put in it. A mail is identified by
folder, `uid` and `uidValidity`.

| Endpoint | |
|---|---|
| `GET /api/mail/folders` | `{address, fromName, folders: [{slug, total, unread}]}` |
| `GET /api/mail/folders/{slug}/messages?before=&limit=&q=&unread=1` | `{uidValidity, total, messages, nextBefore}`, newest first, `limit` 1–50 (30); `q` searches sender, recipient, subject and text. A message is `{uid, from, to, subject, date, seen, flagged, answered, hasAttachments}` |
| `GET .../messages/{uid}?uidValidity=` | the same plus `uidValidity, cc, bcc, replyTo, messageId, inReplyTo, references, text, html, hasRemoteImages, attachments: [{index, filename, contentType, size}]`; doesn't mark it as read |
| `GET .../messages/{uid}/attachments/{index}?uidValidity=` | the file, always as a download |
| `POST .../messages/flags` `{uidValidity, uids, seen?, flagged?}` | 204; at most 100 uids |
| `POST .../messages/move` `{uidValidity, uids, to}` | 204 |
| `POST .../messages/delete` `{uidValidity, uids}` | 204, for good; only in `trash`, `spam` and `drafts` |
| `POST /api/mail/send` | multipart: `message` (JSON: `to, cc, bcc, subject, text, inReplyTo?, references?, replyTo?, draft?, forwardAttachments?`) and files `attachments` → `{savedToSent}` |
| `POST /api/mail/drafts` | the same form, addresses may be unfinished → `{uid, uidValidity}`; the new draft is stored before the old one is deleted |

**Signatures:** each admin has a personal one, and one shared one belongs to
the inbox (any admin may change it). They are plain text: at most 2000
characters and 20 lines, line breaks normalised, trailing space trimmed,
control characters (tabs too) refused; empty means none. The admin is always
the token's. The page puts the signature into the text itself, so sending
doesn't know about it.

| Endpoint | |
|---|---|
| `GET /api/mail/signatures` | `{personal, shared, default: "personal"\|"shared"\|"none", useInReplies}`; before anything is saved `"", "", "none", true` |
| `PUT /api/mail/signatures/personal` `{text}` | 200, the same shape |
| `PUT /api/mail/signatures/shared` `{text}` | 200, the same shape |
| `PUT /api/mail/signatures/settings` `{default, useInReplies}` | 200, the same shape; per admin |

They work without a configured mailbox. Without a database, or if the
migration `mail/0001_signatures` can't be applied at start-up, they answer 503
`signatures_unavailable` and the inbox works as usual.

- **Sending:** at most 50 recipients, a 500-character subject, 200,000
  characters of text; sent as plain text plus an escaped HTML version. Bcc
  addresses are never in the mail that goes out, only in the Sent copy. Once
  the host has accepted a mail the answer is 200, even if the Sent copy fails
  (`savedToSent: false`), so nobody sends it twice.
- **Drafts** remember which mail they answer in an `X-Simart-Reply:
  folder;uidValidity;uid` header, from the form's `replyTo`. Reading a draft
  returns it as `replyTarget` (`{folder, uid, uidValidity}`; `null` for every
  other mail). The header is never in a sent mail or its Sent copy.
- **Moving** on a host without the MOVE extension copies first and deletes the
  originals only after the copy is confirmed.
- **HTML mails** pass an allow-list (`sanitize.go`): no scripts, forms, styles
  that load or cover anything, or SVG. Remote images are moved to
  `data-remote-src`, so opening a mail tells its sender nothing until the
  reader asks for them; embedded images become `data:` URIs (2 MB in total).
  The page should still show the HTML in a sandboxed iframe.
- **Connections:** at most 3 to the IMAP host, reused, closed after 3 idle
  minutes, replaced when they break. Nothing polls the mailbox by itself.
- **Memory:** lists fetch headers only. Mails, uploads and attachments are
  streamed through temporary files (`simart-mail-*`; leftovers of a crash are
  removed at the next start once two hours old); at most 4 mails are composed at once.
  Display reads the first 64 MB of a mail, 1 MB of text and 2 MB of HTML.
- **Credentials** are never logged and never appear in an answer. TLS
  certificates are always checked.

**Render's free plan blocks outgoing ports 25, 465 and 587**, so there the
inbox can be read but **sending needs a paid instance**; until then
`/api/mail/send` answers 502 `mail_unavailable` after about 15 seconds.

### Working on it locally

`cmd/devmail` is a fake mail host on loopback with a seeded mailbox, all in
memory. Mail to its own address lands in its inbox; nothing ever leaves the
machine. A recipient starting with `reject` is refused (`recipient_refused`);
one starting with `vanish` drops the connection after the mail (`maybe_sent`).

```bash
go run ./cmd/devmail
```

Then start the backend with the mailbox pointed at it. **Always set all five**:
they win over `.env`, which may hold the real mailbox login.

```bash
MAIL_INSECURE_LOCAL=1 MAIL_IMAP_ADDR=127.0.0.1:1143 MAIL_SMTP_ADDR=127.0.0.1:1025 \
MAIL_USERNAME=info@simart.test MAIL_PASSWORD=devmail go run ./cmd/all
```

`DEVMAIL_IMAP_PORT`, `DEVMAIL_SMTP_PORT`, `DEVMAIL_USERNAME` and
`DEVMAIL_PASSWORD` change the defaults.

## Admin resources page

`internal/resources` is behind the admin page «Resurslar». It describes the
process it runs in, so **only `cmd/all` has it**: a split deployment answers 404.
It isn't a tenth service, but it does have its own line (`resources`) in
`/readyz`. No migration, no writes.

All three are GET, exact routes, admin token only (401 without a valid one or
with a revoked one, 403 for other accounts, both with an empty body) and
`Cache-Control: no-store`. Bytes are integers, times are UTC. **What the platform
doesn't tell is `null`**, never 0 or a guess. Nothing returns or logs env values,
the Render key, connection details, query text or an upstream's error text.

### `GET /api/admin/resources`

Memory only: **no query and no connection from the pool**, so the page can poll it
without keeping Neon awake (a test proves it).

```json
{"takenAt": "…", "startedAt": "…", "uptimeSeconds": 5, "version": "0123456",
 "memory": {"usedBytes": 1, "limitBytes": 1, "goHeapBytes": 1},
 "cpu": {"usedCores": 0.01, "limitCores": 0.5},
 "goroutines": 40,
 "services": [{"name": "identity", "ok": true}],
 "live": {"quizzes": 0, "quizPlayers": 0, "lessons": 0, "lessonStudents": 0},
 "dbPool": {"open": 1, "inUse": 0, "max": 10}}
```

- **memory**: the container's usage and limit (cgroup v2, then v1), minus the
  file cache the kernel can drop (`inactive_file`), like `docker stats`. Without a real limit: this process's resident memory
  and `limitBytes` null.
- **cpu**: the average since the previous call, when that was 2 to 60 seconds ago
  (the page polls every 10). A call sooner than that gets the last value again;
  otherwise it is measured over 250 ms, before the health checks start, since those
  are requests to this same process. From the cgroup, otherwise from
  `/proc/self/stat`. On macOS memory and CPU are null.
- **services**: the nine, in a fixed order, checked like `/readyz` but in parallel
  and within 2 seconds together.
- **live**: a quiz counts from its lobby until it ends; `quizPlayers` is everyone
  who joined; `lessonStudents` are the ones connected now.

- **Not logged:** the shared request logger skips a successful `GET` of this path
  and of `/healthz` (`quietPaths` in `httpx/middleware.go`), because both are
  polled. Any other status is logged.

### `GET /api/admin/resources/database`

Queries the database (and wakes it), so call it only when the page opens and on
its refresh button.

```json
{"takenAt": "…", "sizeBytes": 1, "limitBytes": null, "connections": 3,
 "maxConnections": 100, "tableCount": 60,
 "tables": [{"name": "book_images", "sizeBytes": 1, "rows": 14}]}
```

- **limitBytes**: Neon's `neon.max_cluster_size` setting, null when it is missing,
  hidden or not positive.
- **connections**: all databases on the server, ours included.
- **tables**: the 10 biggest, indexes and TOAST included. `rows` is Postgres's
  estimate. A table never analysed has none: under 20 MB its rows are counted
  exactly (at most a second each), otherwise, or if the count is refused or too
  slow, `rows` is null.
- 503 `database_unavailable` on a failure or after 10 seconds.

### `GET /api/admin/resources/render?range=1h|24h|7d`

Render's own numbers for this one service (default `24h`; anything else is 400
`bad_range`). Otherwise always 200, with `status`:

| `status` | Meaning |
|---|---|
| `ok` | the service part loaded |
| `not_configured` | `RENDER_API_KEY` or `RENDER_SERVICE_ID` is missing; nothing is sent |
| `unauthorized` | Render answered 401 or 403 |
| `unavailable` | network, timeout, any other status or an unreadable answer |

```json
{"status": "ok", "takenAt": "…", "range": "24h",
 "service": {"name": "…", "plan": "starter", "region": "frankfurt", "suspended": false, "dashboardUrl": "https://…"},
 "deploys": [{"status": "live", "trigger": "new_commit", "commit": "0123456", "message": "first line", "createdAt": "…", "finishedAt": null}],
 "metrics": {
   "memory": {"unit": "bytes", "limit": 512000000, "points": [{"t": "…", "v": 1}]},
   "cpu": {"unit": "cores", "limit": 0.5, "points": []},
   "bandwidth": {"unit": "bytes", "total": 1, "points": []},
   "requests": {"unit": "count", "total": 1, "points": []}}}
```

- **Each part fails on its own** and is then null. A metric with no data at all is
  null too: Render doesn't say whether that means "none" or "not in your plan".
- **Points** are 30 s (1h), 10 min (24h) or 1 h (7d) apart. Several series
  (instances, status codes) become one: requests and bandwidth are added up,
  memory and CPU take the highest. `limit` is the latest one.
- **Units**: Render's API description only gives `GB` as an example; its live
  answers have `mb` for bandwidth and `unitless` for requests. `kB`/`MB`/`GB` (and
  all-lower-case `kb`/`mb`/`gb`) are read as decimal, `KiB`/`MiB`/`GiB` as binary. An
  unknown unit makes the part null and its name is logged (`resources: unknown
  Render unit`): add it to the lists in `render.go`.
- **Requests to Render**: 8 per fetch, 10 seconds for all of them. Each range's
  answer is kept in memory for 60 seconds (10 when `status` isn't `ok`), with one
  fetch at a time per range. Nothing runs in the background and redirects are never
  followed.

## Code layout

```
cmd/<service>/main.go        one service per process (config, DB pool, serve)
cmd/devmail/main.go          fake local mail host for developing the shared inbox
cmd/all/main.go              the whole backend in one process (production on Render)
internal/app                 builds each service's handler; shared by every cmd
internal/gateway             routing table, reverse proxies, CORS
internal/identity            accounts service (handlers, store, Resend mailer)
internal/site                books + contact (validation, handlers, store, seed)
internal/family              habits/XP, focus, leagues, wallet, games, social, watch progress
internal/content             playlists, videos, latest videos, YouTube Data API client (+ migrations/)
internal/partners            vouchers, reward proposals
internal/exam                exams, classes, grading, XP, the live-quiz hub (+ migrations/)
internal/chat                teacher messaging: direct chats, groups, long-poll notifier (+ migrations/)
internal/lesson              live lessons: rooms (presence, hands, permissions, signals), board pictures (+ migrations/)
internal/mail                shared inbox: IMAP pool, MIME parsing, HTML sanitising, sending (+ devserver/, the fake host)
internal/resources           the admin page «Resurslar»: this process, the database's size, Render's numbers (cmd/all only)
internal/identity/migrations teachers table
internal/platform/migrate    per-service SQL migrations (embedded, applied at start-up)
internal/platform/baseline   the .NET-era schema for an empty database (runs first)
internal/platform/seed       JSON-lines seed rows (books, playlists/videos, games, rewards)
internal/platform/auth       JWT issue/verify + Require middleware
internal/platform/password   ASP.NET Identity-compatible PBKDF2
internal/platform/httpx      JSON helpers, middleware, server runner
internal/platform/db         pgx pool, transactions
internal/platform/ratelimit  fixed-window limiter
internal/platform/config     env + .env loading
internal/platform/dates      calendar dates (.NET DateOnly on the wire)
```

Standard library `net/http` routing (Go 1.22 patterns), `log/slog` JSON logs,
`crypto/pbkdf2`; dependencies are only `pgx`, `golang-jwt` and `google/uuid`, plus for mail
`emersion/go-imap` (v2, a pinned beta), `go-message`, `go-smtp` and `go-sasl`,
`bluemonday`, `x/net` and `x/text`. Keep `x/net` at a version that doesn't
raise `go.mod` above the Dockerfile's Go (v0.59 needs Go 1.26).

## Tests

```bash
go test ./...
```

Unit tests cover routing, CORS, tokens, password-hash compatibility (including
a hash produced by .NET), book and contact validation, price rounding, the guide tour's validation and route auth, the
rate limiter, social handles (.NET byte order), game XP and the adaptive game levels, the streak bonus,
the weekly streak, video durations (ISO 8601 and display format), video publish dates (YouTube parsing, batching, no key in errors), the
reward-proposal validation and change note, the migration runner's file
ordering, and the exam module: scoring (partial credit), exam XP, quiz points,
exam/quiz/assignment/grade validation, join codes and PINs, route
registration, and the live-quiz hub (a full game with a fake clock, ties,
long-poll wake-up, cleanup), and chat: route roles, the notifier (wakes only
the right keys, times out, restart), message and group validation, and lessons: route roles, ICE config, presence
and away, hands and permissions, signal mailboxes (only the recipient wakes,
acks, cap), the teacher epoch and abandoned lessons (fake clock), and mail: every endpoint against an in-memory
IMAP/SMTP server (see "Mail (shared inbox)"), each also checking that the
inbox makes no database call. The signatures' SQL test runs only with
`MAIL_TEST_DATABASE_URL` set to a throwaway Postgres on 127.0.0.1, and the
resources page's with `RESOURCES_TEST_DATABASE_URL` (its Render client is tested
against a local fake server). There are no automated end-to-end tests against
the database; the exam module was checked end to end by hand (see CLAUDE.md).

## Deploying (Render)

`render.yaml` in this folder is the Render Blueprint (Blueprint path
`backend/render.yaml`; Render looks for a root `render.yaml` unless you set the
path). It deploys the backend as **one free web service**, `simart-gateway`,
running `cmd/all`: the five services on private loopback ports inside the
container and the gateway in front on Render's `PORT`. Its URL,
`https://simart-gateway.onrender.com`, is what the frontend calls.

Why one service: on the free plan, a sleeping service only wakes for requests
from the internet. The first deployment (2026-11-30) ran six free services,
and once they went to sleep the gateway's calls got an immediate 502 from
Render and never woke them, so the site broke after 15 idle minutes. With one
service, the visitor's own request wakes it.

- **Sleeping:** after 15 minutes without traffic the service sleeps; the next
  request takes about a minute while it starts.
- **Free hours:** 750 free instance hours a month per workspace, enough for
  one service running all month.
- **Region:** Oregon, next to the Neon database (`us-west-2`).
- **Secrets** (`sync: false`, entered in the dashboard): `DATABASE_URL` (a
  `postgres://…?sslmode=require&channel_binding=disable` URL),
  `JWT_SIGNING_KEY`, `YOUTUBE_API_KEY`, `CORS_ALLOWED_ORIGINS` (the Netlify
  origin), `FRONTEND_BASE_URL` and the optional Resend settings.
  `INTERNAL_TOKEN` isn't needed: `cmd/all` makes a random one per start.

To split it into separate deployments later (when paying): the five services
as Render **private services** (`type: pserv`, `SERVICE=identity`, `site`, …),
which never sleep and use the private network, and the gateway as a web
service with `SERVICE=gateway`, their addresses in `*_URL` (e.g. from
`fromService … property: hostport`) and one shared `INTERNAL_TOKEN`.

History: production switched from .NET to this backend on 2026-11-30, and the
.NET service was deleted the same day (its code is in git history at
`ae8b65a`).

## Security notes

- Services trust `X-Client-IP` (set by the gateway, which overwrites any
  client-sent value) for rate limiting. Keep the services on a private
  network, and set `INTERNAL_TOKEN` in production: with it, a service
  answers only requests that came through the gateway (403 otherwise), even
  if it is reachable from outside. The gateway drops any client-sent token
  and adds its own.
- The contact-form rate limit is per instance (in memory). Move it to Redis
  before running more than one site instance.
- **Known, inherited from .NET:** a playlist registered with a YouTube id that
  doesn't exist (a typo) makes `POST /api/content/sync` fail with a 500 on
  both backends, because YouTube rejects the whole scan. Deleting that
  playlist fixes it.

## Migration plan

1. **Phase 1 (done):** gateway, identity, site; frontend can point at the gateway.
2. **Phase 2 (done):** family dashboard service (habits, focus, leagues, wallet, games, social, watch progress).
3. **Phase 3 (done):** content (YouTube) and partners (vouchers, proposals). Every route is now served by Go.
4. **Phase 4 (live since 2026-11-30):** the free-plan Blueprint runs on Render and production calls the gateway (`https://simart-gateway.onrender.com`). The .NET backend is retired (service deleted, `LEGACY_URL` removed).
   Remaining: drop the legacy `books.author_*` columns, and replace the cross-service writes above with outbox events.
5. **Exam module (2026-12-03):** the sixth service, `exam`, plus teacher accounts in identity and the first per-service migrations.
