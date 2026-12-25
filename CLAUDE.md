# SİMART — Project Context for Claude Code

This file is the handoff doc for continuing work on SİMART in a fresh Claude
Code session. It was written at the end of a Cowork (cloud) session that did
a round of icon/logo/UX polish and a first pass at real YouTube content
integration. Read this fully before making changes — it captures decisions
that aren't obvious from the code alone.

## How work is run: the main session leads, agents do the work

Decided by the user on 2026-12-14: **the user talks only to the main session,
which acts as the leader and hands every task to the project's agents** in
`.claude/agents/`. The leader plans, splits the work, briefs the agents, checks
their reports, and talks to the user; it doesn't write product code itself
(small edits to docs and agent files excepted).

| Agent | Area |
|---|---|
| `simart-gateway` | gateway, shared `internal/platform`, `internal/app`, `cmd/all`, deploy files |
| `simart-identity` | accounts, logins, PINs, password reset, teachers, admin account list |
| `simart-site` | landing-page books, contact form |
| `simart-family` | habits/XP, focus, screen time, leagues, wallet, games, social, watch progress |
| `simart-content` | YouTube playlists and videos |
| `simart-partners` | QR vouchers, reward proposals |
| `simart-exam` | exams, classes, grading, live quiz |
| `simart-chat` | teacher messaging |
| `simart-lesson` | live lessons |
| `simart-llm` | the planned `assistant` service and all LLM work |
| `simart-frontend-public` | `/`, `/haqqinda`, `/elaqe`, `/daxil-ol` |
| `simart-frontend-dashboard` | everything behind a login, auth pages, quiz screens |
| `simart-test` | independent checks of finished work; writes tests, never fixes product code |

How a task runs:
1. The leader reads the request, asks the user only what is genuinely theirs
   to decide, and splits the work by area (backend contract first when the
   frontend depends on it).
2. Each piece goes to its owning agent with a self-contained brief: goal, files,
   the API contract, and what "done" means. Independent pieces run in parallel;
   two agents never edit the same files at the same time.
3. When the builders finish, `simart-test` checks the whole change (it didn't
   write it). Findings go back to the owning agent, then test again.
4. The leader reviews the diff, updates this file, and reports to the user with
   what was checked and what wasn't. Agents never commit; the leader commits
   only when the user says so.

## Repo layout

A monorepo: the Vite/React app lives in `frontend/`, the **Go microservices
backend** in `backend/`. `CLAUDE.md` stays at the project root so Claude Code
picks it up from either subproject. Every relative path mentioned elsewhere in
this file (e.g. `src/lib/icons.tsx`) is relative to `frontend/`, not the repo
root — run `npm` commands from inside `frontend/`, `go` commands from inside
`backend/`.

**Restructured on 2026-11-30, at the user's request:** the ASP.NET Core
backend was deleted, `backend-go/` was renamed to `backend/`, and the old
root clutter (the October data-model HTML/PDF, a stray JPG, `new_design/`, the
.NET-only root `render.yaml`) and the Go-vs-.NET parity scripts were removed.
A full copy of the folder from just before (git history included) is at
`C:\Users\k.bagaliyev\Desktop\simart-backup-2026-11-30`.

**Reading the rest of this file:** most sections below were written while
the backend was .NET. Anything they say about `Program.cs`, command/query
handlers, EF migrations, `dotnet` commands, `backend/src/...` or sections of
"`backend/README.md`" refers to that removed .NET backend. Its README (every
API contract and design decision) is still readable with
`git show ae8b65a:backend/README.md`; the frontend's code comments that point
to "backend/README.md" sections mean that file too. The current backend's
own docs are `backend/README.md`. The .NET service on Render
(`simart-backend`) was deleted on 2026-11-30, right after the cut-over to the
Go gateway; production calls only the Go backend now.

## Go backend (`backend/`, formerly `backend-go/`) — microservices

Requested explicitly: migrate the backend to Go as microservices, with the
parental-control dashboards and the index page as separate services.
Decisions made with the user: **6 services** (gateway, identity, site, family
dashboard, content, partners), **the same Neon database and tables** (each
service owns its tables), **one phase at a time**. The paths in the phase
notes below still say `backend-go/` where they describe that time; the parity
scripts they mention were removed with .NET (git history, `ae8b65a`).

- **Phase 1 is built** (not deployed): `gateway`, `identity` (all logins,
  signup, PINs, profile-change requests, password reset, the admin account
  directory) and `site` (the index page's books + the contact form). Full
  design, routes, ownership and run instructions: `backend/README.md`.
- **The gateway falls back to the .NET backend** (`LEGACY_URL`) for every
  route not ported yet, so the frontend works fully when pointed at the gateway
  (`VITE_API_BASE_URL=http://localhost:8080`, e.g. in a git-ignored
  `frontend/.env.development.local`). The committed frontend config still
  points at the .NET backend.
- **Wire- and data-compatible with .NET** while both run: same JSON/status
  codes/error texts, ASP.NET Identity PBKDF2 hashes, the same HS256 JWTs (shared
  `Jwt:SigningKey`). EF migrations in `backend/` still own the schema. Verified by
  `backend-go/scripts/parity_test.py` (98 checks vs the running .NET backend,
  disposable data cleaned up) and a real frontend signup → add child →
  habits (legacy) run through the gateway.
- `backend/.env` (git-ignored) holds local secrets; it was generated from the
  .NET user-secrets. The DSN needs `channel_binding=disable` (same Neon gotcha
  as Npgsql). Port 8082 is reserved by Windows on the dev machine, so the local
  `.env` runs site on `SITE_PORT=8083`.
- **Phase 2 is built** (not deployed): the `family` service — habits/XP,
  focus mode and screen time, the leagues reward store with parent approval,
  the wallet, mini-games, the social feed and watch progress. Verified by
  `backend-go/scripts/parity_family.py` (79 checks vs .NET, disposable data
  cleaned up) and a real frontend run through the gateway (signup, habit
  completion, leagues, wallet, games, social, videos pages). Deliberate
  cross-service exceptions (family reads `children`/`videos`, writes
  `vouchers`) are listed in `backend/README.md` "Service boundaries".
  One behaviour change on purpose: XP spends are transactional with a
  per-child advisory lock (no double spending), which .NET didn't guard.
- **Phase 3 is built** (not deployed): `content` (playlists/videos, the real
  YouTube sync and review, import, cascade delete/restore, move) and
  `partners` (QR vouchers, reward proposals). **Every .NET route is now served
  by a Go service**; the gateway's `LEGACY_URL` fallback is only a safety net.
  Verified by `backend-go/scripts/parity_content_partners.py` (93 checks vs
  .NET, including a real YouTube sync compared on both; disposable data cleaned
  up) and a frontend run through the gateway **with the .NET backend
  stopped** (login, video library, redeem → QR voucher, partner lookup and
  fulfil, partner proposal, admin content + "Silinmiş" + proposal decline).
  All three parity suites: 270/270. Ports: content 8085, partners 8086 (local
  `.env` also holds `YOUTUBE_API_KEY`). New boundary exception: partners
  writes `rewards` when a proposal is published (see the README).
- The DB pool uses pgx `QueryExecModeExec` (one round trip per statement, like
  Npgsql); the default prepare-first mode made writes ~2x slower than .NET
  against the far-away Neon region (`us-west-2`).
- **Phase 4 is live (2026-11-30)**: the `backend/render.yaml` Blueprint is
  deployed on Render (gateway: `https://simart-gateway.onrender.com`, services
  at `https://simart-<name>.onrender.com`), and production
  (`https://simarttest.netlify.app`, Netlify site `simarttest`, deployed with
  `netlify deploy --prod --dir dist` from `frontend/`) calls the gateway via
  `frontend/.env.production`. Checked live: `/readyz` all ok, public reads
  200, direct service calls 403, CORS for the Netlify origin, landing books
  and a cross-origin login from the live site. The user deleted the old .NET service
  (`simart-backend`) the same day, and `LEGACY_URL` was removed from the
  Blueprint and the gateway, so there is no fallback or rollback target left
  (redeploying `ae8b65a`'s `backend/` would bring .NET back). `simart-game.netlify.app`
  is only the landing page's game link, not this app. Windows curl needs
  `--ssl-no-revoke` to reach `onrender.com` from the dev machine.
  - **Layout (changed the same day)**: first six free web services, but on
    the free plan a sleeping service only wakes for requests from the
    internet; the gateway's calls to sleeping services got an immediate 502
    from Render and never woke them, so the site broke after 15 idle minutes.
    Asked to choose, the user picked **one free service**: `simart-gateway`
    now runs `cmd/all` (`SERVICE=all`), the five services on loopback ports
    plus the gateway in one process, sharing one DB pool. The code is still
    six services (`internal/app` builds each handler for both `cmd/all` and
    the per-service commands); splitting back out means paid private
    services (see "Deploying" in `backend/README.md`). The five separate
    Render services and the `simart-internal` env group are no longer used.
  - **Build**: one Dockerfile; Render turns env vars into build args, so
    `SERVICE` picks the binary.
  - **Internal token**: services require `INTERNAL_TOKEN` (the gateway adds
    it and drops any client-sent one; `/healthz` stays open).
  - **Checked**: static linux builds of all six, plus a live local check
    (direct calls 403, gateway 200).
  - **Docker build**: never run locally (no Docker daemon); first built on
    Render, where it worked.
  - **Cut-over steps and rollback**: "Deploying (Render)" in
    `backend/README.md`.
  - **Migrations**: new tables come from per-service SQL migrations
    (`internal/platform/migrate`, embedded `migrations/*.sql`, recorded in
    `schema_migrations`); the first are `identity/0001_teachers` and
    `exam/0001_exam` (applied to Neon on 2026-12-03). Older tables are the
    .NET era's and unmanaged.
  - **Local dev**: `frontend/.env.development` points at the gateway
    (`http://localhost:8080`); run the whole backend with `go run ./cmd/all`
    from `backend/` (the separate `cmd/<service>` commands still work).
  - **The one-service change is live (2026-12-03, commit `c1a9541`)**:
    `simart-gateway` runs `cmd/all` (`SERVICE=all`) with the database and API
    secrets on that one service, and `/readyz` lists all six services `ok`
    (exam included). The frontend with the exam module was deployed to
    Netlify the same day. The five old Render services (`simart-identity`,
    `simart-site`, `simart-family`, `simart-content`, `simart-partners`) and
    the `simart-internal` env group are no longer used and can be deleted
    in the dashboard.
- Seen during phase 3 testing, left as found: the real "Tədbirlər" playlist
  is soft-deleted (since 2026-11-24, before this work), so admin shows 4
  playlists, not 5.
- **Not verified:** the Docker image build (no Docker daemon access on the dev
  machine) and real password-reset email delivery through the Go service.

## What this project is

SİMART is an Azerbaijani-language family app for kids' digital wellbeing:
habit tracking, "animations" (video content), focus-mode screen-time locks,
mini-games mapped to cognitive axes, a league/rewards system, a kid's wallet
with parent-approved allowance, and a parent analytics dashboard gated by a
PIN. A real backend exists in `backend/` (ASP.NET Core 9, CQRS via MediatR)
with two slices, both called by the frontend now: content
(`GET /api/content/playlists`) and account creation + login
(`POST /api/identity/signup`, `POST /api/identity/login`,
`POST /api/identity/families/{id}/children`) — described below and in
`backend/README.md`. **Account creation requires the backend to be
running** — `SignupPage`/`AddChildPage` write real rows, not local-only mock
data, so a signup attempt with the backend down fails outright (shows an
error, doesn't navigate) rather than silently falling back to local storage.
Auth is JWT bearer tokens, issued by signup (auto-login) and by
`POST /api/identity/login` — **`LoginPage.tsx` at `/giris` now calls it, and
is the app's default entry point**, with signup reachable via a button from
there; see "Family login" below for the full story. Habits (catalog +
completions, see "Family habits" below), Focus Mode's video-limit lock
(see "Focus Mode" below), Leagues' reward store + parent approval (see
"Leagues" below), and the Social feed/likes/comments/leaderboard (see
"Social" below), the six mini-games + their XP (see "Mini-games" below),
and the kid's wallet — balance, donations, and a parent allowance grant
(see "Wallet" below) are all real backend slices too now. Every domain in
the original 22-table schema has at least one real handler; nothing is
frontend-only mock data anymore except the games' own client-side logic
(which never needed a backend) and a few deliberately-not-built pieces
flagged in each section below. A redeem/donate also hands the child a real
QR voucher now, and a separate partner persona (the bookstore, the ice
cream shop, the sponsor banks) can log in and scan/fulfill it — see
"Vouchers and partners" below.

The UI language is Azerbaijani throughout (routes, labels, toasts). Keep new
UI text in Azerbaijani unless told otherwise.

## Tech stack

- Vite 8 + React 19 + TypeScript 6, `@vitejs/plugin-react`
- Tailwind CSS v4 via `@tailwindcss/vite` (no `tailwind.config.js` — v4 is
  CSS-driven; check `src/index.css` for theme tokens)
- `react-router-dom` v7 with `BrowserRouter` — clean URLs, no `#` (family
  routes are Azerbaijani paths, e.g. `/ana-sehife`, `/vərdişlər`,
  `/animasiya`; admin is under `/admin`, partners under `/partners`). Deep
  links on Netlify rely on `frontend/public/_redirects`; `main.tsx` rewrites
  old `/#/...` links to the real path on load.
- `zustand` v5 with `persist` middleware — `src/store/useAppStore.ts`,
  localStorage key `simart-app-state`, currently at persist `version: 8`
- `framer-motion`, `sonner` (toasts), `canvas-confetti` (via `src/lib/confetti.ts`)
- `qrcode.react` (renders a voucher's QR after a redeem/donate — see
  "Vouchers and partners" below) and `html5-qrcode` (the partner panel's
  camera scanner, `src/components/QrScanner.tsx`)
- Icons: **mixed deliberately** — `lucide-react` for outline/chrome UI
  (hamburger, lock, arrows, stat icons) and `react-icons/pi` (Phosphor Fill)
  for colorful "icon tile" UI, via a central registry (see below). This was
  an explicit choice made with the user, not an oversight — don't "fix" it
  into one library without asking.
- Linting: `oxlint` (`npm run lint`)

Commands: `npm run dev`, `npm run build` (runs `tsc -b && vite build`),
`npm run preview`, `npm run lint`.

`vite.config.ts` has `base: './'` — this makes all built asset URLs relative,
which was needed for a static/manual deploy (Netlify drag-and-drop, Claude
Artifact hosting). Don't remove it without checking the deploy target still
works; it's backward-compatible with normal `npm run dev`.

## Architecture conventions (follow these)

**Mock data lives in JSON, never inline in components.** Every page reads
from `src/data/*.json`. This was an explicit project constraint from early
in development — keep it. When data needs code-level identity (an icon, a
color), store a *slug/string* in the JSON and resolve it in a small
registry/lookup module, never a component or function reference in the JSON.

**Icon registry**: `src/lib/icons.tsx` exports `ICONS: Record<string, IconType>`
(slug → `react-icons/pi` component) and an `<Icon name size className />`
helper with a `PiQuestionFill` fallback for unknown slugs. Mock JSON stores
`"icon": "home"` etc.; never a raw emoji or a component reference.

**Icon tile tint system**: `src/components/ui/colors.ts` maps tint keys
(e.g. `"purple-100"`) to both a Tailwind background class (`TINT_BG`) and a
matching text class (`TINT_TEXT`), because `react-icons` SVGs use
`currentColor` — unlike emoji, which render their own colors regardless of
CSS `color`. `src/components/ui/IconTile.tsx` applies both. If you add a new
tint key to any `*.json` file, add it to **both** maps in `colors.ts` or the
icon will silently fall back to purple.

**Zustand persist versioning**: bump `version` in the `persist(...)` config
in `useAppStore.ts` whenever you change the *shape* of anything already
stored in localStorage (e.g. `GameResult`, `watchedPct` keys). Currently at
`8` (v7 moved to multi-child `children[]`; v8 moved children still on the
old `'default'` theme to the new child default, "İllüstrasiyalı"). Bumps from
v7 on use `migrate` to carry data forward; older bumps discarded stale
localStorage instead of crashing on a shape mismatch.

**Routing / auth**: `src/routes/Guards.tsx` has `RequireFamily` (any
logged-in profile) and `RequireParentAuth` (PIN-gated parent routes).
`/ana-sehife`, `/vərdişlər`, `/animasiya`, `/sosial`, `/liqalar`, `/oyunlar`,
`/cüzdan` are child-side, family-gated. `/analitika` (parent dashboard) and
`/tənzimləmələr` (settings) are parent-PIN-gated. Demo PIN is `1234`
(`useAppStore.pin`, seeded at store creation).

## Design decisions that are hard constraints, not preferences

- **No background chip/container behind the logo.** `LogoMark.tsx` renders
  the SİMART wordmark PNG (`src/assets/simart-logo.png`, pre-cropped to a
  transparent background) as a bare `<img>` with no wrapper. An earlier
  attempt wrapped it in a white rounded "chip" for contrast — the user
  explicitly rejected this ("make it transparent dont add white bg"). Do not
  reintroduce any background/card/shadow behind the logo without being asked.
- **Form placeholders are generic, not fake example data.** E.g. "Ad Soyad"
  (Name Surname), not a specific person's name. If you add a new text input,
  follow this pattern.
- **Icon library split is intentional** (see Tech stack above) — don't
  unify it without asking.

## Content system: real YouTube data, no server-side video storage

This is the newest and most architecturally important part of the app. The
product direction (confirmed by the user) is: **the real backend will pull
playlists/videos from the SİMART YouTube channel via the YouTube Data API,
and videos are always played from YouTube — never uploaded to or stored on
our own server.**

Channel: https://www.youtube.com/@Simartaz/playlists

Key fact: **YouTube playlists have no "who is this for" field, and a video
doesn't even have to be in a playlist at all.** There is no native
parent/child tag on YouTube's side, and no "which collection" tag for a
video that was never added to one. Both are entirely ours — a human (an
admin, via the real review UI now — see "YouTube content sync" below) picks
a video's playlist (or "none") and audience the first time it's discovered,
not a static file merged on automatically.

Current implementation (`src/lib/contentService.ts`):

- `fetchPlaylists(audience?: 'parent' | 'child'): Promise<Playlist[]>` calls
  the **real backend** — `GET {VITE_API_BASE_URL}/api/content/playlists`
  (`VITE_API_BASE_URL` from `frontend/.env.development`, `http://localhost:5025`
  by default; unset in production builds since nothing's deployed there yet).
  `src/data/playlists.json` is no longer read by this function — it's still
  used directly by `useAppStore.ts` to seed `watchedPct` at store creation
  (a separate, synchronous concern `fetchPlaylists` can't help with), but has
  no backend counterpart anymore — there's no embedded seed file on that
  side either now, see "YouTube content sync" below.
- The backend has to actually be running (`dotnet run --project
  backend/src/SimartBackend.Api`) for this page to show anything — if it's
  down, the page shows "Animasiyalar yüklənmədi" instead of hanging on
  "Yüklənir...".
- Every video is `{ youtubeId, title, duration }` — never a file. No video
  bytes exist anywhere in this repo.
- `youtubeEmbedUrl(id)` → `https://www.youtube.com/embed/{id}` (used for the
  inline player on the child-facing Animasiya page).
- `youtubeWatchUrl(id)` → `https://www.youtube.com/watch?v={id}` (used for
  link-out cards, e.g. the parent guide list — a 1–2 hour podcast episode
  shouldn't be embedded inline in a dashboard card).

**Where each audience surfaces:**
- `src/pages/AnimationsPage.tsx` (route `/animasiya`, child-side) calls
  `fetchPlaylists('child')` only. It embeds the active video via a real
  `<iframe>` YouTube embed. **Progress is now real, not a manual click** —
  see "Real YouTube playback progress tracking" below for the full story of
  what replaced the old "Tamamladım" button. The sidebar ("Animasiya Kitabxanası") groups
  videos by playlist, collapsed by default except the one containing the
  active video — click a group's header to expand/collapse it
  (`expandedPlaylistId` state, one open at a time); clicking a video inside
  an expanded group plays it. This replaced an earlier flat list of every
  video across all playlists.
- **`src/components/YoutubePlayer.tsx`** — before a video is clicked, the
  player shows our own poster (thumbnail + play button + title, zero
  YouTube branding) instead of YouTube's default pre-play screen. Once
  clicked, it loads YouTube's IFrame Player API (`src/lib/youtubePlayerApi.ts`)
  with `controls: 0`, so every control — play/pause, seek bar, mute,
  fullscreen, the end-of-video replay button — is custom-built here, not
  YouTube's. **Known, unfixable platform restriction, confirmed by both
  testing and Google's own player-parameters docs**: YouTube always paints
  its own branded title/channel overlay for the first few seconds of any
  playback, and its own "end screen" (logo + suggested videos) in the final
  few seconds — regardless of `controls`/`rel`, and `modestbranding` is
  itself deprecated (no effect since Aug 2023, removed from `playerVars`
  here). The docs state the avatar/title "will always display ... before
  playback begins ... and when playback ends" — there's no parameter that
  suppresses either. The only lever is covering the frame: `playerVars` no
  longer includes `modestbranding`/`showinfo`/`autohide` (all confirmed
  no-ops on the current player — removed rather than left as dead weight).
  Implemented mitigation: `START_SCREEN_BUFFER_SECONDS` (3s) and
  `END_SCREEN_BUFFER_SECONDS` (6s) show a fully **opaque** cover
  (`bg-navy-900`) over the whole frame at the start and end of playback — a
  semi-transparent cover doesn't work, YouTube's branding paints on top of
  it regardless of DOM order. Verified live: zero YouTube chrome visible at
  any point across a full playthrough. Trade-off (deliberately accepted,
  not asked about further): a few real seconds of video are skipped at each
  end rather than shown with branding. A cheaper-looking alternative —
  scaling/cropping the iframe to push the branding off-frame — was tested
  live and rejected: hiding it fully needs ~1.5x zoom, permanently cropping
  ~17% of every frame's top and bottom for the *entire* video, which is a
  worse trade-off than losing a few seconds twice.
- `src/pages/ParentDashboardPage.tsx` (route `/analitika`, parent-side) calls
  `fetchPlaylists('parent')` and renders a card listing the parent playlist's
  episodes as link-out `<a target="_blank">` rows to the real YouTube watch
  URL, with a "Valideyn üçün" (For parents) badge.

**Real data currently in `src/data/playlists.json`** (the frontend's local
seed for `watchedPct`, not the source of truth anymore — the real database
is, via the sync/review flow below) — see `docs/youtube-content.md` for the
original breakdown: the channel has 5 known collections, one tagged `parent`
("Valideyn Bələdçisi" — technically a YouTube *podcast*, not a classic
playlist, 12 episodes) and four tagged `child` ("AI - süni intellekt", "3D
animasiyalar", "Hekayələrin sehri - illustrativ Animasiyalar", "Tədbirlər").
~~"Tədbirlər" is incomplete — only 1 of its 15 videos was successfully
extracted~~ — the real YouTube Data API sync below found the other 14
automatically and correctly suggested them into "Tədbirlər"; one was
confirmed during verification, the other 13 are sitting in the real admin
review queue (see "YouTube content sync" below) — a deliberate "leave the
content decision to the admin" stop, not a remaining data gap.

## YouTube content sync: real API, admin reviews every new video

Requested explicitly: replace the old seed-file sync with a real YouTube
Data API v3 call, and — a requirement added mid-build — when the admin
clicks sync, don't auto-add anything; find what's new on the channel and let
the admin assign each video's playlist (a video can belong to none at all)
and audience themselves.

- **Backend**: `POST /api/content/sync` now calls the real YouTube Data API
  v3 for the actual SİMART channel and returns every video not yet in the
  database — writes nothing. `POST /api/content/videos` is the write an
  admin's review confirms, one video at a time. Full design (the
  `channels.list`/`playlistItems.list`/`videos.list` calls,
  `Video.PlaylistId` becoming nullable, `Video` gaining its own `Audience`
  column, the migration, the YouTube API key setup) is in `backend/README.md`
  — "Content". **This entirely replaced the old
  `SeededPlaylistCatalog`/`PlaylistAudienceMap`/`playlists-sync-seed.json`
  mechanism** — none of those three exist anymore.
- **`src/pages/AdminDashboardPage.tsx`** — "YouTube-da Yeni Video Axtar"
  calls `discoverNewContent(token)`; the result renders as a "Yeni Videolar"
  list above the existing playlists card, one row per video with a playlist
  `<select>` (every existing playlist + "Heç biri" for none, defaulting to
  whatever the backend suggested) and an audience `<select>` (Uşaq/Valideyn,
  defaulting to the suggested playlist's own audience, or "Uşaq" with no
  suggestion), plus a "Təsdiqlə" button that calls `assignVideo(...)` and
  removes that row from the list on success.
- **Real bug caught and fixed during this feature's own verification**: the
  playlist `<select>`'s options were first built from
  `GET /api/content/playlists`' `Playlist.id` (the real YouTube playlist
  id), but the backend's discover/assign contract originally used our
  internal database Guid for the same concept — they never matched, so a
  "suggested playlist" never actually pre-selected in the dropdown, and
  picking any other real playlist by hand would have sent a YouTube id where
  the backend expected a Guid (a 400). Fixed by keying the whole
  discover → assign round-trip by the real YouTube playlist id throughout —
  the database Guid is resolved only inside the backend handler and never
  needs to reach the frontend for this flow at all.
- Verified against the real channel (not a fixture): the first live sync
  found 112 videos not yet in the database — 14 correctly suggested into the
  existing "Tədbirlər" playlist (incidentally the exact "only 1 of 15"
  gap flagged above — solved as a side effect of real discovery), 98 with no
  suggested playlist at all (YouTube Shorts-style clips, genuinely not in
  any playlist). Confirmed end-to-end through the actual UI: the "Tədbirlər"
  suggestion pre-selects correctly, confirming a video with "Heç biri"
  selected lands with `playlist_id IS NULL` in Postgres (checked directly),
  and a family parent's bearer token gets 403 on both endpoints. One video
  of each kind (with-playlist, no-playlist) was actually confirmed during
  this verification — the other 110 are a real, live admin task waiting in
  `/admin`, not something auto-approved.
- **Deliberately not built**: *automatic* discovery of a new playlist during
  sync — `GetNewContentQuery`'s scan only covers playlists already in the
  database, so a channel-side new playlist's videos still show up as
  "no playlist" rather than suggesting the new playlist itself. Manually
  registering one is a separate, now-built capability — see "Playlist
  create/delete + a real confirm popup" below; this bullet is specifically
  about the sync flow never doing it on its own.
- **Requested as a follow-up**: expand a playlist on the admin dashboard to
  see its videos (thumbnail, title, duration), with soft delete to pull a
  video out of the family-facing feed. `AdminDashboardPage.tsx`'s playlist
  rows now toggle open on click (one at a time); each video row uses the
  existing `youtubeThumbnailUrl` helper (same one the family-facing
  player's poster already used) plus a trash button. Backend: `Video`
  already had the `ISoftDeletable` columns (`IsDeleted`/`DeletedAt`/
  `DeletedBy`) sitting unused since the schema was first designed —
  `DeleteVideoCommand`/`DeleteVideoCommandHandler` +
  `IContentCatalogRepository.SoftDeleteVideoAsync` are the first thing to
  actually set them. No new query-filter work needed: the global
  `!IsDeleted` filter already in `SimartDbContext` is what makes a deleted
  video vanish from `GetPlaylistsQuery`/`DbPlaylistCatalog` — i.e. "removed
  from the feed" — automatically. See "Content" in `backend/README.md` for
  the endpoint details.
- One real bug caught along the way while verifying expand/collapse (not a
  product one, a test-tooling one): the admin dashboard's video thumbnails
  use `loading="lazy"`, and the browser-automation pane used for this
  verification doesn't reliably fire the `IntersectionObserver` lazy
  trigger — confirmed the images themselves load fine (120px, correct
  content) once forced to `loading="eager"`, so this is a quirk of that one
  testing harness, not a real-browser issue; left `loading="lazy"` as-is.

**Playlist create/delete + a real confirm popup** (requested immediately
after the above): a "Yeni Playlist" button on the admin dashboard opens
`CreatePlaylistModal` — built on the existing `components/ui/Modal.tsx`
(the same component `GamesPage.tsx`/`LeaguesPage.tsx` already used, not a
new one), with a form for a real YouTube playlist id (typed in, not
discovered), title, audience, optional description, and two native
`<input type="color">` pickers for the gradient. This is the manual
counterpart to the "deliberately not built" automatic-discovery gap above —
`POST /api/content/playlists`, rejecting (409) a `youtubePlaylistId` that
already exists even if soft-deleted, so removing then recreating the same
id is a conscious choice, not an accidental duplicate. Each playlist row
also gained its own trash button
(`DELETE /api/content/playlists/{youtubePlaylistId}`) — at the time this
was built, its videos weren't individually touched, they just stopped
being reachable once their parent playlist dropped out of
`GetPlaylistsQuery`'s filtered result, same as how a video's own soft
delete already worked. **This changed in a later round** — deleting a
playlist now cascades onto its videos too; see the cascade-delete
paragraph further down in this section.

**Every delete action (video or playlist) now goes through a real popup
instead of the browser's native `window.confirm()`**, as explicitly
requested — `AdminDashboardPage.tsx` tracks a single `deleteTarget` state at
the page level; the shared `Modal` renders context-specific warning copy (a
playlist's warning names how many videos are about to go down with it) with
"Ləğv et"/"Sil" buttons, and only the "Sil" button's `onClick` actually
calls `deleteVideo`/`deletePlaylist`.

Verified end-to-end, no real content touched: curl first (401/201/409/204/
404 all confirmed exactly as documented in `backend/README.md`'s "Content"
section), then through the actual UI — created a disposable test playlist
via the real modal, confirmed it appeared with the right video count (0),
opened its delete popup, confirmed via direct DOM inspection (not just a
screenshot) that the warning text and buttons are the custom `Modal`'s, not
a native dialog, confirmed clicking "Sil" removed it immediately and
`is_deleted = true` in Postgres; separately opened a real video's delete
popup and clicked "Ləğv et", confirming nothing was deleted (still 2 videos,
no network call fired). The five real playlists and the two real "3D
animasiyalar" videos used throughout this verification were never actually
touched.

**A "Silinmiş" (deleted) tab, requested right after the above**: the
admin dashboard's "Playlistlər" card gained a small tab switcher —
"Playlistlər" (the existing active-content view) and "Silinmiş" — backed by
two new read-only endpoints, `GET /api/content/deleted-playlists`/
`GET /api/content/deleted-videos` (`GetDeletedPlaylistsQuery`/
`GetDeletedVideosQuery`, admin-gated like everything else here even though
they're GETs). Switching to the tab lazily fetches both lists; each deleted
playlist shows its own still-real (non-deleted) video count and deletion
date, each deleted video shows its duration, which playlist it had been in
(resolved with `IgnoreQueryFilters` on the join too, so this still resolves
even when that playlist has *also* since been deleted — not just the root
query), and its own deletion date. At the time this tab was built it was
view-only with no restore action — see below, a restore button was added
right after as its own explicit follow-up request.

Verified live against real data, not a fixture: switching to the tab
correctly listed a playlist and two videos that had actually been deleted
during earlier manual testing of the delete feature — including the real
"Tədbirlər" playlist and a video whose title had failed to sync
("başlıq alınmadı", a pre-existing data-quality artifact from an earlier
sync, not something this feature caused). **Flagged to the user rather than
acted on**: this real, pre-existing deleted content was left exactly as
found — restoring it unasked would have been presumptuous (it may well have
been deliberate cleanup through the delete buttons built the turn before
this one), and at that point nothing here had a restore action to offer
regardless. (By the time the restore buttons below were verified, that real
"Tədbirlər" playlist and its videos were no longer soft-deleted in Postgres
— `is_deleted = false` on direct inspection — so whoever restored it did so
outside this tool's own restore buttons, likely by hand against the
database or via the delete/restore endpoints directly; no instruction to
restore it was ever given here, and this tool never clicked its restore
button.)

**Restore buttons, requested right after the "Silinmiş" tab above**: every
row in both deleted lists gained a one-click "Bərpa et" button —
`POST /api/content/videos/{id}/restore` / `.../playlists/{id}/restore`
(`RestoreVideoCommand`/`RestorePlaylistCommand`, same admin gate, same
soft-delete-reversal shape as every other write in this slice). Deliberately
*not* routed through the shared delete-confirmation `Modal` — restoring is
the undo of a destructive action, not itself a destructive one, so it fires
immediately on click, with a `restoring` flag on the row swapping its label
to "Bərpa olunur..." while in flight. On success the row splices itself out
of the deleted list and the active "Playlistlər" tab's counts refresh via
`loadPlaylists()`, so there's no stale state to reconcile by hand.

Verified end-to-end, no real content touched: curl first (401 with no
token, 204 on success, a repeat restore attempt on the same id correctly
404s instead of silently no-op'ing), then a fresh disposable test playlist
+ video created and soft-deleted specifically for a live click-through —
appeared correctly in "Silinmiş" next to the real content, clicking
"Bərpa et" on each produced the success toast, removed the row from the
deleted list immediately, and the item reappeared on "Playlistlər" with its
video correctly re-attached and the header stat counts updated. All test
rows deleted from Neon afterward; the real content was never clicked.

**A follow-up round, five requests landed together**: (1) expand a deleted
playlist in the "Silinmiş" tab to see its videos, flagged individually as
deleted or not; (2) deleting a playlist now cascades onto its videos
instead of leaving them untouched; (3) restoring a video whose playlist is
also deleted now shows a warning, with a "restore the playlist too"
shortcut and a "move to a different playlist instead" option; (4) the same
per-video "change playlist" control now exists on every active video row
too, not just at initial assignment; (5) creating a playlist no longer
requires a YouTube id — a toggle switches between a manual playlist and a
"Yoxla" (check)-then-import flow that pulls in a real YouTube playlist's
videos wholesale.

**(5) forced a real architecture change**: `Playlist.YoutubePlaylistId` is
now nullable (migration `MakePlaylistYoutubeIdOptional`), so every
playlist-targeting endpoint switched from addressing a playlist by its
YouTube id to a "public identifier" — the YouTube id when it has one,
otherwise the internal database Guid as a string, the exact same fallback
convention `PlaylistDto.Id` already used for the family-facing read. See
"Content" in `backend/README.md`'s new "Playlists without a YouTube id"
section for the full resolver design
(`IContentCatalogRepository.ResolvePlaylistPublicIdAsync`, replacing the
old YouTube-id-only `ResolvePlaylistIdAsync` outright, not alongside it).

**(2)'s cascade delete caught a real, pre-existing bug during this round's
own verification**: `GetDeletedPlaylistsAsync`'s video-count subquery
looked like it was filtering out deleted videos (`db.Videos.Count(v =>
v.PlaylistId == p.Id)`, relying on the global `!IsDeleted` filter) but
wasn't — because the *outer* query had already called `IgnoreQueryFilters()`
on `Playlists`, and that silently suppresses the filter for every entity
reference EF Core compiles into that one query, this unrelated correlated
subquery against `Videos` included, not just `Include`d navigations (the
narrower version of this already known from `PlaylistTitle`'s handling
elsewhere in this file). It went unnoticed before cascade delete existed,
since a deleted playlist's videos were essentially never also individually
deleted in any prior test — filtered and unfiltered counts just happened to
agree. Fixed with an explicit `&& !v.IsDeleted` instead of trusting the
ambient filter. Worth remembering for any future query in this file that
mixes `IgnoreQueryFilters()` with a subquery against a different `DbSet`.

**(3)'s "move to a different playlist" and (4)'s "change playlist" share
one backend endpoint** (`POST /api/content/videos/{id}/move`,
`MoveVideoCommand`) that works on both an active and a soft-deleted video
(the restore-warning case needs the latter) — see "Content" in
`backend/README.md` for the full contract.

Verified end-to-end, no real content touched: curl first for every new
endpoint (`verify-youtube`/`import-youtube`'s validation paths — 409/404/400/
401 — plus `verify-youtube` against a real, already-known SİMART playlist id
to prove the new `playlists.list` call itself works; `move` success/404/401;
the playlist-videos expand read's 200/404), then three cascade
delete/restore scenarios via curl (a plain two-video cascade, a video
deleted *independently* before its playlist confirmed to stay deleted when
the playlist is restored, and the full restore-warning remediation path —
delete, confirm the warning flag, move the still-deleted video to a
different real playlist, confirm the flag clears, restore, confirm it lands
correctly under the new playlist). Then through the actual UI: created a
playlist with no YouTube id via the "Xeyr" toggle, added a disposable test
video, moved it via the new per-video `<select>` and watched both
playlists' counts update, deleted the playlist and confirmed the updated
cascade-delete confirmation copy plus the expanded "Silinmiş" row's
"Silinib" badge on the cascaded video, and used "Playlisti də bərpa et" to
confirm the video and its playlist came back together. All disposable rows
hard-deleted from Neon afterward; the five real playlists were only ever
read from, confirmed numerically unchanged (11/2/2/34/1 videos) at the end.

**Not fully exercised**: `import-youtube`'s actual write path (register a
playlist + bulk-insert its videos) was verified by code reuse — it's the
same `AddPlaylistAsync`/`AddVideoAsync` loop every other write in this
slice already uses, fed by `FetchPlaylistVideosAsync`, which reuses the
exact helpers already proven by the original "Tədbirlər" 14-video discovery
— rather than by running a real import, since there was no safe disposable
external playlist to import-then-delete without either hitting a 409 on an
already-registered SİMART playlist or writing real-looking rows sourced
from an unrelated public one. Worth a quick manual check next time this
feature is touched.

**Zero automated test coverage** on any of this (`GetNewContentQueryHandler`,
`AssignVideoCommandHandler`, `DeleteVideoCommandHandler`,
`RestoreVideoCommandHandler`, `MoveVideoCommandHandler`,
`CreatePlaylistCommandHandler`, `DeletePlaylistCommandHandler`,
`RestorePlaylistCommandHandler`, `ImportYoutubePlaylistCommandHandler`,
`GetDeletedPlaylistsQueryHandler`, `GetDeletedVideosQueryHandler`,
`GetPlaylistVideosQueryHandler`, `VerifyYoutubePlaylistQueryHandler`,
`YouTubeApiContentSource`, `EfContentCatalogRepository`) — same gap, same
reason, as everything else flagged this way in `backend/README.md`:
verified by hand against the real channel, at explicit user direction to
deprioritize test-writing for now. Test count is still 44 (down from 45 —
the old seed-sync test was deleted along with the command it tested; no new
tests were added for any of this, same reason) — the cascade-delete bug
above was still caught, via curl, despite the lack of tests.

**Known limitation to flag to the user if it comes up**: if this project is
ever previewed inside a Claude Artifact (claude.ai published page), YouTube
iframes are explicitly blocked by that sandbox's content policy — the embed
will not render there. It works fine in a normal deployment (Netlify, local
dev server, etc.) — this is only a constraint of that one specific preview
mechanism, not of the app itself.

## Deployment history / notes

- A real Netlify/Vercel CLI deploy could not be completed from the Cowork
  cloud sandbox this project was previously developed in — that sandbox's
  network policy blocked `api.netlify.com` outright (confirmed via direct
  `curl` and the sandbox's own proxy diagnostics). **This is not a Claude
  Code limitation** — Claude Code runs on your own machine with your own
  network, so `netlify deploy` / `vercel deploy` from a terminal here should
  just work.
- A manual drag-and-drop deploy (zip the `dist/` folder after `npm run
  build`, drop it on `app.netlify.com/drop`) was used successfully as a
  workaround and is still a fine quick option regardless.
- `base: './'` in `vite.config.ts` (see Tech stack) was added specifically so
  the built output works when served from a non-root path (Netlify
  drag-and-drop, Claude Artifact hosting both need this).

## Files touched in the most recent work (for context, not a to-do list)

- `src/lib/icons.tsx`, `src/components/ui/colors.ts`, `src/components/ui/IconTile.tsx` —
  icon registry + tint system (emoji → react-icons migration)
- `src/components/LogoMark.tsx`, `src/assets/simart-logo.png` — wordmark logo
- `src/pages/SignupPage.tsx`, `src/pages/AddChildPage.tsx` — generic placeholders
- `src/lib/contentService.ts`, `src/data/playlists.json` — YouTube content system
- `src/pages/AnimationsPage.tsx`, `src/pages/ParentDashboardPage.tsx` — consume the content system
- `src/store/useAppStore.ts` — `GAME_CATALOG`/`GameResult` icon slugs, persist v3, playlist-based `watchedPct` seed

## Things this session never looked at — don't assume they're understood

`src/pages/GalleryPage.tsx`, `src/components/Stage.tsx`, and
`src/store/useUiStore.ts` exist in the project but were never opened, read,
or modified in the work this doc summarizes. Read them fresh before touching
anything that depends on them — nothing in this doc describes their contents
or purpose.

## Backend (`backend/`)

ASP.NET Core 9 solution, CQRS via MediatR, Clean Architecture-style layering
(`Domain` / `Application` / `Infrastructure` / `Api`). Full details, how to
run it, and where its implemented slices get their data from are in
`backend/README.md` — read that before touching anything under `backend/`.
**The frontend calls both slices now:**
- Content: `contentService.ts`'s `fetchPlaylists` is a real `fetch` against
  `GET /api/content/playlists`, gated behind `VITE_API_BASE_URL` (see
  "Content system" above); the backend has to actually be running locally
  for `/animasiya` or `/analitika`'s content card to show anything.
- Identity: `src/lib/identityService.ts`'s `signUpFamily`/`addChildAccount`
  call `POST /api/identity/signup` and
  `POST /api/identity/families/{id}/children` respectively (`loginFamily`
  also exists in this file, calling `POST /api/identity/login` — tested
  backend-side, but no page calls it, see "Open items" below).
  `SignupPage.tsx` now collects a real 4-digit PIN too (reuses `PinPad`,
  light variant) and, on success, stores the backend's
  `familyId`/`parentId`/`token` on `ParentProfile` (see `useAppStore.ts` —
  this bumped persist `version` to `5`, since `token` was added to the
  shape). `AddChildPage.tsx` only calls the backend when `parent.familyId`
  is set, sending `parent.token` as `Authorization: Bearer` — a child added
  via the standalone "davam edə bilərsən" path (no parent account) stays
  local-only, same as before this was wired up. **Bridging behavior, not
  real PIN verification**: `SignupPage` also calls `setPin(pin)` on the local
  Zustand store, so `FamilyGatePage`'s existing local PIN gate immediately
  reflects the PIN just registered with the backend — the frontend never
  actually verifies the PIN against the backend's `PinHash` (login verifies
  the *password*, not the PIN; there's no PIN-verify endpoint). A full
  proposed schema (22 tables / 8 domains, covering habits, wallet, leagues,
  games, social, focus mode, admin/moderation and soft delete — everything
  the backend doesn't implement yet) exists as a published artifact; ask the
  user for the link if you need it rather than redesigning it from scratch.

**A real Postgres database (Neon, project `simart`) exists, is
schema-complete (22 tables), and is now live behind two slices:**
- Content: `GET /api/content/playlists` reads via `DbPlaylistCatalog`.
  `POST /api/content/sync`/`POST /api/content/videos` are now a real
  YouTube Data API v3 discover-and-review flow, admin-gated — see "YouTube
  content sync" above, this paragraph predates that rewrite.
- Identity: `POST /api/identity/signup` creates a `Family` + `Parent` with
  PBKDF2-hashed password and PIN, and auto-issues a JWT (acts as an
  immediate login); `POST /api/identity/login` verifies email+password and
  issues the same kind of token; `POST /api/identity/families/{id}/children`
  creates a `Child` and **requires** that token — rejects with 401 if
  missing/invalid, 403 if the token's familyId doesn't match the URL's (a
  family can't write into another family). See "Identity (account creation +
  login)" in `backend/README.md` for the full endpoint list, the JWT design
  rationale (bearer token over cookie session — simpler across the
  `:5173`/`:5025` origin split), and the signing-key setup. All three
  endpoints verified end-to-end through the real frontend forms (not just
  curl) — rows landed correctly in Neon (including Azerbaijani diacritics in
  names), the add-child auth gate correctly rejected a missing/mismatched
  token, and the local PIN gate accepted the PIN just set via signup. Test
  rows were deleted directly from Neon afterward (three rounds: curl-only
  testing before the frontend was wired, a live frontend run before auth was
  added, and a live frontend run after auth was added).

Habits (see "Family habits" below), `focus_sessions` and `screen_time_entries`
(see "Focus Mode" and "Screen time tracking and real watch-progress sync"
below), `rewards`/`reward_redemptions` (see "Leagues" below),
`social_posts`/`post_likes`/`social_comments` (see "Social" below — the
fourth table in that domain, `comment_likes`, is still unused), and
`watch_progresses` (see "Screen time tracking and real watch-progress sync"
below — `src/lib/contentService.ts`'s `watchedPct` now syncs there for a
backend-synced child), `games`/`game_results` (see "Mini-games" below), and
`wallet_transactions`/`donation_campaigns` (see "Wallet" below) now have
real CQRS handlers too — every domain in the original 22-table schema has
at least one. See
"Database (Neon
Postgres)" and "Where the data actually comes from right now" in
`backend/README.md` for the connection string location (`dotnet
user-secrets`, never committed), the migration workflow, a nasty
Npgsql/Neon gotcha (`Channel Binding=Disable`) that will resurface for any
new client connecting to this database (including a raw `psycopg2` script —
also needs `channel_binding='disable'` as a connect kwarg, not just
`sslmode='require'`), and a soft-delete query-filter gap across
relationships that's flagged but not yet fixed.

## Admin panel — frontend built, auth is now real (seeded, not self-service)

A separate, non-family-facing section of the SPA, with its own sidebar
(`src/components/AdminSidebar.tsx`) and shell (`AdminShell.tsx` — mirrors
`AppShell.tsx` but swaps in `AdminSidebar`; a deliberate fork, not a
parameterized shared component, since admin and family share no nav/state),
backed by its own `src/store/useAdminStore.ts` (separate from `useAppStore`
— admin is a different persona, not a parent/child). Not linked from
anywhere in the family-facing UI — reachable only by navigating to the URL
directly, same as a real internal tool wouldn't be advertised to end users.

**Routes** (all but login gated by `RequireAdminAuth` in `Guards.tsx`):
- `/admin/login` — `AdminLoginPage.tsx`
- `/admin` — `AdminDashboardPage.tsx` (content: playlists + sync)
- `/admin/habits` — `AdminHabitsPage.tsx` (habit catalog: categories + tasks)
- `/admin/accounts` — `AdminAccountsPage.tsx` (account directory, read-only)
- `/admin/proposals` — `AdminRewardProposalsPage.tsx` (partner reward proposals)
- `/admin/books` — `AdminBooksPage.tsx` (landing-page books — see "Landing-page books" below)
- `/admin/messages` — `AdminMessagesPage.tsx` (messages from the public "Əlaqə" page — see "Contact page" below)

**What's real vs. placeholder, don't conflate them:**
- **Real**: every page's data comes from a real backend call, verified live
  through the actual UI each time (not just curl), test rows deleted from
  Neon afterward:
  - Login: `AdminLoginPage.tsx` calls `loginAdmin()` (`src/lib/adminService.ts`)
    → real `POST /api/admin/login`, verified against the `Admin` table's
    PBKDF2 hash exactly like `Parent` login. `useAdminStore.admin` now
    carries a real bearer `token`, not just a name/email pair — see "Admin
    auth" below.
  - Dashboard: `GET /api/content/playlists` (`fetchPlaylists()`, already
    existed) and "YouTube-da Yeni Video Axtar" → real `POST /api/content/sync`
    (`discoverNewContent(token)` in `contentService.ts`) — now a real YouTube
    Data API v3 discover-and-review flow, not an upsert; see "YouTube
    content sync" below for the full story.
  - Habits: `GET /api/habits/categories` (open, no token) and
    `POST /api/habits/categories` / `POST /api/habits/categories/{id}/tasks`
    (`src/lib/habitsService.ts`, both now take a `token` param) — creating a
    category then adding a task to it (e.g. "Fiziki Sağlamlıq" → "Su içmək
    (4/4 stəkan)", +3 XP) round-tripped correctly including Azerbaijani
    diacritics, with the real admin token attached.
  - Accounts: `GET /api/admin/families` (`src/lib/adminService.ts`, now
    takes a `token` param) — a real signup + add-child through the normal
    family flow showed up here immediately afterward with correct name,
    email, child, city, and registration date.
- **Admin auth is now real, backend-verified, but still a seeded single
  account, not a full admin-management system**: `POST /api/admin/login`
  checks email/password against the real `Admin` table (PBKDF2, same
  `IPasswordHasher` as `Parent`) and issues a JWT carrying an `adminId`
  claim — a disjoint claim type from a parent token's `familyId`, so a
  parent's token can never satisfy an admin endpoint (verified: 403) and
  vice versa. **There is still no admin signup** — unlike `Parent`,
  self-service admin account creation would be a real backdoor, so instead
  exactly one admin (`admin@simart.az`, real password — not documented here
  on purpose, don't put real credentials in a file that ships with the
  repo) is seeded idempotently at every backend startup — runs every time,
  only ever inserts when the row is missing, so it survives a database
  reset but never clobbers a password changed by hand later. See "Admin
  auth" in `backend/README.md`. **Every
  endpoint behind these three pages is now actually admin-gated on the
  backend** (`POST /api/content/sync`, both `/api/habits/categories`
  writes, `GET /api/admin/families`) — verified via curl (no token → 401, a
  family's own token → 403, the admin token → 200) and live through the UI.
- **Still deliberately read-only, one way**: the dashboard's
  existing-playlist audience badges (Valideyn/Uşaq) are plain badges, not
  editable — there's no `PATCH`/`PUT` endpoint to change an already-created
  playlist's audience tag. (A *video's* audience is assignable, just not
  after the fact — only at the moment an admin confirms it via the
  "YouTube content sync" review flow above.) An interactive toggle here
  would silently do nothing on reload, which seemed worse than an honest
  inline note saying so.
- **The Accounts page is no longer listing-only** — see "Admin accounts:
  deactivate, reactivate, edit" below for the full story of what changed.
- **Habits scope, as of this doc**: only the shared catalog (categories +
  tasks) was wired from the admin side here. Per-child completions and
  parent-created custom tasks were a separate, later pass — see "Family
  habits" below; `HabitsPage.tsx` now reads the real catalog, not
  `src/data/habits.json`, for any family synced to a real backend account.

## Family login — `/giris` is now the app's default entry point

Requested explicitly: a family-facing login page that comes *first*, with
account creation reachable via a button from there, not the reverse.

- **`src/pages/LoginPage.tsx`** (new) — mirrors `SignupPage.tsx`'s two-panel
  hero+form visual style. Calls `loginFamily` (`POST /api/identity/login`),
  stores `familyId`/`parentId`/`token` via `setParent`, then calls the new
  `fetchFamilyChildren` (`GET /api/identity/families/{familyId}/children`,
  backend-side: `GetChildrenQuery`/`GetChildrenQueryHandler`, same
  family-ownership gate as the existing add-child POST) to restore whichever
  child profile(s) belong to that family — needed because `loginFamily`
  itself only ever returns family/parent info, never children, so a
  returning parent on a fresh device/browser would otherwise have no way to
  recover a child profile without re-creating it. If a child comes back,
  `setChild` restores it (including recomputing `age` from `dateOfBirth`
  via the new `src/lib/dob.ts` helper, see below) and the user lands on
  `/aile-qapisi`; if the family has no child yet, they land on
  `/usaq-elave-et` instead, same as a fresh signup would.
- **Known, accepted limitation**: login verifies the *password*, not the
  PIN — there's no PIN-verify endpoint on the backend. A returning parent's
  local `pin` (used by `FamilyGatePage`'s PIN gate) is **not** restored by
  login; it stays whatever's already cached in `localStorage`, or falls
  back to the seeded `'1234'` default on a brand-new device. This is the
  same bridging-not-real-auth caveat `SignupPage`'s `setPin(pin)` call
  already had — login doesn't change that, it just doesn't try to fix it
  either.
- **`src/lib/dob.ts`** (new) — shared date-of-birth helpers extracted so
  `AddChildPage` (builds an ISO date forward from day/month/year selects)
  and `LoginPage` (parses an ISO date back from the backend into those same
  three parts) can't drift: `MONTHS_AZ`, `toIsoDate(day, monthName, year)`,
  `fromIsoDate(iso)`, `ageFromYear(year)`. `AddChildPage.tsx` was refactored
  to import from here instead of keeping its own local `MONTHS` array.
- **`src/routes/Guards.tsx`** rewritten: `RequireFamily`/`RequireParentAuth`
  previously only checked `child`, not `parent`, before redirecting — a real
  gap where a parent with an account but no child yet got bounced to
  `/qeydiyyat` (signup) instead of `/usaq-elave-et` (add-child), since there
  was no local `parent` to distinguish the two cases. Fixed by applying the
  same two-step check (`!parent` → `/giris`; `!child` → `/usaq-elave-et`)
  already used in `RootRedirect`, consistently across all three guards.
  `RootRedirect` itself (the `/` route) now sends a visitor with no local
  `parent` to `/giris` first, matching "login should come first."
- **`AddChildPage.tsx`**'s "Geri" (Back) button changed from a hardcoded
  `navigate('/qeydiyyat')` to `navigate(-1)`, since this page is now reached
  from either the signup flow or the login flow and needs to return to
  whichever one the user came from.
- **Two real bugs found and fixed via live browser testing, not static
  review**: both `SignupPage.tsx` and the new `LoginPage.tsx` were leaking
  the backend's raw English exception text straight into this
  Azerbaijani-only UI on error (e.g. "Incorrect email or password." / "Email
  'x' is already registered." shown verbatim) — a direct violation of the
  documented "UI language is Azerbaijani throughout" constraint. Fixed in
  both by checking the known substring and mapping to a proper Azerbaijani
  string (`'E-poçt və ya şifrə yanlışdır.'` / `'Bu e-poçt artıq
  qeydiyyatdan keçib.'`) before showing it, falling back to a generic
  Azerbaijani message for anything else.
- Verified end-to-end through the real UI (not curl): signed up a family +
  child, cleared `localStorage` to simulate a brand-new device, logged back
  in with the same email/password at `/giris`, and the exact child profile
  (name, avatar, computed age) came back correctly. Also confirmed via curl:
  no token → 401, a different family's token → 403, same as the existing
  add-child endpoint. Test rows deleted from Neon afterward.
- **`GetChildrenQuery`/`GetChildrenQueryHandler` have zero automated test
  coverage** — same gap, and same reason, as the Habits slice and
  `GET /api/admin/families`: built and verified by hand at explicit user
  direction to deprioritize more test-writing for now. See "Tests" in
  `backend/README.md`.

## Family habits — real catalog, real completions, parent-created tasks

Requested explicitly: wire `HabitsPage.tsx` to the real backend (it still
read `src/data/habits.json` after the admin catalog work above), and let
parents create their own habits, capped at 5 per family and 10 XP each.

- **Backend** — see "Habits (catalog, family-created tasks, and
  completions)" in `backend/README.md` for the full endpoint list. Short
  version: `HabitTask` gained a nullable `FamilyId` column (migration
  `AddFamilyIdToHabitTask`) — null is the admin catalog, set is a parent's
  own task, enforced at creation time by `FamilyHabitLimits`
  (`MaxTasksPerFamily = 5`, `MaxXpValue = 10`). `HabitCompletion` (existed
  in the schema since the start, unused until now) finally has handlers:
  `CompleteHabitTask`/`UncompleteHabitTask` (both idempotent) and
  `GetHabitCompletions`, all three keyed by `childId` with the
  family-ownership check resolved via the new
  `IFamilyAccountRepository.GetFamilyIdForChildAsync` (not a familyId
  already in the URL, like everywhere else — these routes don't have one).
- **`src/store/useAppStore.ts`**: `ChildProfile` gained `childId` (the
  backend's `Child.Id`) — persist bumped to `version: 6`. Without this,
  nothing on the frontend could address *which* backend child a completion
  belongs to; `AddChildPage.tsx` and `LoginPage.tsx` now both set it from
  their respective backend responses. A child created via the "davam edə
  bilərsən" standalone path still has `childId: null` and stays fully
  local-only, same split as every other backend-wired feature.
- **`src/pages/HabitsPage.tsx`** rewritten around a `useBackend =
  !!(parent?.familyId && child?.childId)` branch: when true, categories and
  today's completions are fetched from the real endpoints
  (`fetchHabitCategories({ familyId, token })` +
  `fetchHabitCompletions(childId, today, token)`) and each row click calls
  `completeHabitTask`/`uncompleteHabitTask` for real, bumping the local `xp`
  counter (`addXp`) on success rather than through the old
  `toggleHabit`/`habitDone` pair, which stays exactly as it was for the
  mock/local-only path. The AI-camera card (a fake progress-timer demo, not
  real computer vision either way) is decoupled from any specific backend
  task in backend mode — it awards XP locally and doesn't persist across a
  reload there, versus the mock path where it happens to double as the
  "Səhər/axşam diş fırçalamaq" row via the shared `habitDone['physical-1']`
  key. `src/lib/dob.ts` gained `todayIso()` (local-timezone 'YYYY-MM-DD',
  deliberately not `toISOString()` — that rolls over a day early/late near
  midnight outside UTC) for the `logDate` every completion call needs.
- **`src/pages/SettingsPage.tsx`** (parent-PIN-gated, `/tənzimləmələr`)
  gained a "Fərdi Vərdişlər" card — the actual "parents can create habits"
  surface: lists the family's existing custom tasks (across whichever
  category each belongs to), a count (`x / 5`), and a form (category select
  + title + note + XP, capped at 10 client-side too, purely so the form can
  disable itself — the backend is still the real enforcement). Deliberately
  *not* on `HabitsPage.tsx` itself, which the child normally uses — keeping
  habit creation behind the parent PIN gate matches how every other
  parent-only control already works in this app.
- Verified end-to-end through the real UI: signed up a test family, created
  a custom task from Settings, confirmed it appeared on the child's
  HabitsPage tagged "Ailənizin fərdi vərdişi" next to the admin catalog's
  task, completed and un-completed both (XP moved correctly each time via
  real network calls, not local-only state), confirmed the admin panel's
  own catalog view never shows a family's custom tasks, and confirmed the
  caps server-side via curl: a 15-XP task → 400, a 6th custom task once 5
  already exist → 409. Test rows deleted from Neon afterward.
- **Zero automated test coverage** on any of this backend work
  (`CreateFamilyHabitTaskCommandHandler`, the three completion handlers,
  `HabitChildOwnership`) — same gap, same reason, as everything else
  flagged this way in `backend/README.md`: verified by hand at explicit
  user direction to deprioritize test-writing for now. Test count is still
  45.

## The admin habit catalog from "TƏTBİQ ÜÇÜN VƏRDİŞLƏR" (2026-12-17)

Requested explicitly: add the habits in the user's document
`TƏTBİQ ÜÇÜN VƏRDİŞLƏR.docx` to the shared admin catalog. It has three
packages and 23 habits. Each habit is a title, a description and a
"Təkrarlanma" line.

**Decided by the user** (the document gives no XP or icons):
- **XP:** 3 for daily or near-daily habits ("hər gün", school days,
  "mütəmadi", the family's own rule) and 5 for habits done a few times a
  week or less.
- **Existing category:** the old `physical` category, "Fiziki Sağlamlıq",
  was renamed to "Sağlam həyat və gigiyena" and reused. Its only task,
  "Su içmək (4/4 stəkan)", was soft-deleted because the package has its own
  "Su içməyi unutmuram". Past completions and XP of the old task were kept.
- **Icons:** `water` (health, unchanged), `books` for the new `learning`
  category "Öyrənmə və müstəqillik", and `palette` for the new `social`
  category "Sosial-emosional inkişaf və yaradıcılıq".
- **Counts:** 8 / 8 / 7 tasks.

**What was written:**
- Titles are exactly as in the document.
- A task's `note` is its description plus its "Təkrarlanma: …" line.
- The packages' own intro paragraphs aren't stored, since categories have no
  description field.

**How:** family migration `0003_habit_catalog.sql`, applied to Neon on
2026-12-17 by a local run.
- It uses fixed ids and is idempotent: a task is skipped if a non-deleted
  admin task with the same title is already in that category.
- It also creates the `physical` category on a fresh database.
- Remove a catalog task with a new migration or by hand, not by editing
  0003.

**Verified** by `simart-test`:
- the API matches the document byte for byte;
- the child's `/vərdişlər` shows all 23 tasks with notes, XP and icons,
  without the old water task and without duplicates;
- completing and uncompleting a task moved XP +5 and back;
- the page fits at 375px;
- `/admin/habits` rendered all three categories (with a fake admin session,
  since there's no admin password here).

The disposable family was deleted (0 left).

**Not verified:** the real admin login, and a local-only child. A local-only
child still reads `src/data/habits.json`, which wasn't changed.

**Known gaps:**
- Tasks come back in no fixed order: the query has no `ORDER BY`.
- Categories are sorted by title, so the page shows health, then social,
  then learning, not the document's order.
- ~~`/admin/habits` cuts long notes off with "…"~~. Fixed with the habit
  questions below: notes wrap now.

## Habit questions: answer them before the habit ticks (2026-12-17)

User's request: "when Admin creates habits it should be able to add
questions. After answering these questions then this habit should be
checked."

**Decided with the user:**
- **Questions:** multiple choice. The admin writes the options and marks the
  correct one or ones.
- **Catalog habits only:** parents' own habits get no questions.
- **Pass rule:** every question must be exactly right (the picked set equals
  the correct set). Until then the habit isn't completed and no XP is paid.
  The server enforces this.
- **After a wrong try:** the child sees only which questions are wrong, never
  the right answers, and can try again any number of times.
- **Habits without questions** still tick with one tap.
- **Editing:** the admin can change a catalog habit's title, note, XP and
  questions.

**Contract:** in "Habit questions (family)" in `backend/README.md`.

**Backend:**
- **Tables:** migration `family/0004_habit_questions.sql` adds
  `habit_task_questions` and `habit_task_question_options`. Applied to Neon
  on 2026-12-17 by a local run.
- **Reads:** `GET /api/habits/categories` gives each task its `questions`
  without correctness (`multiple` says checkboxes).
- **Admin endpoints:** `GET`/`PUT /api/habits/tasks/{taskId}` (the admin
  shape with `isCorrect`), and catalog task `POST` takes `questions`.
- **Saving** replaces all of a task's questions. Limits: 10 questions, 2–6
  options each, at least one correct option per question.
- **Errors:** validation 400s are in Azerbaijani. The catalog `POST`'s title
  and XP messages switched from English to Azerbaijani too.
- **Completion:** the completion `POST` takes `answers`. It checks them under
  the child's lock. A wrong answer gets 422 with `wrongQuestionIds` and
  writes nothing. Completing again the same day stays idempotent with no
  check.
- **Not stored:** the child's answers.

**Frontend:**
- **Shared code:** `components/habits/HabitQuestionsDialog.tsx` (the child),
  `HabitQuestionsEditor.tsx` and `questionDrafts.ts` (the admin), and
  `lib/habitsService.ts` (`HabitsApiError`, `WrongHabitAnswersError`).
- **`/admin/habits`:**
  - a "Suallar (opsional)" editor in the add-task form;
  - an "N sual" badge on habits that have questions;
  - an edit window behind a pencil button;
  - Azerbaijani messages for 401/403/404.
- **`/vərdişlər`:**
  - an "N sual" chip on habits with questions;
  - tapping an undone one opens the dialog, and "Yoxla" stays off until
    every question has an answer;
  - a wrong try marks the wrong questions and clears only their picks;
  - un-ticking is one tap.
- Only `/vərdişlər` completes habits.

**Verified** by `simart-test`, on its own backend and Vite ports against Neon,
with a throwaway SQL-inserted habit and family, deleted afterwards. The
catalog hash was identical before and after.
- **Backend:** 34 live checks (the categories list never shows
  correctness, the wrong-answer 422s write nothing, 6 parallel right answers
  give one completion, 401/403 on the admin endpoints) and unit tests for the
  pass rule and validation.
- **Child page:**
  - a wrong try, then a right try with ticking, XP and a toast;
  - un-ticking, and ticking again asks the questions again;
  - closing and reopening the dialog;
  - keyboard use, 375px, and the illustrated theme.
- **Admin page:** the editor's limits and layout at 375px, and the Azerbaijani
  401 text. Checked with a fake session, nothing saved.
- **Found and fixed on the way:**
  - the habit got stuck after passing;
  - the editor overflowed at 375px;
  - English error text on the admin page;
  - a stale edit window.

**Not verified:**
- **Admin saves:** creating or editing a habit with questions through
  `/admin/habits`, and the admin endpoints' 200/400/404 live. No admin
  password was available, and no token was minted.
- **Other browsers and devices:** the default child theme, Safari and
  Firefox, and real phones.

**Small leftovers:**
- At 375px the editor's option fields are only about 100px wide.
- A 401 while the edit window loads shows «Tapşırıq yüklənmədi.» rather than
  the session message.

## Habits in parts with animated icons (2026-12-17)

User's request: "in the water droplet icon there are 8 subtasks when one
clicked droplet should add water and at the end of 8 it should be full apply
for others as well".

**Decided with the user:**
- **Which habits have parts:** only the "Sağlam həyat və gigiyena" habits,
  each with its own animated icon. The counts and icons were proposed and
  approved:

  | Habit | Parts | Icon |
  |---|---|---|
  | Su içməyi unutmuram | 8 | `droplet` |
  | Dişlərimi fırçalayıram | 2 | `tooth` |
  | Sağlam qidalanıram | 5 | `apple` |
  | Hərəkətdə oluram | 3 | `run` |
  | Sabaha hazırlaşıram | 3 | `backpack` |
  | Yuxu rejimimə əməl edirəm | 1 | `moon` |
  | Əşyalarımı yerinə qoyuram | 1 | `toybox` |
  | Ekran vaxtıma riayət edirəm | 1 | `screen` |

- **The other 15 habits** tick in one tap, and their category icon (books or
  palette) fills once.
- **Progress** (e.g. 3/8) is saved on the server per child per day, and a new
  day starts at 0.
- **XP** is paid once, when the habit is full.
- **Questions** open at the last part.
- **Tapping a full habit** resets it to 0 and returns the XP. While a habit
  is partial, "−" takes back one part.
- **The admin** can change a habit's count (1–20) and icon.

**Backend:** contract in "Habit parts and animated icons (family)" in
`backend/README.md`.
- **Migration `family/0005_habit_progress.sql`:** adds
  `habit_tasks.target_count` and `anim_icon`, sets the values above, and adds
  a `habit_progress` table. Applied to Neon on 2026-12-17.
- **`POST /api/habits/children/{childId}/progress`** takes `step: 1|-1` and
  `answers`.
  - The last part runs the same answer check and the same completion + XP
    write as the completion endpoint. Both call `completeInTx` in
    `habit_progress.go`.
  - It runs under the child's lock, so parallel taps count correctly.
- **`GET .../progress?date=`** reads the day's progress.
- **The old completion `POST`** returns 409 for a habit with more than one
  part, and uncomplete also resets that day's progress.
- **Watch out:** the admin `PUT` without `targetCount` resets it to 1, so the
  admin UI always sends it.

**Frontend:**
- **`components/habits/HabitProgressIcon.tsx`:** the 8 hand-drawn SVG icons
  with a fill level, made with framer-motion. `HabitFillIcon` fills the
  category icon. Under reduced motion they jump straight to the end.
- **`/vərdişlər`:**
  - an "N/8" chip and the "−" button;
  - the fill moves at once and rolls back on error;
  - only full habits count in "Bugünkü Tərəqqi".
- **`/admin/habits`:** "Hissə sayı" and "Animasiya ikonu" in the add form and
  the edit window, and "×N" on the task rows.
- **Local-only children** have no parts.

**Verified** by `simart-test` with a throwaway family, deleted afterwards. The
catalog hash is the same before and after.
- **Backend:** 46 live checks, including 10 parallel taps giving one
  completion.
- **Child page:**
  - water 1→8, kept across a reload, "−", and resetting a full habit;
  - every icon at partial and at full;
  - the questions on the last part;
  - both themes at 375px and on desktop, and keyboard use.
- **Admin page:** the new fields and the request bodies (with a fake session,
  so saves got a 401).
- **Found and fixed:**
  - the page got wider than a phone while a habit was partial;
  - English validation bubbles;
  - wrong hint copy;
  - the field order at 375px.

**Not verified:**
- a real admin save;
- reduced motion in a browser (checked only by reading the code);
- real phones, Safari and Firefox.

**Leftovers:**
- At 375px a habit's note column is only 78px wide, so long words overflow it.
- The question editor sits below "Əlavə Et" in the add form.

**Follow-ups the same day:**
- **Own icon per habit:** the 15 learning and social habits each got their
  own animated icon (migration `family/0006_habit_more_icons.sql`, applied to
  Neon).

  | Habit | Icon | Habit | Icon |
  |---|---|---|---|
  | Mütaliə vaxtım | `book` | Hisslərimi ifadə edirəm | `heart` |
  | Dərs vaxtımı planlayıram | `clock` | Kömək edirəm | `hands` |
  | Günümü planlaşdırıram | `checklist` | Paylaşmağı öyrənirəm | `gift` |
  | Yeni məlumat kəşf edirəm | `magnifier` | Birlikdə oynayıram | `ball` |
  | Öyrəndiyimi izah edirəm | `speech` | Yaradıram | `palette` |
  | Suallar verirəm | `question` | Təbiəti müşahidə edirəm | `leaf` |
  | Yeni bacarıq məşq edirəm | `puzzle` | Yeni oyun sınayıram | `dice` |
  | Səhvimdən öyrənirəm | `bulb` | | |

  23 keys are allowed now. `HabitFillIcon` is only the fallback for a habit
  with no icon.
- **Hourglass:** while a habit is part-done, its round mark shows a lucide
  `Hourglass` on amber («Davam edir»). It pops only when the habit becomes
  part-done, not on page load.
- **Taps felt slow ("when I click on the habit it responds so late"), and
  taps were lost on a reload ("i clciked apple 3 times and refreshed site it
  only accepted 1").**
  - **Cause:** every SQL statement is about 225 ms from a local backend to
    Neon. A tap ran 8–13 statements, and the page ignored a second tap on a
    row until the first came back.
  - **Backend:** `habit_tx.go` runs each write as one or two pgx batches on
    one connection:
    - the first batch is `begin`, the lock, one state read and the
      questions; the second is the writes and `commit`;
    - the streak is computed from the dates already read;
    - uncomplete is a single CTE;
    - each read now checks ownership in the same query.
  - **Timings:** a tap now takes 1–2 round trips, about 0.5 s locally
    instead of 2–3.5 s; in production about 1 ms per trip.
  - **Disconnects:** writes run on `context.WithoutCancel` with a 10 s
    timeout, so a reload mid-request no longer rolls them back.
  - **Frontend:**
    - Taps show at once and each part step is sent immediately with
      `fetch keepalive`.
    - Completing, un-ticking and the answered last part wait their turn per
      row.
    - Anything waiting is sent on `pagehide`, and a `sessionStorage` note
      (`simart-habit-pending`) makes the next load show the expected count
      while it re-reads at 1, 3 and 6 s.
    - A failure rolls back to the server's state with one toast.
    - Leaving is only blocked while the questions dialog is open.
  - **Verified** by `simart-test`:
    - 3 apple taps then an immediate reload gave 3/5, three times out of
      three, plus once with navigation;
    - 8 water taps lost nothing and paid XP once;
    - mixed +/− taps, rollback when offline, the last-part questions and XP
      matching the server.
  - **Not verified:** closing a real iOS Safari tab, and a real Wi-Fi drop.
  - **Still open:** the gateway's reverse proxy cancels the upstream request
    when the client disconnects. Habit writes are protected, but other
    writes (game plays, for example) can still be lost on a reload. That's a
    job for `simart-gateway`.

**Production:**
- The database already has migrations 0003–0006.
- Deployed with everything up to commit `e9afa11` on 2026-12-21 (see
  "Deployed 2026-12-21" below).

## Dynamic XP on habit completion — streak bonus, real ledger, live feedback

Requested explicitly, with scope narrowed by two follow-up questions: the
XP a child earns for completing a habit task is no longer a flat, static
number — it now includes a **consecutive-day streak bonus**, is **actually
persisted** to the (previously schema-only, handler-less) `XpTransaction`
ledger instead of living only in local Zustand state, and completing a
task now shows **live animated feedback** (a floating "+N XP" badge, on
top of the XP bar's own already-existing spring animation). Deliberately
**not** built: any way for a parent, admin, or the child themselves to
override the awarded amount at completion time — the user chose "fully
automatic" explicitly when asked, to keep the reward economy consistent
across children rather than letting whoever clicks "complete" set their
own number.

- **`HabitXpAward`** (`Application/Habits/HabitXpAward.cs`) is the one
  place the formula lives: `CalculateStreakBonus(streakDays) =>
  Math.Clamp(streakDays - 1, 0, MaxStreakBonus)` — a fresh, non-consecutive
  completion (`streakDays == 1`) earns no bonus; +1 XP per additional
  consecutive day, capped at `MaxStreakBonus = 5`. Also defines
  `SourceType = "habit_completion"`, the tag every habit-sourced
  `XpTransaction` carries so it can be found again later.
- **`CompleteHabitTaskCommandHandler`** now, after writing the
  `HabitCompletion` row: calls the new
  `IHabitCatalogRepository.GetConsecutiveStreakDaysAsync(childId, taskId,
  logDate)` (walks backward day-by-day from `logDate`, since the day's own
  completion was just written this counts it as day 1, not day 0),
  computes the bonus, and writes an `XpTransaction` row
  (`Amount = task.XpValue + bonus`, `SourceId` = the new completion's own
  `Id`) — the first thing to ever write to that table. Returns a richer
  `HabitCompletionResultDto` (`XpAwarded`, `BaseXp`, `BonusXp`,
  `StreakDays`), not just the plain completion. The idempotent
  already-completed path reports back the *already-granted* amount (looked
  up from the existing `XpTransaction`) rather than recomputing — a
  re-complete can't accidentally change what was already paid out.
- **`UncompleteHabitTaskCommandHandler`** now also finds and removes the
  matching `XpTransaction` (by `SourceType` + `SourceId`) before removing
  the `HabitCompletion` — un-completing properly reverses the ledger, not
  just the completion flag.
- **`GetHabitCompletionsQueryHandler`** now batch-attaches each
  completion's `XpAwarded` (a single `GetXpAmountsForSourceIdsAsync` call,
  not an N+1) — needed so the frontend knows the *real* amount to subtract
  if the user un-completes a task that was already done before the page
  loaded (which can differ from the task's current static `xpValue` once a
  streak bonus applied).
- **Frontend (`HabitsPage.tsx`)**: tracks `completedXp` (`taskId ->
  xpAwarded`) locally so un-completing always subtracts the real granted
  amount, not `row.xpValue`. On completion, the toast names the streak
  explicitly when there's a bonus ("... (`N` günlük seriya bonusu!)"), and
  a new **`src/components/ui/XpBurst.tsx`** component renders a floating
  "+N XP" badge (framer-motion, rises and fades over ~1s) anchored inside
  the XP summary card — which already had `ProgressBar`'s own spring
  animation on its fill, so no changes were needed there, just feeding it
  the updated `xp` value. The AI-camera demo and the mock/local-only path
  (no backend account) both get the same floating-badge treatment too, for
  visual consistency, even though neither one computes a real streak bonus
  (the camera demo isn't tied to a real backend task; the mock path has no
  backend to persist to) — purely presentational, no XP-amount logic
  changed in either.
- Verified end-to-end: curl first — completed the same real catalog task
  (base 3 XP) across 7 simulated consecutive days (by passing explicit
  `logDate` values a real UI never would, bypassing the frontend's
  "today only" restriction, purely to exercise the streak math) and
  confirmed the exact progression 3,4,5,6,7,8,8 (bonus 0,1,2,3,4,5,5 —
  capped from day 6 on); confirmed idempotent re-complete on the same day
  returns the same 8, not a recompute; confirmed un-complete removes both
  the `HabitCompletion` and its `XpTransaction` (checked directly in
  Postgres — exactly 7 ledger rows and 7 completion rows existed, 1:1,
  before cleanup); confirmed re-completing after an uncomplete recomputes
  fresh and still lands on the same capped amount, since the rest of the
  streak was untouched. Then through the real UI: signed up a fresh test
  family, completed a real task, watched XP go from 1,250 → 1,253 and the
  "+3 XP" badge appear in the DOM, confirmed the toast text, then
  un-completed it and watched XP return to exactly 1,250. Test family and
  all its rows (`xp_transactions`, `habit_completions`, `children`,
  `parents`, `families`) deleted from Neon afterward.
- **Zero automated test coverage** on any of this
  (`CompleteHabitTaskCommandHandler`'s new streak-bonus logic,
  `UncompleteHabitTaskCommandHandler`'s ledger reversal,
  `GetConsecutiveStreakDaysAsync`, `GetXpAmountsForSourceIdsAsync`) — same
  gap, same reason, as everything else flagged this way in
  `backend/README.md`. Test count is still 44 (the existing Habits tests,
  such as they are, predate this and don't cover XP at all — see "Family
  habits" above, which already flagged zero coverage on the completion
  handlers before this round added more logic to them).

## Forgot password for family accounts — real email via Resend

Requested explicitly. Before this, the project had **no email-sending
capability at all** — no SMTP, no provider SDK, nothing. Asked how the
reset link should actually reach a parent, the user chose real email
delivery (Resend) over the two cheaper alternatives offered (a dev-only
flow that shows the link directly in the UI, or a PIN-based reset with no
email at all) — this is the only option that behaves like a real "forgot
password" flow a user could actually receive.

- **New table, `PasswordResetToken`** (migration `AddPasswordResetToken`)
  — `ParentId`, `TokenHash` (SHA-256 of a 32-byte random value; the raw
  token is never stored, only ever exists in the email and the one reset
  request that redeems it), `ExpiresAt` (1 hour), `UsedAt` (null until
  consumed). Not soft-deletable — a disposable row, not something to
  "undelete." `Application/Identity/PasswordResetTokens.cs` is the one
  place the token's shape (generate + hash) lives, shared by both new
  command handlers so they can't drift.
- **`POST /api/identity/forgot-password`** always returns 204, whether or
  not the email matches a real account — the handler silently no-ops for
  an email with no account, same anti-enumeration shape
  `InvalidCredentialsException`'s shared message already uses for login,
  just applied to a different endpoint. **`POST
  /api/identity/reset-password`** takes the raw token + new password;
  updates `PasswordHash` and marks the token used in one atomic save. See
  "Forgot password (family accounts)" in `backend/README.md` for the full
  endpoint contracts and the `IPasswordResetEmailSender`/
  `ResendPasswordResetEmailSender` design (Application defines the "send
  this person an email" interface, Infrastructure owns the real link
  (reads `Frontend:BaseUrl`) and the actual Resend HTTP call — same
  layering discipline as `IContentCatalogRepository`/`IPlaylistCatalog`).
- **`src/pages/ForgotPasswordPage.tsx`** (new, `/sifre-unutdum`) — an
  email-only form mirroring `LoginPage.tsx`'s two-panel visual style;
  submitting always shows the same generic "check your email" success
  state, matching the backend's own silence about whether the account
  exists. **`src/pages/ResetPasswordPage.tsx`** (new, `/sifre-sifirla`) —
  reads `?token=` via `useSearchParams`, shows a
  clear "link is invalid" state up front if there's no token at all, and a
  new-password + confirm form otherwise; a 400 from the backend (expired/
  used/bogus token) maps to the same Azerbaijani message either way, same
  pattern `LoginPage`/`SignupPage` already use for leaking backend English
  text. `LoginPage.tsx` gained a "Şifrəni unutmusunuz?" link under the
  password field.
- **`Resend:ApiKey`/`Resend:FromAddress` aren't configured yet** — checked
  lazily inside `ResendPasswordResetEmailSender`, so the app still boots
  fine without them; only an actual forgot-password request for a real
  account hits the missing-config error. Get a free key at resend.com;
  sandbox mode (send from `onboarding@resend.dev` to your own account
  email) needs no domain verification and is enough for local dev.
- Verified end-to-end via curl, all the way up to the Resend call itself:
  a non-existent email 204s with no email attempt; a malformed email, a
  missing reset token, and a too-short new password all 400 correctly; a
  real registered email correctly reaches Resend and fails there with the
  exact "Missing Resend:ApiKey" error (expected without a key — confirms
  the whole path up to that external boundary, same verification shape
  `YouTube:ApiKey`'s absence got in the Content slice). The actual reset
  lifecycle (the part that doesn't depend on Resend) was fully verified
  with a token inserted directly into Postgres with a known raw value: a
  valid token resets the password and a login with the new password then
  works while the old one 401s, reusing the same now-used token 400s, and
  an expired token 400s too. Then through the real UI: submitted
  ForgotPasswordPage for a real account (correctly surfaced the
  "couldn't send, try again" error — expected, no Resend key), submitted
  it again for a non-existent email (correct generic success screen),
  then navigated ResetPasswordPage with a token inserted the same way,
  set a new password, watched the success toast and redirect to `/giris`,
  and confirmed via curl that login with the new password actually works.
  Test families and all their rows deleted from Neon afterward.
- **Not yet verified: actual email delivery** — that needs a real
  `Resend:ApiKey`/`Resend:FromAddress`, neither supplied during this
  build. Everything up to the Resend API call is proven correct; nobody
  has actually received one of these emails yet. Worth a quick real send
  test the next time a Resend key is available.
- **Zero automated test coverage** on any of this
  (`ForgotPasswordCommandHandler`, `ResetPasswordCommandHandler`,
  `ResendPasswordResetEmailSender`) — same gap, same reason, as everything
  else flagged this way in `backend/README.md`. Test count is still 44.

## Weekly streak ("Həftəlik Seriya") now real

Requested explicitly, pointing at a `HabitsPage.tsx` screenshot: "apply all
the backends ... like real xp, weekly strike and so on." XP was already
real by that point (see "Dynamic XP" above) — the "Həftəlik Seriya" widget
was the one remaining piece on that page still entirely static mock data,
even for a family synced to a real backend account.

- **New endpoint, `GET /api/habits/children/{childId}/streak?today={date}`**
  — see "Weekly streak" in `backend/README.md` for the full design:
  `GetHabitStreakQueryHandler` computes a Duolingo-style `consecutiveDays`
  (today counts the moment it has a completion; otherwise the streak is
  still "alive" off yesterday — a missed day breaks it entirely, even with
  earlier history) and a 7-day Monday-Sunday `week`, each day tagged
  `"done"`/`"today"`/`"upcoming"`/`"missed"`. Deliberately a different
  concept from `HabitXpAward`'s per-task streak bonus — this one is "did
  the child do *anything* habit-related that day," not "did they complete
  this specific task again."
- **`src/pages/HabitsPage.tsx`** fetches the streak alongside categories
  and completions on load, and again after every complete/uncomplete
  (`refreshStreak()`), so the badge and day-circles stay live. A new fixed
  `AZ_DAY_LABELS` array (`B.e`/`Ç.a`/`Ç`/`C.a`/`C`/`Ş`/`B`, Monday-first)
  replaces the per-day labels the static mock JSON used to carry.
  `"missed"` renders identically to `"upcoming"` (plain gray, no
  checkmark) — the same visual the mock widget always had; no new UI state
  was asked for.
- Verified end-to-end via curl — zero completions shows `consecutiveDays:
  0` with every day `"upcoming"` except today; completing today flips it
  to 1 while today's own state stays `"today"` (not `"done"`, by design);
  three consecutive days (spanning a week boundary) correctly gave
  `consecutiveDays: 3`; and completing Monday+Tuesday while deliberately
  skipping Wednesday (with "today" set to Thursday) correctly showed
  Mon/Tue `"done"`, Wed `"missed"`, and `consecutiveDays: 1` — Wednesday's
  gap broke the chain even though Monday/Tuesday had history. Also: no
  token → 401, a different family's token → 403. Then through the real
  UI: the badge read the real `"0 GÜN"` on load (not the old static
  `"7 GÜN"`), flipped to `"1 GÜN"` immediately after completing a task,
  and the day-circles' styling was confirmed correct via direct DOM
  inspection. Test families deleted from Neon afterward.
- **Still mock on this page**: "Bugünkü ekran vaxtı" (today's screen time)
  — real tracking needs the entire Focus Mode backend slice (sessions,
  timers), which doesn't exist at all yet. Flagged, not attempted, as out
  of scope for this round — see "Open items" below if this is wanted next.
- **Zero automated test coverage** on `GetHabitStreakQueryHandler`/
  `GetCompletionDatesAsync` — same gap, same reason, as everything else
  flagged this way. Test count is still 44.

## Real YouTube playback progress tracking (replaces the "Tamamladım" button)

Requested explicitly, picking up item 8 from "Open items" below: track a
child's actual YouTube watch progress via the IFrame Player API's
`onStateChange`/polling, instead of a single manual "I watched it" click.
This was frontend-only — no backend changes, since video-watch XP was
always local-only Zustand state (`watchedPct`/`addXp`), not a backend
ledger like habit XP.

- **`src/components/YoutubePlayer.tsx`** already polled the real IFrame API
  (`getCurrentTime()`/`getDuration()`) every 250ms for its own seek bar and
  time display — that real position just wasn't surfaced to the page that
  owns `watchedPct`. It now takes two optional props: `onProgress(pct)`,
  fired at most once per whole-percent change (not every 250ms tick — that
  would re-render the whole page, including the playlist sidebar's
  watched-count badges, far more than needed), and `onCompleted()`, fired
  exactly once per video load. `onCompleted` reuses the player's existing
  near-the-end detection (`END_SCREEN_BUFFER_SECONDS`, see the comment
  above it) rather than waiting for YouTube's real `ENDED` state — that
  state never fires here, since the player deliberately pauses a few
  seconds early to cover YouTube's own branded end screen (see "Content
  system" above). A `completedFiredRef` guards against firing twice (the
  poll's early-stop and a genuine `ENDED` both funnel into the same check).
  Both callbacks are read through latest-value refs (synced via a
  `useEffect`, not mutated mid-render — the latter trips oxlint's
  `react(refs)` rule) so the poll interval, set up once per video, always
  calls whatever the parent's current prop is without needing it in that
  effect's dependency array.
- **`src/pages/AnimationsPage.tsx`**: `markWatched()` (the old button
  handler) is gone, replaced by `handleProgress(pct)` and
  `handleCompleted()`, wired as `YoutubePlayer`'s new props.
  `handleProgress` is monotonic — `setWatchedPct` only fires when the new
  percentage is actually higher than what's already stored, so scrubbing
  backward (or replaying an already-completed video from 0) never erases
  recorded progress. `handleCompleted` checks the *current* `watchedPct`
  (not a ref) before awarding XP, so replaying a video that's already at
  100% shows the completed state again but doesn't re-award the +3 XP —
  this matters because `completedFiredRef` only resets per video *load*
  (a fresh mount via the `key={activeVideo.youtubeId}` on `YoutubePlayer`,
  not per replay), so `onCompleted` *will* fire again on an in-place
  replay; the idempotency guard has to live on the `AnimationsPage` side,
  not just the player side.
- **UI**: the green "Tamamladım" button (click to mark watched) is now a
  plain, non-interactive status readout in the same spot — "✓ Tamamlandı"
  once `watchedPct` hits 100, or "İzlənilib: NN%" while partway through
  (nothing shown before a video's first play). There's no action left to
  take here on purpose; progress drives itself now.
- Verified live, not just by reading the code: played a real "Tədbirlər"
  video through a disposable test family's session, confirmed
  `watchedPct` climbed in real time off the actual IFrame position (39% at
  a real 31s mark of a ~58s video, tracked via direct `localStorage`
  inspection, not just the DOM), then scrubbed the seek bar
  to 53s (inside the 6s end buffer) and confirmed completion fired
  automatically — `watchedPct` jumped to 100, XP went from 1,250 → 1,253,
  and the badge switched to "Tamamlandı" — with zero manual click anywhere
  in the flow. Then confirmed both guards: scrubbing back to 10s while
  paused left `watchedPct` at 100 (no regression), and replaying the same
  video from 0 through to completion again left XP at 1,253, not 1,256 (no
  double-award). Test family deleted from Neon afterward.
- **Still not built, and not part of this round's ask**: this is watch
  *position* tracking, not watch *time* — scrubbing straight to the end
  without watching any of it still completes the video, same limitation
  every simple "resume where you left off" tracker has. Flagging this isn't
  new scope creep to fix, just a known edge the simple position-based
  approach doesn't close.

## Minute-based video notes ("add adding notes as Udemy based on minute")

Requested explicitly, naming Udemy's lecture-notes UX as the reference: a
note taken while watching a video should anchor to the real minute it was
taken at, be listed by video position rather than add order, and clicking
a note should jump playback straight back to it. Before this, the "Mənim
Dəqiqə Qeydlərim" card on `AnimationsPage.tsx` was pure decoration — a
single hardcoded `timestamp: '01:02'` from `src/data/animations.json`,
shared across every video, that a new note was just prepended to with a
fake `'indi'` ("now") timestamp. Frontend-only, like the progress-tracking
work right above it — notes were never backed by anything server-side to
begin with.

- **`src/components/YoutubePlayer.tsx`** gained an imperative handle
  (`forwardRef`/`useImperativeHandle`, exported as `YoutubePlayerHandle`):
  `getCurrentTime()` reads the real IFrame position on demand (not a
  continuous callback — notes only need the position at the moment "save"
  is clicked), and `seekTo(seconds)` commands a real seek + resume (also
  clearing `hasEnded`, so jumping back into an already-finished video
  un-covers the end-screen cover and actually plays). A new optional
  `startAtSeconds` prop feeds YouTube's own `start` embed param, used only
  at construction time for a given `youtubeId` — see below for why a second,
  imperative path (`seekTo`) was still needed alongside it.
- **`src/lib/formatTime.ts`** (new) — the `M:SS`/`H:MM:SS` formatter that
  used to live as a private function inside `YoutubePlayer.tsx` is now
  shared, since both the player's own time display and a note's
  `timestampLabel` need to agree on the same format.
- **`src/store/useAppStore.ts`** gained `videoNotes: Record<string,
  VideoNote[]>` (keyed by `youtubeId`, same convention as `watchedPct`) and
  `addVideoNote(videoId, timestampSeconds, text)`, which formats the label
  via `formatTime` and re-sorts that video's list by `timestampSeconds` —
  Udemy shows notes in video order, not the order they were typed, so a
  note added late about an earlier moment still lands above one added
  first about a later moment. Persisted via the existing Zustand
  `persist` — no version bump, since this only adds a new top-level key
  rather than changing the shape of anything already stored (per this
  file's own "bump only on shape changes" rule above). The old single mock
  note is now seeded onto the one video `seedWatchedPct` already seeds
  progress for, so a fresh profile isn't staring at a totally empty list.
- **`src/pages/AnimationsPage.tsx`**: `saveNote()` now reads
  `playerRef.current?.getCurrentTime()` and calls `addVideoNote` — real
  position, not a guess — and is disabled (input + button, with the
  placeholder itself explaining why) until the player has actually been
  started at least once, since there's no meaningful "minute" before that.
  The notes list is now scoped to `activeVideo.youtubeId` (switching videos
  shows that video's own notes, not a shared global list) and each row is
  a clickable button, not static markup — `jumpToNote(seconds)` either
  calls the mounted player's `seekTo` directly, or, if the child clicks a
  note before ever pressing play, sets `pendingSeekSeconds` and flips
  `isPlaying` so `YoutubePlayer` mounts fresh with `startAtSeconds` already
  set (this is why `seekTo` and `startAtSeconds` both exist — one handles
  "already playing," the other "cold start straight into a note").
  `pendingSeekSeconds` is cleared alongside `isPlaying` whenever `activeId`
  changes, so switching videos can never carry a stale jump target into an
  unrelated one.
- Verified live, not just by reading the code, with a disposable test
  family: played a real "Tədbirlər" video to ~15s in, typed a note, saved
  it, and confirmed via direct `localStorage` inspection that it landed
  with `timestampSeconds: 31` / `timestampLabel: "0:31"` — the real
  position at save time, not a placeholder — keyed correctly under that
  video's own `youtubeId` alongside the unrelated seeded note on a
  different video. Clicking the note while the player was already at 0:39
  seeked it back to ~0:31. Then, to specifically exercise the cold-start
  path, hard-reloaded the page (back to the poster screen, player
  unmounted) and clicked the same note directly — confirmed the player
  mounted and began playback already at 31s (not 0), via the embed's own
  `start` param. Test family deleted from Neon afterward.
- **Zero automated test coverage** — same as every other frontend-only
  piece flagged this way in this file; no test runner exists for the
  frontend at all yet (see "Open items" #9 below).

## Focus Mode — the video-limit lock is now real

Requested explicitly ("let's do focus mode"), picking up item 11 from "Open
items" below. `FocusSession` existed in the schema from the very start
(`Id`, `ChildId`, `StartedAt`, `LockedUntil`, `Minutes`, `TriggerReason`)
with zero handlers ever touching it — `FocusModePage.tsx`'s "2 Video
Limitinə Çatdı" cooldown screen ran entirely on local Zustand state
(`focusLockUntil`), and — a real, separate gap found while scoping this —
nothing on the frontend ever actually *triggered* it either; the mock page
just auto-started a demo lock on its own the moment it was visited with
nothing active, and nothing stopped a child from navigating straight back
to `/animasiya` mid-lock regardless. This round made the lock itself real
and wired up both ends: a genuine trigger, and genuine enforcement.

- **Backend**: `POST /api/focus/children/{childId}/lock` (idempotent — an
  already-active lock is returned as-is, never stacked) and
  `GET /api/focus/children/{childId}/lock/active` (204, not 404, when
  there's no active lock — a routine, expected result). Same ownership
  shape as the Habits completion endpoints (keyed by `childId`, resolved
  via `IFamilyAccountRepository.GetFamilyIdForChildAsync`). Full contract
  and design in "Focus Mode (video-limit lock)" in `backend/README.md`.
- **The real trigger**: `AnimationsPage.tsx` now tracks which videos
  completed on which day (`useAppStore.videoCompletionDates`) and starts a
  real 15-minute lock (reason `"video_limit"`) every 2nd completion in a
  day — repeating, not a one-time daily cap, matching what the original
  mock copy always implied. A child with no backend account gets the same
  trigger purely locally.
- **The real enforcement gap, closed**: `src/routes/Guards.tsx` gained
  `RequireNotFocusLocked`, now wrapping `/animasiya` — it checks the real
  active lock (backend-synced child) or the local one (local-only child)
  and redirects to `/focus-mode` if one's active, so the lock can no longer
  be bypassed by just navigating straight back. `FocusModePage.tsx` no
  longer invents a demo lock for a backend-synced child with nothing
  active — it reads the real one back and bounces to `/animasiya` if
  there isn't one; the original auto-start-a-demo-lock behavior is kept,
  unchanged, for a local-only child so the page stays explorable without a
  backend account.
- Verified end-to-end via curl (no lock → 204, start → 200, re-start while
  active → same `id` back not a new row, `minutes: 500` → 400, bogus
  `childId` → 404, another family's token → 403), then through the real
  UI: completed two real videos back to back, watched the app navigate to
  `/focus-mode` on its own with a live countdown fed by a real `FocusSession`
  row in Postgres, confirmed navigating straight back to `/animasiya` mid-lock
  correctly bounced back (the enforcement fix, actually proven, not just
  coded), and confirmed visiting `/focus-mode` directly with no active lock
  bounced to `/animasiya` instead of faking one. Test families deleted from
  Neon afterward.
- **Deliberately not built this round**: real "today's screen time"
  tracking for `HabitsPage.tsx`'s "Bugünkü ekran vaxtı" stat — this is a
  *different* concept from the lock (`FocusSession` only ever recorded
  lock events, never cumulative watch-time), and the schema has nothing
  else designed for it either. That stat is still a static string; giving
  it a real value means designing a new tracking mechanism from scratch,
  not something this round's scope — "Focus Mode" named the lock, and the
  lock is what got built real.
- **Zero automated test coverage** on any of this
  (`StartFocusLockCommandHandler`, `GetActiveFocusLockQueryHandler`,
  `EfFocusRepository`) — same gap, same reason, as everything else flagged
  this way. Test count is still 44.

## Leagues — the reward store and parent approval are now real

Requested explicitly ("let's do leagues part"). `Reward`/`RewardRedemption`
existed in the schema from the start with zero handlers — `LeaguesPage.tsx`'s
"🎁 Mükafat Mağazası" redeem flow was entirely local Zustand state
(`redeemedRewards`), an instant, unapproved "spend" that ignored the reward
store's own on-page disclaimer about a parent having to approve each one
first. League *tiers* (Bürünc/Gümüş/Qızıl/Almaz) needed no backend work —
they're a pure function of `xp`, already real since the earlier Dynamic XP
round — so this round was specifically about the reward store and the
approval flow its own copy always implied but never had behind it.

- **Backend**: `GET /api/leagues/children/{childId}/rewards`,
  `POST .../rewards/{rewardId}/redeem`,
  `GET /api/leagues/pending-redemptions?familyId=`,
  `POST /api/leagues/redemptions/{id}/approve`, `.../reject`. Redeeming
  debits the child's real XP immediately (reserving it, not paying on
  approval) and creates a "pending" row; approving leaves XP alone,
  rejecting refunds it. A "rejected" redemption doesn't permanently block
  that reward — the child can try again. Full contract and design in
  "Leagues" in `backend/README.md`.
- **The XP ledger's real, authoritative balance** (`XpTransaction`, first
  written by the Habits slice) got its first actual *consumer*:
  `GetTotalXpAsync(childId)` is what `RedeemRewardCommand` checks
  server-side — the frontend's own `xp` display (used everywhere else in
  the app, including this page's own "can I afford it" button styling)
  stays exactly the local, never-reconciled-with-the-backend counter it
  already was before this round; only the actual spend is now really
  enforced.
- **The reward catalog has no admin management UI** — the four rewards
  (the same ones that used to be `src/data/leagues.json`'s static list)
  are seeded idempotently at backend startup instead, same shape as the
  seeded admin account.
- **`src/pages/LeaguesPage.tsx`**: for a backend-synced child, the reward
  grid now reads real catalog + redemption status (locked/"Təsdiq
  Gözlənilir"/"Dəyişdirildi"/affordable) instead of the mock JSON, and the
  "🔥 N GÜNLÜK SERİYA" badge now shows the real streak
  (`fetchHabitStreak`, already built for `HabitsPage.tsx`'s widget) instead
  of a static "7 GÜNLÜK SERİYA · 2× XP AKTİVDİR" — the "2×" bonus was
  never a real mechanic anywhere in the app, so that half of the copy was
  dropped rather than carried forward as a claim nothing backs up. The
  local-only (no backend account) path is untouched, same mock behavior as
  before.
- **`src/pages/SettingsPage.tsx`** gained a "Mükafat Təsdiqləri" card —
  the actual parent-approval surface, same `CustomHabitsCard` pattern as
  the existing "Fərdi Vərdişlər" card: lists every pending redemption
  across the family's child(ren) with one-click approve/reject, and hides
  itself entirely once there's nothing pending rather than sitting there
  empty.
- **A real bug caught during this round's own live-UI verification**: to
  specifically exercise server-side enforcement, the frontend's local `xp`
  display was deliberately desynced from the real backend balance (set
  far higher than the real ledger) and a redeem attempted — the backend
  correctly rejected it with 400, proving the spend is really enforced
  server-side and not just gated by the optimistic local counter, but the
  raw English `InsufficientXpException` text leaked straight into this
  Azerbaijani UI's toast. Fixed in `LeaguesPage.tsx` (and the equivalent
  resolved-redemption case in `SettingsPage.tsx`'s approval card) the same
  way `LoginPage.tsx`/`SignupPage.tsx` already handle their own
  backend-error leaks — known substrings mapped to a proper Azerbaijani
  message, same pattern, not a new one.
- **A real, separate bug caught along the way, unrelated to the feature
  logic itself**: the first version of the reward-catalog seed wrote
  visibly mangled Azerbaijani text into Postgres — not the already-known
  "never use inline `curl -d` with diacritics" issue, since nothing here
  went through curl at all; this was a stale incremental-build artifact.
  A full clean rebuild fixed it. See "Leagues" in `backend/README.md` for
  the diagnosis, worth remembering if a future hardcoded-diacritic seed
  ever looks wrong on first boot.
- Verified end-to-end via curl — accumulated real XP through 65 backdated
  habit completions on a disposable test child (same technique "Dynamic
  XP" above used), then insufficient-XP (400), successful redeem (XP
  debited exactly, status "pending"), double-redeem-while-pending (409),
  the full pending-list → approve (XP unchanged) → already-resolved (409)
  path, and a separate redeem → reject (XP refunded to the exact
  pre-redeem amount) → successful retry path, plus 401/403/404 across
  every endpoint. Then through the real UI: the catalog rendered with
  correct Azerbaijani diacritics and real per-reward status badges,
  approving a real pending redemption from Settings removed it from the
  list with a success toast, and the error-leak bug above was caught and
  fixed live. All test families and rows deleted from Neon afterward; the
  real four-row reward catalog was only ever read from, confirmed
  numerically unchanged at the end.
- **Zero automated test coverage** on any of this
  (`RedeemRewardCommandHandler`, `Approve`/`RejectRewardRedemptionCommandHandler`,
  `GetRewardsQueryHandler`, `GetPendingRedemptionsQueryHandler`,
  `EfRewardRepository`, `GetTotalXpAsync`) — same gap, same reason, as
  everything else flagged this way. Test count is still 44.

## Social — the feed, likes, comments, and leaderboard are now real

Requested explicitly ("let's do social"). `SocialPost`/`PostLike`/
`SocialComment`/`CommentLike` existed in the schema from the start with
zero handlers — `SocialPage.tsx`'s feed, like counts, comment counts, and
leaderboard were all static mock JSON, with no way to actually post, like,
or comment on anything. **Deliberately cross-family, unlike every other
real slice so far**: the feed and leaderboard span every family in the
app, same as the original mock data always implied — a parent's own
family isn't a privacy boundary here the way it is for Habits/Focus/
Leagues, only *who's allowed to act as which child* still is.

- **Backend**: `GET /api/social/posts`,
  `POST /api/social/children/{childId}/posts`,
  `POST`/`DELETE .../posts/{postId}/like`,
  `GET /api/social/posts/{postId}/comments`,
  `POST .../posts/{postId}/comments`, `GET /api/social/leaderboard`. Full
  contract and design in "Social" in `backend/README.md`.
- **The anonymized identity problem, solved without a schema change**: the
  mock's handles (`"@UlduzKəşfiyyatçı_44"`) implied a stable-feeling
  per-child identity, but nothing in the schema persists one — `Handle`
  lives on `SocialPost`, per-post, not on `Child`. `SocialHandle.Generate
  (childId)` is a small, deterministic function (reads the child's own Guid
  bytes directly, picks from a fixed list of pre-built compound words) that
  produces the *same* handle every time for the same child, with zero new
  columns — a post freezes its own handle at creation (so old posts never
  silently change byline), the leaderboard and comment list both compute it
  fresh at read time. Verified live: the same test child's post, comment,
  and leaderboard row all showed the identical handle, computed three
  separate times.
- **The XP ledger's third real consumer**: the leaderboard ranks by actual
  total XP (`IHabitCatalogRepository.GetTopXpChildrenAsync`, same ledger
  Habits first wrote and Leagues first *spent* from) — no mock numbers.
  While verifying this live, it correctly surfaced a real, pre-existing
  account's real XP on the leaderboard (not a test row) — left it exactly
  as found, same "don't touch real data" discipline as every other round.
- **The "AI Filter" badges are still purely decorative** — shown on every
  post unconditionally, exactly as the original mock did. No moderation
  service of any kind exists anywhere in this slice, only a plain
  280-character cap. Worth being upfront about, since this is a
  kids'-safety-themed feature and the badge's own copy claims more than
  what's actually running underneath it.
- **Deliberately not built this round**: liking a *comment* (`CommentLike`,
  the fourth table in this domain, still has no handlers — only a post
  itself can be liked), and nested reply display — a reply can be created
  with a real `parentCommentId` (verified via curl) and the backend returns
  it correctly, but `SocialPage.tsx`'s own comment UI only ever posts
  top-level comments this round, not reply-to-a-specific-comment.
- **A real UX gap caught and fixed during this round's own live-UI
  verification**: posting a second comment on an already-expanded post
  correctly saved it, but the collapsed header's own "N Şərh" count only
  updated on the next full page reload, not immediately — `PostCard`
  needed an `onCommentAdded` callback (bumping the parent's local
  `commentCount`) to match the optimistic-update shape `onToggleLike`
  already had for likes.
- **A real gotcha hit while verifying via curl, not a product bug**: a
  child's `AvatarEmoji` (a 4-byte UTF-8 emoji) came back as `"??"` from
  every curl response for a child created with an inline `-d` body — the
  same already-known Windows Git Bash diacritic-corruption bug flagged
  elsewhere in this file, just triggered by an emoji for the first time
  instead of an Azerbaijani letter. Confirmed live through the real UI
  that the actually-stored avatar was always correct — purely an artifact
  of this one curl session's own setup.
- Verified end-to-end via curl with two disposable test families
  specifically to exercise the cross-family behavior a single family
  couldn't: Family B could see, like, and comment on Family A's post, with
  `likedByMe` correctly differing per viewer of the exact same post;
  idempotent like/unlike; a reply with a real `parentCommentId` vs. one
  pointing at an unrelated comment (400); the leaderboard correctly
  excluding zero-XP children until a real habit completion gave one XP;
  401/403/404 across every endpoint. Then through the real UI: composed a
  real post with a media-emoji picker, liked/unliked it against the real
  backend, expanded and posted two real comments (catching the count-gap
  bug above). All test families and their posts/comments/likes deleted
  from Neon afterward — confirmed `social_posts` back to zero rows (every
  single one was test data), the one real pre-existing account's data
  left untouched throughout.
- **Zero automated test coverage** on any of this
  (`CreatePostCommandHandler`, `Like`/`UnlikePostCommandHandler`,
  `CreateCommentCommandHandler`, `GetPostsQueryHandler`,
  `GetCommentsQueryHandler`, `GetLeaderboardQueryHandler`,
  `EfSocialRepository`, `GetTopXpChildrenAsync`,
  `GetChildrenByIdsAsync`) — same gap, same reason, as everything else
  flagged this way. Test count is still 44.

## Admin accounts: deactivate, reactivate, edit

Requested explicitly, picking the "Admin Accounts: add deactivate/edit"
gap out of a short list of flagged-but-not-acted-on items. `AdminAccountsPage.tsx`
was a pure listing before this — `GET /api/admin/families` only, with an
inline note saying deactivate/edit needed new endpoints. This round built
those endpoints and the UI for them.

- **Backend**: `GET /api/admin/families/deactivated`,
  `POST /api/admin/families/{id}/deactivate`/`.../reactivate`,
  `PATCH /api/admin/parents/{id}` (`fullName` only),
  `PATCH /api/admin/children/{id}` (`name`/`city` only — never
  `avatarEmoji`/`gender`/`dateOfBirth`, and never a parent's email/password,
  all deliberately out of scope). Full contract and design in "Admin
  account directory" in `backend/README.md`.
- **Deactivating needed no new "is this account active" flag anywhere** —
  `Family`/`Parent`/`Child` were all already `ISoftDeletable`; cascading the
  soft-delete onto all three (same shape the Content slice's
  cascade-delete-a-playlist's-videos already established) means
  `LoginFamilyCommandHandler` and `AddChildCommandHandler`'s existing
  lookups simply stop finding the deactivated rows on their own — a
  deactivated parent gets the same "incorrect email or password" 401 a
  wrong password would (doesn't leak that the account was deactivated), and
  adding a child to a deactivated family 404s. No code changed in Identity,
  Habits, Focus, Leagues, or Social to make this true — the existing global
  query filters, applied consistently, already enforced it.
- **`src/pages/AdminAccountsPage.tsx`** rewritten around an "Aktiv" /
  "Deaktiv edilmiş" tab switch (same lazy-load-on-first-visit pattern
  `AdminDashboardPage.tsx`'s "Silinmiş" tab already used). Deactivating
  goes through a real confirm `Modal` (destructive, needs a second click);
  reactivating fires immediately on click, same "undo isn't itself
  destructive" reasoning the Content slice's restore buttons already
  established. A parent's full name and a child's name/city are editable
  inline (hover-to-reveal pencil icon, per row, independent save/cancel) —
  not a page-level edit mode, since the real backend write is per-parent/
  per-child anyway.
- Verified end-to-end via curl with a disposable test family: deactivated
  it, confirmed it vanished from the active list and appeared in the
  deactivated one with its child still attached; confirmed the real
  teeth — the deactivated parent's login now 401s, adding a second child
  404s; a repeat deactivate → 404; reactivated → 204, back in the active
  list, login works again; edited the parent's name and the child's name/
  city (Azerbaijani diacritics confirmed intact) → 204 each; blank name →
  400; bogus id → 404; a family parent's own token attempting an edit →
  403. Test family and all its rows deleted from Neon afterward.
- **Not verified live through the actual UI this round** — an unrelated
  environment issue blocked it: the installed `rolldown` (`vite@8.x`'s
  bundler) requires Node ^20.19/>=22.12, the machine this was built on had
  Node 18.20.8 active with no admin access that day to switch it via `nvm`.
  Confirmed there's no smaller fix — every published `rolldown` version
  has the same Node floor, so pinning an older patch wouldn't have helped;
  the only alternative would've been downgrading `vite` off the
  rolldown-based 8.x line entirely, a bigger, riskier change than this
  round's actual scope, so it was explicitly not attempted. `tsc -b` and
  `oxlint` are clean on the changed frontend files
  (`AdminAccountsPage.tsx`, `adminService.ts`); every endpoint was verified
  via curl instead. Worth an actual click-through once the frontend can
  run again, to confirm the tab switch, the confirm-before-deactivate
  modal, and the inline edit rows all behave as designed.
- **Zero automated test coverage** on any of this
  (`DeactivateFamilyCommandHandler`, `ReactivateFamilyCommandHandler`,
  `UpdateParentCommandHandler`, `UpdateChildCommandHandler`,
  `GetDeactivatedFamiliesQueryHandler`) — same gap, same reason, as
  everything else flagged this way. Test count is still 44.

## Screen time tracking and real watch-progress sync

Requested explicitly: "let's continue with Real 'today's screen time'
tracking (needs a new, undesigned mechanism). and watch_progress sync —
watchedPct is still local-only." Both were backend-complete tables with
zero handlers, flagged in this file's own "Focus Mode" and "Real YouTube
playback progress tracking" sections above as the two remaining pieces of
state that lived only in local Zustand, never reaching the backend even
for a backend-synced child.

- **Backend**: two genuinely separate new slices — see "Watch progress
  sync" and "Screen time tracking" in `backend/README.md` for the full
  endpoint contracts and design. Short version: `WatchProgress` (per-video
  percentage, Content domain, server-side `Math.Max` merge — the first
  family-facing endpoints in that domain, everything else there being
  admin-only) and `ScreenTimeEntry` (new table + entity, per-day cumulative
  seconds, Focus domain, additive) — deliberately not conflated with each
  other or with `FocusSession` (which only ever recorded lock events, never
  time), matching the distinction this file's own "Focus Mode" section
  already drew.
- **`src/lib/contentService.ts`** gained `fetchWatchProgress`/
  `upsertWatchProgress`; **`src/lib/focusService.ts`** gained
  `addScreenTime`/`fetchScreenTime`.
- **`src/components/YoutubePlayer.tsx`** gained a third callback,
  `onElapsedSeconds(deltaSeconds)`, fired every ~250ms poll tick while
  actually playing with the real wall-clock time since the previous tick —
  not an assumed "1x speed, never paused" guess. Reported the same
  latest-value-ref way `onProgress`/`onCompleted` already were.
- **`src/pages/AnimationsPage.tsx`**: a new `persistProgress` helper wraps
  the existing monotonic `setWatchedPct` call and, for a backend-synced
  child, also calls `upsertWatchProgress` — `handleProgress`/
  `handleCompleted` both now go through it instead of calling
  `setWatchedPct` directly. A new effect fetches real watch progress on
  load for a backend-synced child and merges it into the local store
  (monotonically — never regresses a value already recorded locally).
  Separately, `onElapsedSeconds` feeds a `screenTimeAccumRef` that flushes
  to `addScreenTime` once it reaches ~10 real seconds, and also on every
  video switch and on unmount (the existing `activeId`-keyed effect's
  cleanup) — so a partial, not-yet-flushed chunk is never silently lost. A
  local-only child (no `childId`) accumulates the same way but the flush
  is a no-op, same split every other backend-only feature already has.
- **`src/pages/HabitsPage.tsx`**: the "Bugünkü ekran vaxtı" card in the
  "Bugünkü Xülasə" stat block — flagged mock in this file's own "Weekly
  streak" section above — now fetches `fetchScreenTime` on load for a
  backend-synced family and formats it via a new local `formatScreenTime`
  helper into the same "1s 40dq" style the old static mock string used
  (hours omitted when zero). A point-in-time read on page load, not a live
  subscription — same shape every other stat on this page already has.
- **Verified via curl only, not the live UI** — same Node 18 vs. `rolldown`
  blocker as the "Admin accounts" round just above (`npm run dev`/`build`
  both still fail; no admin access to switch Node via `nvm` that day).
  `npx tsc -b` and `npm run lint` are both clean on every changed frontend
  file. The backend side was verified end-to-end via curl with disposable
  test families (monotonic merge for watch-progress: 39%→25%→stays
  39%→100%; cumulative addition for screen-time across multiple calls and
  across different dates; validation 400s; cross-family 403s; bogus-id
  404s) — see both new `backend/README.md` sections for the exact
  sequences. Test data deleted from Neon afterward.
- **Zero automated test coverage** on any of this
  (`UpsertWatchProgressCommandHandler`, `GetWatchProgressQueryHandler`,
  `AddScreenTimeCommandHandler`, `GetScreenTimeQueryHandler`,
  `EfContentCatalogRepository`'s three new methods,
  `EfFocusRepository`'s two new methods) — same gap, same reason, as
  everything else flagged this way in this file. Test count is still 44.
- **Checked in the browser on 2026-12-14** (Mac, local backend): playing a
  real video sent watch progress and screen time to the backend; with the
  local progress wiped, `/animasiya` read it back ("İzlənilib: 6%"); and
  `/vərdişlər` showed "1s 5dq" for 3,920 recorded seconds.

## Mini-games — real backend for GamesPage's six games

Requested explicitly: "Games backend" — picked from a short list of
remaining gaps (Wallet and Games were the two fully-mock domains; test
coverage and the Node environment issue were the other options offered).
`Game`/`GameResult` existed in the schema from the start with zero
handlers — all six mini-games (`src/games/*.tsx`) always played fine
client-side, but every result and every XP award was local Zustand state
only (`gameHistory`/`addXp`), never reaching the backend even for a
backend-synced child.

- **Backend**: see "Mini-games" in `backend/README.md` for the full
  endpoint contracts and design. Short version: the six-game catalog
  (title/icon/axis per game) is seeded idempotently at startup, same "no
  admin management UI yet" shape as the Leagues reward catalog — only the
  frontend's existing `GAME_CATALOG` slug needs to resolve to something
  real server-side, not its display metadata. XP is computed server-side
  (`GameXpAward`, mirroring `GamesPage.tsx`'s own `Math.round(5 +
  score/5)` formula exactly) and written as a real `XpTransaction` row —
  the ledger's third writer, after Habits and Leagues' spend.
- **`src/lib/gamesService.ts`** (new) — `recordGamePlay`/`fetchGamePlays`.
- **`src/pages/GamesPage.tsx`**: gained the same `useBackend =
  !!(parent?.familyId && child?.childId)` branch every other backend-wired
  page already has. For a backend-synced child, `handleFinish` now calls
  `recordGamePlay` and credits XP from the real `xpAwarded` the backend
  returns instead of a local guess, and a new `backendPlays` state (fetched
  on load, appended to on each play) drives the "Ümumi oynanıldı"/"Orta uğur
  nisbəti" stats instead of the local `gameHistory` array. A failed network
  call falls through to the exact old local-only path, so the child still
  gets credit for a play even if the backend is briefly unreachable. A
  local-only child (no `childId`) is completely untouched.
- **Verified via curl only, not the live UI** — same Node 18 vs. `rolldown`
  blocker as the "Admin accounts"/"Screen time tracking and real
  watch-progress sync" rounds above. `npx tsc -b` and `npm run lint` are
  both clean on every changed frontend file. The backend side was verified
  end-to-end via curl with a disposable test family (score 80 → `xpAwarded:
  21`, score 0 → `xpAwarded: 5`, confirming the server formula matches the
  frontend's exactly; invalid score/gameId/childId → 400/404/404;
  cross-family → 403 on both endpoints) — see `backend/README.md`'s
  "Mini-games" section for the exact sequence. Test data deleted from Neon
  afterward via a disposable cleanup script that never printed the
  connection string; the seeded 6-row game catalog was only ever read from.
- **Zero automated test coverage** on any of this
  (`RecordGamePlayCommandHandler`, `GetGamePlaysQueryHandler`,
  `EfGameRepository`) — same gap, same reason, as everything else flagged
  this way in this file. Test count is still 44.
- **Worth a real click-through once the Node/environment situation is
  resolved**: confirm a played game on `/oyunlar` actually credits XP and
  appears in the stats row for a backend-synced child, not just via curl.
- **Wallet is now the one remaining fully-mock domain** — see "Next steps"
  in `backend/README.md`.

## Wallet — real backend for balance, donations, and a parent allowance grant

**Hidden since 2026-12-16, at the user's request, for parents and
children.** One flag in `src/lib/features.ts` controls it:
`WALLET_ENABLED = false`. `isPathEnabled` filters the wallet out of the
sidebar, the "Daha" drawer and the home shortcuts. While the flag is off:
- `/cüzdan` redirects to `/ana-sehife`;
- the Settings "Cib Pulu Göndər" card is hidden;
- notifications about pocket money (`allowance_granted`) are hidden.

The page, its API client and the backend are unchanged. Set the flag to
`true` to bring it all back.

Requested explicitly: "Wallet backend" — the last fully-mock domain, picked
from a short list of remaining gaps (test coverage, the Node environment
issue, and a few small flagged loose ends were the other options offered).
`WalletTransaction`/`DonationCampaign` existed in the schema from the start
with zero handlers — `WalletPage.tsx`'s balance, transaction history, and
donate flow were all static mock data / local-only Zustand state. **Every
domain in the original 22-table schema now has at least one real handler.**

- **Backend**: see "Wallet" in `backend/README.md` for the full endpoint
  contracts and design. Short version: the donation campaign catalog is
  seeded idempotently at startup (same shape as Leagues/Games) and is the
  only *open*, unauthenticated catalog read in this backend — a campaign
  carries no per-child state. The real balance formula (sum of "in" minus
  sum of "out" `WalletTransaction` rows) was already implied by the old
  mock's own seed data arithmetic (15.50 = 24.00 − 8.50) — the old frontend
  `donate()` just never kept it live; this round's `IWalletRepository`
  finally does. `DonateCommandHandler` faithfully ports the mock's own
  `donate()`: it spends real XP (the ledger's fourth writer, after
  Habits/Leagues/Games) **and** logs a real AZN "out" entry for the
  sponsor-matched amount, exactly as the old mock did.
- **The one genuinely new capability, not a port of existing mock
  behavior**: `GrantAllowanceCommand` — a parent manually crediting their
  own child's pocket money, the real version of "Valideyn Cib Pulu" (a
  recurring "in" transaction title the old mock's seed data always showed
  but nothing ever wrote). **Deliberately not built**: automatic AZN
  credits tied to a league-tier change or a weekly streak (the mock's other
  two "in" transaction titles) — neither was ever wired to a real trigger
  even in the mock itself, and building one means reaching into the
  League-tier/streak domains' own logic, a materially bigger change than
  "give the wallet a backend" asked for. A fresh backend-synced family's
  wallet starts at 0.00 AZN with no automatic credit — an honest reflection
  of what's wired, not a bug; a donation only ever needs XP, never AZN
  balance, so it works regardless.
- **`src/lib/walletService.ts`** (new) — `fetchDonationCampaigns` (open,
  no token), `fetchWalletBalance`, `fetchWalletTransactions`, `donate`,
  `grantAllowance`.
- **`src/pages/WalletPage.tsx`**: the donation campaign catalog is now
  fetched from the real backend **for every child, backend-synced or
  not** (it's an open read, same reasoning Content/Habits-categories
  already established for catalog-like data) — this fully replaces
  `src/data/wallet.json`'s static `donations` list and the old regex-
  parsing of XP/AZN amounts out of a pre-formatted button label string. A
  backend-synced child's balance/transaction history come from the real
  endpoints; a local-only child keeps the exact old Zustand
  `balance`/`transactions`/`donate` behavior, just now operating on real
  campaign data instead of static JSON. `handleDonate`'s backend path
  deducts the local `xp` display by the real `xpCost` the backend reports
  (same "frontend's own xp stays a local, never-reconciled counter, only
  the spend is really enforced" posture Leagues' redeem already has).
- **`src/pages/SettingsPage.tsx`** gained a "Cib Pulu Göndər" card — the
  actual parent-grants-allowance surface, same `CustomHabitsCard` trust
  level (a parent acting on their own family, not admin-gated).
- **Verified via curl only, not the live UI** — same Node 18 vs. `rolldown`
  blocker as every frontend round since "Admin accounts". `npx tsc -b` and
  `npm run lint` are both clean on every changed frontend file. The backend
  side was verified end-to-end via curl with a disposable test family
  (balance 0 → grant 20 AZN → balance 20; donate with 0 XP → 400; earned
  300 XP via 12 real Games plays, then donated → `newBalanceAzn: 17`,
  confirming the real sum(in)-sum(out) formula; bogus campaign/child → 404;
  cross-family → 403; no token → 401) — see `backend/README.md`'s "Wallet"
  section for the exact sequence. Test data deleted from Neon afterward via
  a disposable cleanup script that never printed the connection string; the
  seeded 2-row donation catalog was only ever read from.
- **Zero automated test coverage** on any of this (`DonateCommandHandler`,
  `GrantAllowanceCommandHandler`, `GetWalletBalanceQueryHandler`,
  `GetWalletTransactionsQueryHandler`, `GetDonationCampaignsQueryHandler`,
  `EfWalletRepository`) — same gap, same reason, as everything else
  flagged this way in this file. Test count is still 44.
- ~~Worth a real click-through once the Node/environment situation is
  resolved~~ — done, in "Vouchers and partners" below, once the user
  upgraded Node via `nvm`: the balance hero, transaction history, and
  donate buttons on `/cüzdan` were confirmed live against the real
  backend, and "Cib Pulu Göndər" was confirmed to actually move the
  balance (0.00 → 5.00 → 2.00 AZN).

## The Node 18 vs. rolldown blocker is resolved

The user upgraded Node to v24 via `nvm` (previously 18.20.8, with no admin
access to switch it — see "Admin accounts" above for the full history of
this blocker). `npm run dev`/`npm run build` both work again — confirmed
with a real `npm run build` before touching any code this round. This is
the first round since "Admin accounts" that could verify its own frontend
work through the real running app instead of `tsc`/`oxlint`/curl alone —
see "Vouchers and partners" below for what that verification looked like.
**Not done retroactively**: the "Admin accounts", "Screen time tracking and
real watch-progress sync", "Mini-games", and "Wallet" rounds' own frontend
changes were not re-verified live after this fix — each is still only
curl/`tsc`/`oxlint`-verified, exactly as flagged in its own section above.

## Vouchers and partners — QR codes on redemption, a partner scan-and-fulfill panel

Requested explicitly: "after redeeming something it should give a QR
code. And we should create an admin panel for partners as well. and when
they scan this qr it should show all the details." Scoped with three
up-front questions before building: (1) QR vouchers cover **both** Leagues
reward redemptions and Wallet donations, not just one; (2) a partner can
**view details and mark a voucher fulfilled**, not just read; (3) partner
accounts are **seeded demo accounts** (same shape as every other catalog
here), not a real admin-managed CRUD.

- **Backend**: see "Vouchers and partners" in `backend/README.md` for the
  full endpoint contracts and design. Short version: a new `Partner`/
  `Voucher` domain — `Partner` is a third account type (family/admin/
  partner, each with its own disjoint JWT claim), six demo accounts seeded
  idempotently (one openly-documented shared password,
  `Partner_Demo_2026!` — unlike the real Admin password, since these are
  synthetic demo accounts). `Reward`/`DonationCampaign` both gained a
  nullable `PartnerId`, backfilled onto the real pre-existing catalog rows
  by title/sponsor match (the existing "only if the table's empty" seed
  blocks would never have reached them otherwise).
  `RedeemRewardCommandHandler`/`DonateCommandHandler` each create a
  `Voucher` (with a short, QR-friendly `Code`) only when their
  reward/campaign has a partner, and return the code in their own
  response. A reward-sourced voucher can't be fulfilled until the
  underlying redemption is parent-approved; a donation-sourced one has no
  such gate, since donating is already instant.
- **`src/components/ui/VoucherQrModal.tsx`** (new, shared by
  `LeaguesPage.tsx` and `WalletPage.tsx`) renders the real voucher code as
  a QR via `qrcode.react` the moment a redeem/donate call returns one.
  **The QR encodes the bare code, not a URL** — there's no stable deployed
  origin for this app yet (see "Deployment history" below), so a phone
  camera app opening a link isn't workable; a partner instead looks the
  code up through their own dashboard (camera scan or manual entry).
- **`src/pages/PartnerLoginPage.tsx`** mirrors `AdminLoginPage.tsx`'s
  visual style exactly. **`src/pages/PartnerDashboardPage.tsx`** has a
  manual code-entry field and a camera scanner
  (**`src/components/QrScanner.tsx`**, a thin wrapper around
  `html5-qrcode`'s own `Html5QrcodeScanner` — it renders its own full
  camera-permission/picker UI, the wrapper only owns mount/unmount), shows
  the looked-up voucher's details, and a "Təhvil Verildi" button that
  calls the fulfill endpoint. New `usePartnerStore.ts` (a third persisted
  Zustand store, parallel to `useAppStore`/`useAdminStore`) and a new
  `RequirePartnerAuth` guard, same shape as `RequireAdminAuth`. New
  routes: `/partners/login`, `/partners`.
- **Verified live through the real running frontend** (the first round
  able to do this since "Admin accounts" — see "The Node 18 vs. rolldown
  blocker is resolved" above): signed up a disposable test family through
  the actual UI, redeemed "Bambini Dondurma" on the real `/liqalar` page
  and watched a real QR/code render; in a second tab, logged in as that
  reward's real seeded partner, looked the code up, confirmed fulfillment
  correctly blocks with "hasn't been approved by a parent yet"; approved
  the redemption from the first tab's `/tənzimləmələr`; fulfilled
  successfully from the partner tab, confirmed the status flipped with a
  real timestamp. Separately donated 3 AZN to "Meşə Salma Kampaniyası" on
  the real `/cüzdan` page, got a second real code, logged in as the
  *different* seeded Kapital Bank partner, confirmed cross-partner
  isolation (this partner only ever found its own voucher) and that a
  donation-sourced voucher fulfills immediately with no approval gate.
  Also granted 5 AZN via "Cib Pulu Göndər" and confirmed the balance hero
  showed the exact `sum(in) - sum(out)` result (2.00 AZN) live. `dotnet
  test`: 44/44 passing. Test family and all its rows deleted from Neon
  afterward; the six seeded partners and the backfilled `PartnerId` on the
  six real catalog rows were only ever read from.
- **Deliberately not built**: a real admin-managed CRUD for partner
  accounts (six seeded accounts were explicitly chosen over this); the QR
  encoding a real URL (no stable deployed origin yet — worth revisiting
  once this app has one, see "Deployment history" below).
- **Zero automated test coverage** on any of this
  (`LoginPartnerCommandHandler`, `GetVoucherQueryHandler`,
  `FulfillVoucherCommandHandler`, `EfPartnerAccountRepository`,
  `EfVoucherRepository`) — same gap, same reason, as everything else
  flagged this way in this file. Test count is still 44.

## Reward proposals — a partner can propose a new XP-redeemable reward

Requested explicitly, right after "Vouchers and partners" above: "partner
can create something that can be redeemed using xp and admin should accept
it. Also admin can edit the request. In that case it should go to the
sponsor's panel. If they approve then it can be public ... there should be
a history." Scoped with two up-front questions: a plain admin accept (no
edit) publishes immediately, no redundant partner reconfirmation; a
partner rejecting an admin's edit loops back to the admin to revise again,
rather than closing the proposal outright.

- **Backend**: see "Reward proposals" in `backend/README.md` for the full
  endpoint contracts and state-machine design. Short version: a new
  `RewardProposal`/`RewardProposalEvent` pair (the latter is the explicitly
  requested history — every response includes the full event list, oldest
  first). Lifecycle: submitted → admin accepts (publishes immediately) or
  edits (→ waits in the partner's own panel) or declines (terminal); an
  edited proposal's partner can approve (publishes) or reject (loops back
  to the admin, not terminal). `IRewardRepository` gained `AddRewardAsync`
  — the reward catalog's first write path outside its original startup
  seed. A reward published this way is itself immediately eligible for a
  QR voucher on its first redemption (see "Vouchers and partners" above),
  since `RewardProposalPublishing.BuildReward` sets the new `Reward`'s
  `PartnerId` directly — no separate backfill step needed, unlike the four
  original seeded rewards.
- **The natural "decline outright" action, not explicitly named in the
  request but built alongside Accept/Edit**: without it, an unwanted
  proposal would sit in the review queue forever — the only sane way to
  close one out that nobody wants to pursue.
- **`src/pages/PartnerDashboardPage.tsx`** gained a "Mükafat Təklifləri"
  section — a submission form plus the partner's own proposal list, with
  Approve/Reject buttons appearing only while a proposal is waiting on
  them, and an expandable history per proposal. New
  **`src/pages/AdminRewardProposalsPage.tsx`** (`/admin/proposals`,
  linked from `AdminSidebar.tsx`) is the admin's review queue —
  Accept/Edit/Decline, Edit opens a modal pre-filled with the current
  terms, Decline goes through a real confirm `Modal` with an optional
  reason textarea, never the browser's native `confirm()`.
- **Verified live through the real running frontend** (the second round
  able to do this, after "Vouchers and partners" — see "The Node 18 vs.
  rolldown blocker is resolved" above): submitted a real proposal from
  `/partners`, watched it appear in the real admin queue, edited it from
  the real admin UI (confirmed the diff note rendered correctly), approved
  it from the real partner UI and watched the status flip to "Təsdiqləndi
  · Yayımlandı" with the full real 4-event history displayed, and
  separately declined a second real proposal through the real confirm
  modal with a typed reason, confirming it landed in a terminal,
  action-less state. Also curl-verified the full reject-then-accept loop
  (partner rejects an edit → admin accepts the original terms → a real
  `Reward` row is created) and every guard (validation, terminal-state
  409s, cross-partner 403s, auth 401s). `dotnet test`: 44/44 passing. All
  test proposals and the one published test reward deleted from Neon
  afterward; the four original seeded rewards were never touched.
- **Zero automated test coverage** on any of this (every new command/query
  handler and `EfRewardProposalRepository`) — same gap, same reason, as
  everything else flagged this way in this file. Test count is still 44.

## Landing-page books — admin-managed ("Kitablar")

Requested explicitly: an admin menu to add, edit and soft-delete the books on
the public landing page's book arch. Each book has a cover, a back cover, the
author's name, a short bio, an author photo (with a gender-based placeholder
when none is uploaded) and the book's info. Three decisions were made with
the user up front:
- **Images are stored in Postgres**, because Render's disk is wiped on every
  redeploy.
- **A "Silinmiş" tab with "Bərpa et"**, the same pattern as the content page.
- **Store links are per book.**

- **Backend**: a new `Books` slice — `Book` (`ISoftDeletable`),
  `BookStoreLink`, `BookImage` (bytea), migration `AddBooks` (already applied
  to Neon). Full endpoint list, upload limits and the seed are in "Books
  (landing page catalog)" in `backend/README.md`. Short version: `GET
  /api/books` and `GET /api/books/images/{id}` are open (the landing page
  reads them); create/update/delete/restore/upload are admin-gated.
  - **Uploads:** JPEG/PNG/WebP up to 5 MB, identified from the file's own
    bytes, never the declared type, and served with `nosniff`.
  - **Validation messages are already in Azerbaijani**, so
    `AdminBooksPage.tsx` shows them directly instead of mapping English
    substrings like other pages do.
  - **Seed:** on first start the five original books are inserted with their
    real covers. The cover JPGs are embedded in the API assembly
    (`SeedData/Books/`). The seed is gated on `IgnoreQueryFilters().AnyAsync()`,
    so soft-deleting every book never brings them back.
- **`src/pages/AdminBooksPage.tsx`** (`/admin/books`, "Kitablar" in
  `AdminSidebar.tsx`):
  - a list plus a "Silinmiş" tab;
  - a large form modal (`Modal.tsx` gained an optional `size="lg"`, wider
    and scrolling; the default size is unchanged for every existing modal);
  - a confirm popup before delete; restore fires on click.
  - Each image field uploads the moment a file is picked; the form keeps only
    the returned id.
  - The author-photo field previews the exact placeholder the landing page
    will draw for the selected gender. `avatar` was moved out of
    `initBookJourney` to module level in `landing/bookJourney.ts` so it can
    be imported for this.
- **`LandingPage.tsx`** now loads `GET /api/books`.
  `src/pages/landing/engineBooks.ts` maps an API book onto the engine's
  object shape:
  - female authors get the long-hair avatar, male the short-hair one;
  - the accent colour comes from the back-cover scene;
  - the five originals keep their hand-tuned cover crops, matched by ISBN;
  - known store names keep their brand colours.
  - **Fallback:** if the API fails, returns no books, or takes over 5 s (a
    cold Render start), the bundled `src/data/landingBooks.json` books are
    shown instead. So `landingBooks.json` and the bundled covers in
    `src/assets/books/` are still needed. The trade-off: during a cold start
    a visitor may briefly see the original five rather than the latest
    edits.
  - **Loader:** until the book list *and* every cover image are loaded, the
    animated reading robot (`src/assets/reading-robot.webp`, no text) stands
    on the shelf in the middle book's place. The arc, arrows and CTA are
    hidden (`.is-loading`), and page scrolling is locked. To lay the shelf out
    under the robot, the engine is started at once with the bundled books
    (hidden), then restarted with the API's books when they arrive. The cover
    wait is capped at 6 s, after which a slow image just finishes loading in
    place.
- **Public pages share one header, contact section and footer.**
  `landing/markup.ts` exports `siteHeader(active)`, `CONTACT_SECTION` and
  `SITE_FOOTER`, and `landing/siteLinks.ts` handles their links for both
  pages. "/" always shows the landing page, even when logged in. The header
  has no search button. "Daxil ol" opens `/daxil-ol` (`PanelChooserPage.tsx`,
  styled like the family gate), where you pick "Ailə paneli" or
  "Partnyor paneli". Each skips its login form when this device is already
  signed in: family via `lib/appEntry.ts`, partner via
  `usePartnerStore.authedAsPartner`.
  Below 860px the inline nav is replaced by a burger button that opens a
  dropdown with the same links (`.menu-btn`/`.mobile-menu`, toggled in
  `siteLinks.ts`).
  `/haqqinda` (`AboutPage.tsx`, `landing/aboutMarkup.ts`) is the About page.
  Its illustrations (`src/assets/about/*.webp`) were cut from the user's
  About-page mockup, upscaled 4x locally with Real-ESRGAN, and given
  transparent or feathered edges.
- **Multiple authors** (up to 4 per book): the admin form has an author list
  with "Müəllif əlavə et", and the landing book gives each author their own
  page; the title page lists them all ("A və B"). Backend: `book_authors`
  table, see "Books" in `backend/README.md` (the old single-author columns are
  kept in step with author #1 until a later migration drops them).
- **The landing book's pages are generated per book**, no cover art inside:
  title, one page per author, "Kitab haqqında", "Qiymət" (its own page),
  "Haradan əldə etmək olar?", plus a "Xoş mütaliə!" closing page when the count
  is odd. `bookJourney.ts` builds the page leaves (`contentPages`/`buildLeaves`)
  and the scroll timeline (`buildTimeline`) from that count, and sets the
  journey height (`--jh`) so each page takes the same scroll as before.
- **Back cover quote and barcode are optional.** Each has a Bəli/Xeyr option in
  the admin form (shown once the quote/ISBN is filled in; `showQuote`/
  `showBarcode`, migration `AddBookBackCoverToggles`, default on). An empty
  quote or ISBN is never drawn. The barcode option covers the whole strip
  (simart logo + barcode). Meant for an uploaded back cover that already has
  its own text and barcode.
- **Arch order:** #1 in the admin list opens in the centre of the arch, #2 to
  its right, #3 to its left, and so on outward (`arrangeForArch` in
  `engineBooks.ts`, applied to API books only; the bundled fallback keeps its
  own layout).
- **Scroll and drag:** the journey is `560vh` tall (was `800vh`) so pages turn
  with less scrolling. On desktop, while the book rests on a page you can grab
  its right side and drag left (next page) or its left side and drag right
  (previous); the drag drives the scroll position, and release snaps to a page
  (`pageGrab`/`endPageDrag` in `bookJourney.ts`). Phones keep the existing
  swipe mode.
- **Order is drag and drop** (requested right after the first version, which
  had a "Sıra" number field in the form; the field is gone now). The active
  list is a framer-motion `Reorder.Group`. Dragging starts only from each
  row's grip handle (`useDragControls`, `dragListener={false}`), so the
  row's buttons stay clickable. Arrow keys on a focused handle move the book
  too, as the keyboard alternative. Each drop saves the whole order via
  `PUT /api/books/order`; a failed save snaps the list back to the last
  saved order. New and restored books go to the end. Verified with a real
  mouse drag and the arrow keys, both persisted to the backend, plus the
  stale-list 400 and the no-token 401.
- **Not built:** cleanup of
  images uploaded to a form that was then cancelled, and real store links on
  the five seeded books (the originals only ever had `#` placeholders). A
  book with no store links has no "Haradan əldə etmək olar?" page at all;
  only the bundled fallback books still use the default store list.
- **Verified** live through the real admin UI and the landing page (see
  `backend/README.md` for the full list): create with all three images and
  two store links, edit, both gender placeholders, the generated back scene,
  soft delete and restore, the Azerbaijani 400s, 401/403 on every admin
  endpoint, and the fallback with the backend stopped. Test rows were
  hard-deleted from Neon afterward. The five seeded books are untouched.
- **Zero automated test coverage**, same gap and same reason as everything
  else flagged this way. Test count is still 44.

## Contact page ("Əlaqə") — form messages land in the admin panel

Requested with a design mockup. `/elaqe` (`ContactPage.tsx`) is a public page,
open whether or not you're logged in. It shares the landing page's header and
footer, and the header's "Əlaqə" link opens it on every public page.

- **Layout:** a three-column layout from the mockup:
  - "Əlaqə" heading, subtitle and the kids illustration;
  - the "Bizə yazın" form (name, email, topic, message);
  - "Əlaqə məlumatları" and "Partnyorluq" cards.

  "Əməkdaşlıq təklifi göndərin" opens a popup with its own form: name,
  company/organization, email and proposal. It's sent with the `partnership`
  topic, and the company goes in `contact_messages.organization`.
  "Partnership" is not offered in the "Bizə yazın" topic select
  (`FORM_TOPICS`); the popup is the only way to send one. The popup is a
  small custom dialog: the shared `Modal` renders inline, and the public
  pages' `.landing-page button` reset would restyle it.
- **Contact details** live in `src/data/contact.json`. `phone` is `null` on
  purpose: the mockup's number looked like a placeholder, and the user chose
  to leave it out until they send the real one. The row renders only when
  it's set.
- **Messages:** the form posts to the backend. Messages are stored in
  `contact_messages` and read on `/admin/messages` ("Mesajlar" in the admin
  sidebar), with a "Yeni" badge and an "Oxundu" button. The user picked this
  over a mailto link or email via Resend.
- **Spam protection:** a honeypot field plus a per-client rate limit. Full
  contract in "Contact messages" in `backend/README.md`.
- **Illustrations** (`src/assets/contact/`) were cut from the mockup and
  upscaled 4x locally with Real-ESRGAN. The kids scene's top-right corner is
  faded out, since the mockup's form card overlapped it there.
- The landing page still has its own "Bizimlə əməkdaşlıq üçün" section. The
  `/#contact` jump from the About page was removed now that "Əlaqə" is a page.
- **Not built:** deleting or replying to messages, and an email notification
  when one arrives.

## "İllüstrasiyalı" child theme — the UI/UX PDF's real artwork

Requested explicitly: an additional child theme that looks like
`SIMART_UI_UX_Implementation_Guide.pdf` (illustrations included), keeping
every existing theme. The app-wide default already uses the PDF's palette
with simplified hand-drawn SVGs (`components/illustrations/Illustrations.tsx`);
this theme swaps in the mockups' actual artwork.

- **Theme id `illustrated`** (`ILLUSTRATED_THEME` in `src/lib/themes.ts`),
  picked like any other theme from `ThemeFab`/Settings. Child-only, same as
  the rest (a parent always sees the default).
- **It is the children's default theme** (`CHILD_DEFAULT_THEME`): new
  children start on it, and persist v8 moved existing children still on
  `'default'` to it. A child who picks another theme keeps that pick (it's
  saved per child in localStorage, so per device, not on the backend).
- **The Habits and Social greeting banners** ("Gündəlik Vərdişlər", "Ailə
  Sosial Məkanı") render only under this theme, at the user's request; every
  other theme has no banner there.
- **Artwork** lives in `src/assets/theme-illustrated/*.webp`. It is cut from
  the designer's illustration sheet, which has a transparent background, and
  replaces the earlier crops from the PDF mockups.
  - Each piece was upscaled 4x locally with Real-ESRGAN
    (`realesrgan-x4plus-anime`, the ncnn-vulkan Windows build from the
    official xinntao/Real-ESRGAN release; nothing was uploaded).
  - Files are stored at 2x as WebP, about 535 KB total.
  - Registry: `components/illustrations/themeArtAssets.ts` (`THEME_ART`,
    `TIER_ART`, `REWARD_ART` with each reward's pastel tile colour,
    `AVATAR_ART`).
  - `ThemeArt.tsx` renders a named piece only under this theme.
  - `ThemeAvatar.tsx` swaps 🦁🦊🐰🐻 for the illustrated animals (any other
    emoji stays an emoji).
  - Pages check `useIsIllustratedTheme()` (`src/lib/useActiveTheme.ts`).
  - Unused sheet pieces (popcorn, laptop, plant, books with plant, open book,
    video girl, shield) were left out on purpose. The sheet is the source if
    they are wanted later.
- **Styling** is all in `index.css`'s `[data-theme='illustrated']` section,
  hung off `th-*` marker classes added to Topbar, Sidebar, the page hero
  cards, stat tiles and the purple cards. Without this theme those classes
  do nothing, so every other theme renders exactly as before (verified:
  "Defolt" shows the same SVG art, Inter at 600 and the solid nav pill).
  Headings use Plus Jakarta Sans (added to `index.html`'s Google Fonts link)
  only under this theme.
- **Pages touched**:
  - Habits: kid, XP star, calendar, XP star/flame stat icons, stacked hero on
    phones.
  - Leagues: trophy, ribbon tier badges, reward pictures on pastel tiles,
    gift heading.
  - Social: two kids, animal avatars on posts, comments and leaderboard.
  - Notifications: bell.
  - Home: reading kids, flame.
  - Wallet: wallet and coins.
  - Videos: video kid in the library header.
  - Sidebar: animal avatar.
  - Hero banners use the sheet's wave image as their background.
- **Sizing**: every image's natural size is about twice its CSS size, so it
  stays sharp up to 200% screen scaling. Pages size images by CSS height, so
  swapping files never changes layout.

## Exam module — exams, classes, hand grading, live QR quiz

Requested explicitly: "a separate exam module" with multiple-choice exams
(including more than one correct answer), open-ended exams, and a Kahoot-like
quiz joined by QR with no account. Decided with the user up front:
- **Authors:** the admin and a **new teacher role**; the admin creates teacher
  accounts (since 2026-12-22 teachers can also sign up, pending admin
  approval — see "Teacher signup and approval" below).
- **Takers:** children inside the family app. Teachers reach them through
  **classes with a join code** that a parent enters in Settings; admin exams
  go to all children, optionally an age range.
- **Grading:** open answers are graded **by hand** by the exam's author.
- **XP:** children earn XP from their score (real ledger); anonymous quiz
  players get none.

Backend (full design in `backend/README.md` "Exam module" and "Migrations"):
- A sixth Go service, `exam` (`internal/exam`, `cmd/exam`, port 8087, also
  inside `cmd/all`), owning ten new tables created by its own migration.
- Teachers live in identity (`teachers` table, `teacherId` JWT claim,
  `/api/teachers/*`, `/api/admin/teachers*`).
- Cross-service exceptions: exam reads `children` and `teachers`, and writes
  `xp_transactions`.
- **The live quiz keeps its state in memory** (the hub in
  `internal/exam/quiz.go`), so the exam service must run as one instance; a
  restart loses running quizzes. Updates are long-polls (`?after=<version>`,
  25 s), not SSE.
- Scoring: multiple choice gets partial credit in exams, all-or-nothing in
  the live quiz; quiz points 500–1000 by speed. Exam XP uses the mini-games'
  curve, `round(5 + percent/5)`, paid once when an attempt is fully graded.
- Once an exam has been started its questions are locked; "Kopyala" makes an
  editable copy.

Frontend:
- **Teacher panel** (`/muellim/giris`, `/muellim`, `/muellim/viktorinalar`,
  `/muellim/sinifler`, `/muellim/qiymetlendirme`, `/muellim/sifre`):
  `TeacherShell` (a fork of AdminShell/AdminSidebar with a logout button),
  `useTeacherStore`, `RequireTeacherAuth`. `/daxil-ol` gained "Müəllim
  paneli".
- **Admin**: `/admin/exams` (İmtahanlar | Viktorinalar tabs), `/admin/grading`,
  `/admin/teachers` (create, deactivate/reactivate, reset password).
- **Shared** (`components/exam/`): `ExamEditor`, `ExamsManager`,
  `AssignModal`, `ResultsModal`, `AttemptReview`, `GradingQueue`,
  `QuizHost`, `ClassesCard`. Host screens: `/admin/quiz/:id`,
  `/muellim/quiz/:id`.
- **Child**: `/imtahanlar` (list by status) and `/imtahanlar/:assignmentId`
  (one question per screen, countdown that auto-submits, answers kept in
  sessionStorage, result with confetti and an XP burst). A `childOnly` nav
  item.
- **Parent**: the "Siniflər və imtahanlar" card in Settings (join with a code,
  leave, latest results).
- **Public quiz**: `/quiz` (PIN) and `/quiz/:pin` (what the host's QR opens):
  nickname, then lobby, question, answered, reveal and final rank screens.
  The player token is in sessionStorage.
- Services: `lib/examService.ts`, `lib/teacherService.ts`,
  `lib/quizService.ts` (`useLongPoll`, `ordinalAz` for "3-cü yer"),
  `lib/useCountdown.ts`.
- **Lost connections** (asked right after the module was built: "what if the
  internet is lost during a quiz or exam?"):
  - **Exams:** answers autosave to the server 1.5 s after each change (with a
    localStorage backup). Another tab or device resumes them. When time runs
    out, the server hands the attempt in from what was saved, even if the
    device never comes back (it also runs a 2-minute sweep). A hand-in made
    offline retries every 5 s and on reconnect; after time's up the inputs
    lock.
  - **Quiz:** the long-poll retries every 2 s, or immediately on the
    browser's `online` event, and catches up to the current phase. Questions
    missed meanwhile score 0. The player token keeps the score.
  - **Both:** a red "Bağlantı kəsildi" banner (`ConnectionBanner`) shows,
    and network failures say "İnternet bağlantısı yoxdur…"
    (`lib/net.ts` `fetchOrOffline`) instead of the browser's "Failed to
    fetch".
  - **Verified** with a 13-check script (autosave and resume, late hand-in
    graded from saved answers only, expired attempts handed in, idempotent
    retry), plus in the browser: stopping the backend mid-exam showed the
    banner and "Cihazda saxlanılıb"; the offline hand-in went through on its
    own once the server returned (4/4, +25 XP, including the answer given
    offline). A player tab with its network cut showed the banner and the
    Azerbaijani error, then reconnected and scored after the network
    returned.
  - **Not covered:** restarting the server mid-quiz still loses the game
    (in-memory), and the host screen's banner wasn't seen in the browser (it
    uses the same hook and component as the player's).
- **İmtahan paneli and result visibility** (requested next, decided with
  the user):
  - **The panel:** `/daxil-ol` now offers four panels (Ailə, Partnyor,
    İmtahan, Müəllim). The İmtahan paneli (`/imtahan-paneli`,
    `ExamPanelPage`) uses the family login (`/giris?next=/imtahan-paneli`)
    and asks the child to pick their profile (child PIN if set). It lists
    **only the admin's exams**; teachers' class exams stay in the family
    app's `/imtahanlar`, and admin exams no longer appear there.
  - **Taking an exam:** `/imtahan-paneli/:id` runs `ExamTakePage
    mode="panel"` in `ExamPanelShell`, with no sidebar. It requests full
    screen at "Başla" and counts every exit: tab or app switch (visibility,
    window blur) or leaving full screen. Each exit shows a warning with
    "İmtahana qayıt" and is recorded on the server; **the 3rd exit hands the
    exam in**. Authors see the exit count in the results.
  - **Limits:** browsers can't block switching, only detect it. iPhone
    Safari has no full-screen API, so there only switches are counted.
  - **Result visibility:** the user's rule is *"don't show points either;
    after the results are officially declared, all answers and points
    should be visible."*
    - Exams: a "Təhvildən dərhal sonra nəticəni göstər" switch. When off,
      the child sees only their own picks (no score, points, correct marks,
      feedback or XP) until "Nəticələri elan et". XP is paid at that moment,
      since its amount would give the score away.
    - Quizzes: two switches, after each question and at the end. When off,
      the phones and the projected host screen show no correct marks,
      points, score or rank. With the end switch off, the host presses
      "Nəticələri elan et" on the final screen, and the waiting phones show
      the podium and an answer review.
  - **Verified:**
    - a 22-check script (hidden results, XP paid only on release, the
      admin/class split, exit counting, hidden quiz until release), plus the
      earlier 66 and 13 checks;
    - in the browser: the chooser's four panels, the login redirect into the
      panel, child pick, only the admin exam listed, three simulated exits
      (1/3, 2/3, then automatic hand-in, 3 exits in the database, XP held),
      and a hidden-results quiz on a phone through to release.
  - **Not verified in the browser:** the real full-screen switch (the
    embedded test browser refuses full screen), and the host's release
    button and teacher editor switches (same code paths, covered by the
    script).
- **Quiz auto-advance, time bar, double points** (requested with
  screenshots of the host screen, the phone and the editor):
  - **Auto-advance:** "Vaxt bitəndə avtomatik növbəti suala keç" is a
    per-quiz switch. Once time is up or everyone answered, the results show
    for 5 s ("Növbəti sual N saniyəyə…"), then the next question starts, or
    the quiz ends after the last one.
  - **Time bar:** a green bar (`components/exam/TimeBar.tsx`, Web
    Animations API, started from the server's remaining time) empties under
    the question on both the host screen and the phones.
  - **Double points:** "2× xal" is a per-question toggle in the editor; a
    correct answer scores 2×. Asked next for "a bomb animation that explodes
    between questions", so the server now holds a double-points question in
    phase `intro` for 4 s; the timer starts only after it. During the intro,
    the big screen and the phones play `BombIntro` (in
    `components/exam/DoublePoints.tsx`): the bomb drops in, the fuse burns
    with a spark, a red glow builds, it shakes and explodes (white flash,
    shock rings, sparks), and a gold "2× İKİQAT XAL!" bursts out. Then the
    question shows with a "2× xal" badge, and the reveal shows "+N 2×".
    The bomb, glow, blast and 2× reveal were each seen in the browser on the
    host screen; the phone uses the same component smaller.
  - **Backend:** migration `0003`, plus hub `autoNext` guarded by
    phase/index.
  - **Verified:** unit tests (auto-advance, double points, a stale timer
    yielding to the host) and a 7-check real-time script with 5 s
    questions. In the browser: the editor controls, the splash on both
    screens, the bar shrinking, question 2 and the podium arriving without
    a host click.
- **Exam start time** (requested next: "add option to give start date for
  exam ... countdown when less than 24 hours ... automatically joinable"):
  - The assign dialog (admin and teacher) has "Başlama vaxtı" next to "Son
    tarix". Stored as `exam_assignments.starts_at` (exam migration `0004`).
  - Before it, the child sees the exam under "Gələcək imtahanlar" (family
    `/imtahanlar` and İmtahan paneli, which is now grouped too: İndi yazıla
    bilər / Gələcək / Təhvil verilənlər / Vaxtı keçənlər). The card is locked
    and shows the start date; in the last 24 hours it shows a live
    "Başlamağa HH:MM:SS" (`components/exam/StartCountdown.tsx`, counting from
    the server's `startsInMs` so the device clock doesn't matter).
  - The exam's own page shows a big countdown with "Başla" disabled. At zero
    the page reloads the list by itself and "Başla" turns on; the server
    refuses an early start (409).
  - Existing assignments can't be rescheduled: remove (allowed while nobody
    has started) and assign again.
  - **Verified:** unit tests for the validation, a 10-check script (past start
    and due-before-start refused, upcoming with time left, early start 409,
    open by itself once the time passes, then startable), and in the browser:
    both card states, the big countdown reaching zero and "Başla" switching
    on without a reload, the exam starting, and the new form fields. The
    exam panel's grouping wasn't seen in the browser (only class exams were
    used, to keep test data away from real children); it uses the same
    component and status.
- **Screenshot shield (2026-12-17)** (requested: "for all kind of exams we
  should block screenshots ... it should be white page"):
  - **A web page can't truly block screenshots.** Told to the user up front:
    phone screenshots (iOS, Android) can't be detected at all, and Mac
    Cmd+Shift+3/4/5 and Win+Shift+S usually never reach the page. The shield
    only catches what a page can see.
  - **Decided with the user:**
    - **Screens:** both exam screens (`ExamTakePage`, family and panel modes,
      from the start of an attempt until the result) and the quiz player
      (`QuizPlayPage`, while joined, podium included). Not on the quiz host
      screen.
    - **Exits:** the panel counts as before (blur, hidden tab, leaving full
      screen) plus PrintScreen. Shortcut whiteouts (Meta+Shift, Ctrl/Cmd+P)
      never count. The family app and the quiz count nothing.
    - **The white page:** one small grey line, «İmtahana (Viktorinaya)
      qayıtmaq üçün bu pəncərəyə klikləyin».
  - **Code:** `lib/useScreenshotShield.ts` and
    `components/exam/ScreenshotShield.tsx`. The cover is portaled to `body`
    at the maximum z-index, above the exit warning, and has no fade. It is
    now the panel's only source of blur and hidden-tab events: the exit
    counter's own listeners were removed, and `fullscreenchange` stays in
    `ExamTakePage`.
  - **Triggers:** window blur, a hidden tab, PrintScreen (keydown or keyup;
    it also wipes the clipboard, best effort), Meta+Shift held, and Ctrl/Cmd+P
    (prevented).
  - **Always on while active:** copy, cut and right-click are blocked outside
    answer fields, and text can't be selected. Paste and typing in answers
    still work. `index.css` ("Screenshot shield", `html.shield-active`) makes
    printing show only the white page.
  - **Recovery:**
    - After a blur or hidden tab, the page returns once it's focused and
      visible again, or on the next tap.
    - After a key trigger, it returns on the next tap or key, or after
      1.5 s.
    - Each recovery (and going back into full screen) resets the panel's
      "away" state, so the next exit counts.
  - **Verified** by `simart-test` with synthetic events against the local
    backend, with disposable data deleted afterwards:
    - every trigger and recovery;
    - panel counts checked against the database: PrintScreen counts once, a
      shortcut counts 0, blur plus hidden counts 1, the 3rd exit hands in.
      A bug where the exit after a PrintScreen wasn't counted was found and
      fixed;
    - the family app records 0;
    - autosave, the countdown, answer typing, and the start and result
      screens unshielded;
    - the quiz player through to the podium;
    - the print CSS and 375px.
  - **Not verified:** real OS screenshot keys and snipping tools, a real app
    switch, real full screen and printing, real phones, Safari and Firefox.
  - **Known side effect:** any Cmd+Shift shortcut (e.g. redo in an answer
    box) whites out the screen for 1.5 s. It isn't counted.
- `formatDateTime` builds "3 dek, 10:39" by hand: browsers' `az-AZ` data has
  no short month names (it printed "M12").

Verified:
- Unit tests for scoring, XP, quiz points, validation, codes, route
  registration and the hub (a full game on a fake clock).
- An end-to-end script against the local backend and Neon (66 checks: every
  flow and guard), with disposable data deleted afterwards.
- In the real app: teacher login, class creation, building and publishing an
  exam in the editor, assigning it; parent login and joining with the code
  (lower case); the child taking it with the countdown; the teacher grading
  (4.5/5 → +23 XP, synced into the child's XP); a live quiz with two players
  (one via the QR link, one typing the PIN), automatic reveal, multiple-choice
  rules, podium and the saved past game.
- No console errors. All test rows deleted (0 leftovers).
- **Not verified in the browser**: the admin exam/grading/teacher pages (no
  admin password available here). They reuse the same components as the
  teacher pages, and their endpoints passed the end-to-end script.

## Teacher messaging ("Mesajlar") — direct chats and groups, live

Requested explicitly: "teacher real time can send and receive message from
students. And they can create groups as whatsapp and write in groups as
well". Decided with the user up front:
- **Groups:** only the teacher creates them, from students in their classes.
- **No student-to-student private chats:** one-to-one chats are always
  teacher ↔ student; students meet each other only in teacher-made groups.
- **Parents can read** their child's chats, read-only.
- **Text and emoji only.**

Backend: a seventh Go service, `chat` (`internal/chat`, `cmd/chat`, port
8088, inside `cmd/all`), gateway prefix `/api/chat`, its own migration
`chat/0001_chat.sql` (`chat_conversations`, `chat_members`, `chat_messages`;
applied to Neon on 2026-12-04 by a local run). Full design in
`backend/README.md` "Teacher messaging". In short:
- **Access:** a teacher and a student can talk only while the student is in
  one of the teacher's classes (checked on every request). Leaving the class
  hides the chats from the student; the teacher keeps a direct chat
  read-only.
- **Groups** have a "Yalnız müəllim yaza bilər" switch (announcements). The
  teacher can remove any message ("Mesaj silindi"); students can't delete.
- **Live:** `GET .../sync?after=<version>` long-polls an in-memory notifier
  (one instance only, like the quiz). Messages live in the database, so a
  restart loses nothing.
- **Read state:** per-member read positions give unread counts and ✓/✓✓.

Frontend:
- **Shared UI:** `components/chat/ChatView.tsx` (list + chat; one pane at a
  time on phones), `ChatModals.tsx` (new chat, group editor with
  whole-class chips, confirm), `ChatAvatars.tsx`.
- **Data:** `lib/chatService.ts`. `useChatInbox(viewer)` keeps **one
  long-poll per viewer** shared by every component (sidebar badge and page),
  via `useSyncExternalStore`.
- **Pages:** `/muellim/mesajlar` (teacher, "Mesajlar" in `TeacherShell` with
  an unread badge); `/mesajlar` (child, `childOnly` nav item with an unread
  badge in `Sidebar.tsx`); `/usaq-mesajlari` (parent PIN, `parentOnly`,
  child picker, read-only: no composer, nothing is marked read).

Verified:
- Go unit tests (route roles, notifier, validation).
- A 27-check end-to-end script against the local backend and Neon:
  - access rules and 403/404/409/400s, cross-family and cross-teacher refusals;
  - a waiting poll waking within the same second;
  - unread and read positions;
  - teacher-only groups, removing a student, moderation;
  - leaving the class, deleting a group.
  Disposable data was deleted afterwards (0 leftovers).
- In the browser, two tabs (teacher and student) on one machine:
  - a student's message appeared in the teacher's open chat without a reload,
    and a new group appeared on the student's side with badges;
  - ✓✓ marks showed once read;
  - group creation with the class chip, the teacher-only bar, the removed
    message placeholder;
  - the parent view stayed read-only and didn't clear the child's unread;
  - the phone layout had no sideways scroll.

**Not built:** images or files, editing messages, typing indicators, push or
email notifications, admin access to chats, students deleting their own
messages.

## Live lessons ("Dərslər") — whiteboard, voice, board pictures

Requested explicitly: "teacher can conduct lesson ... live whiteboard ...
voice chat ... at the end screenshot of the board should be taken." Decided
with the user up front:
- **Voice:** built-in, the teacher's browser as the hub. No outside service.
- **Control:** the teacher controls it. Students start muted and view-only,
  raise a hand, and the teacher gives the mic or the pen.
- **Audience:** one of the teacher's classes, started live.
- **Pictures:** saved to the class's lesson history.

Backend: an eighth Go service, `lesson` (`internal/lesson`, `cmd/lesson`,
port 8089, inside `cmd/all`), gateway prefix `/api/lessons`, migration
`lesson/0001_lesson.sql` (`lessons`, `lesson_boards`; applied to Neon on
2026-12-04 by a local run). Full design in `backend/README.md`, "Live
lessons". In short:
- **The server never carries media.** It handles presence, hands,
  permissions, WebRTC offer/answer mailboxes, a board copy for students
  without a direct link, and the PNGs.
- **Live state is in memory:** one instance only, like the chat and the quiz.
- **Optional TURN:** `LESSON_TURN_*` adds a relay for strict networks.

Frontend:
- **Browser connections:** `lib/lessonRtc.ts`.
  - `TeacherHub` builds a per-student Web Audio mix (the teacher plus the
    other students, never the student's own voice), plays the students, and
    relays the board over data channels.
  - `StudentLink` handles one offer and swaps the mic track in and out.
  - Chrome needs a muted `<audio>` element per remote stream for Web Audio
    to receive it (`keepFlowing`).
- **Board:** `lib/whiteboard.ts` holds the board model: ops in 0..1
  coordinates on a fixed 1600×900 board, `boardPng` for the pictures.
  `components/lesson/Whiteboard.tsx` is the canvas, with pen, marker,
  eraser, line, rectangle, ellipse, text, six colours, four sizes, and
  in-progress strokes streamed live.
- **API:** `lib/lessonService.ts`, with the `useLessonState` long-poll.
- **Teacher pages:** `/muellim/dersler` (start a lesson for a class,
  history) and `/muellim/ders/:id` (the room: board with undo and clear,
  students with ✋, mic and pen switches, the teacher's mic, "Dərsi bitir").
  Clearing and ending both save a picture first.
- **Student pages:** `/dersler` (live lessons and history) and `/ders/:id`
  (a "Dərsə qoşul" click first, so the browser lets audio play).
- **Live banner:** `LiveLessonBanner` (in `AppShell`) shows a red "Canlı
  dərs" strip on the child's pages, checked every 30 s.
- **History:** `LessonHistory` loads the pictures with the token (as blob
  URLs), with zoom and download.

Verified:
- Go unit tests (room logic with a fake clock).
- A 27-check end-to-end script. Disposable data was deleted afterwards (0
  leftovers).
- In the browser, with the teacher and two students in three tabs:
  - **Board:** the banner, joining, the teacher's strokes reaching the
    student over the direct link (no server board fetches after it opened),
    a raised hand, handing the pen, and the student's stroke reaching the
    teacher.
  - **Saving:** clear (picture 1) and end (picture 2), then both pictures in
    the student's history, with the right content.
  - **Voice, with each mic replaced by a test tone** (440 Hz teacher, 880 Hz
    second student):
    - the first student heard only the teacher;
    - a muted student wasn't heard;
    - once the teacher unmuted the second student and muted themselves, the
      first student heard only 880 Hz, relayed through the teacher's browser;
    - the second student heard nothing of their own voice.
- **Bug found and fixed:** the text tool's box closed at once (the canvas
  click took focus back).

**Not verified:** real microphones and speakers (the test browser has none),
two different machines or networks (all tabs were on one machine, so direct
connections always worked), the fallback for a failed direct connection
(only the code path), and phones.

**Not built:** recording, screen or camera sharing, scheduled lessons,
several board pages, parents watching.

## Adaptive daily mini-games ("Oyunlar")

Requested explicitly: "make the game part dynamic. In each day it should
update. Also based on the previous results of the children it should be easy
or hard or medium." Decided with the user:
- **Levels:** fully automatic (no manual override).
- **XP:** harder levels earn more: ×1 Asan, ×1.25 Orta, ×1.5 Çətin.
- **Daily:** a new set every day, and each replay the same day is a fresh
  variant.
- **Later change, at the user's request ("max 1 game from each category"):
  each of the six games can be played once a day.** The server refuses a
  second play of the same game on the same Baku calendar day (409, no XP),
  under the child's advisory lock. On `GamesPage` a played card shows
  "Bu gün oynanıldı" with today's score, the header counts "N/6
  oynanıldı", the result has no "Yenidən Oyna", and "Məşq et" prefers a game
  of that skill not played today. A 409 (another tab or device) closes the
  game and reloads the history. Local-only children are limited the same way,
  from their local history. Verified: a 6-check script (second play 409,
  other games allowed, two simultaneous plays → one accepted, XP only for
  accepted plays, yesterday's play doesn't block) and the browser (a played
  Tangram card locks; a play recorded elsewhere is refused with no XP).
- **Game time (asked next: "the game time starts when he opened it and ends
  when it completes"):** opening a game starts a server session
  (`game_sessions`, family migration `0002`), so the clock runs from the
  first open; closing the game half way doesn't stop it, and "Davam et"
  resumes the same puzzle with the clock still running (also after a reload
  or on another device). Completing it saves the time (`durationSeconds`),
  shown live in the game window, in the result ("Vaxt: 1:12"), on the card
  ("⏱ 1:12") and in the parent dashboard's recent results. Local-only
  children keep their open games in `ChildProfile.openGames`. The time doesn't
  change the score or XP. Verified: a 14-check script (open, resume with the
  same session, wrong/unknown session 400, duration = open→complete, reopen
  after completing 409, older clients without a session still work, 401/404)
  and the browser (clock in the game window, closed mid-game → card counting
  "Başlanıb, vaxt gedir", reload → "Davam et" resumed at 0:53, result
  "Vaxt: 1:12", card "⏱ 1:12"). The parent dashboard's time label was
  checked in the browser on 2026-12-14 ("⏱ 1:14" for a 74-second play).

Backend (family service, `internal/family/game_levels.go`): `difficulty`
column on `game_results`, added by the family service's first migration
(`family/0001_game_difficulty.sql`, applied to Neon on 2026-12-08 by a local
run). Plus `GET /api/games/children/{id}/levels`, and the level sent with
each play, never counted above the child's current level. Rules: two results
in a row at 85%+ move up, two under 50% move down. Full contract in
`backend/README.md`, "Adaptive mini-games".

Frontend:
- **`lib/gameDaily.ts`:** the level rules mirrored for a local-only child
  (`computeLevel`), the XP multiplier (`gameXpAt`), a seeded RNG (FNV-1a
  hash + mulberry32), `dailySeed(child, game, level, replayNumber)`, and
  `gameOfTheDay`.
- **Every game takes `{ onFinish, difficulty, seed }`.** All puzzle building
  lives in `lib/gameGenerators.ts` (pure, deterministic per seed, so it can
  be checked in bulk); the components only play. Expanded on request ("expand
  everything"):
  - **Memory:** 8 themes of 20 pictures each (animals, fruit and veg,
    transport, space and nature, sport, the sea, food, music and school),
    picked by the seed; 6/8/10 pairs.
  - **Sudoku:** a generated grid, 4×4 with 6 or 9 blanks, or 6×6 with 16;
    played with digits or pictures (5 symbol sets); any valid filling scores
    100.
  - **Puzzle Logic:** 24 rule types (6 Asan, 8 Orta, 10 Çətin): number
    steps, doubling/halving/×10/×3, growing and doubling steps, squares,
    cubes, primes, Fibonacci-like, alternating, two woven sequences,
    alphabet letters 1/2/3 apart, shape patterns AB/ABB/AAB/ABC/AABB/ABCD;
    5/6/7 rounds, no rule twice in a game when avoidable.
  - **Rənglərin Sehri:** a seeded sequence, max 5/7/8, faster flashes, 6
    colours on Çətin, and a reverse mode (repeat from last to first) on 30%
    of Orta and 50% of Çətin rounds.
  - **Söz Tapmacası:** 170 words (50 Asan of 3–4 letters, 62 Orta of 5,
    58 Çətin of 6–8), with 0/1/2 decoy letters.
  - **Tangram:** 42 pictures (no two with the same answer), generated wrong
    options, a near-miss option from Orta, 4 choices on Çətin.
- **Content data:** words, tangram pictures, memory themes and sudoku symbol
  sets live in `src/data/gameContent.json`.
- **`GamesPage`:**
  - a level badge and hint on each card, "Bu gün N dəfə" and "Yeni
    variant";
  - a "Günün oyunu" card and "Bugünkü tapmacalar · {date}";
  - the modal title shows the level; the result shows XP and "Yeni səviyyə";
  - a toast when the level goes up or down.
- **Local-only children** compute levels from their local history;
  `GameResult` gained an optional `difficulty` (no persist bump: an
  optional field).

Verified:
- Go unit tests (the level rules, XP per level).
- A 12-check script: start easy, two 85%+ to Orta then Çətin, the claim
  capped at the current level, 1.5× XP, dropping back, per-game levels, a
  play without a level, the 400 for an unknown level, history, 403/401.
- In the browser:
  - **Cards:** levels from the server, hints, "Günün oyunu".
  - **Sudoku:** a 6×6 Çətin grid solved → 100%, +38 XP, and a different
    grid on replay.
  - **Other games:** Memory Orta has 8 pairs, Tangram Çətin has 4 options
    with a near-miss, Colors Çətin has 6 colours and max 8.
  - **Level up:** Words Asan solved → toast and "Yeni səviyyə: Orta", and
    the replay had a decoy letter.
  - **Puzzle Logic Orta:** six correct rounds.
  - No console errors; test data deleted.

- After the expansion: 54,000 generated rounds (3,000 per game per level)
  checked in the running app with zero problems:
  - Memory: every picture exactly twice.
  - Sudoku: valid solution and the right number of blanks.
  - Puzzle Logic: 4 distinct options including the answer.
  - Colors: the right length and colours.
  - Words: the tiles hold the word plus exactly the decoys.
  - Tangram: distinct options.
  In the browser: animal-picture Sudoku, a Memory theme, and Colors in
  reverse mode.

**Statistics and the skill radar** (asked next: "update statistics part and
web graph"), all from real plays now, with no mock numbers:
- **Shared logic:** `lib/gameStats.ts`.
  - `useChildPlays(child, parent)` returns the backend history for a synced
    child, otherwise the local `gameHistory`.
  - The radar has five skills, mapped by game: Yaddaş = memory, Məntiq =
    sudoku + sequence, Diqqət = colors, Məkan təfəkkürü = tangram, Dil =
    words. These replaced the old stored-axis labels "Reaksiya" and
    "Yaradıcılıq", which no game measured.
  - Skill score = score × level weight: Asan 0.7, Orta 0.85, Çətin 1. Plays
    from before levels count as Asan.
- **Oyunlar, "Bu Həftəki Nailiyyətlər":**
  - four stats for the last 7 days: plays, average, play-day streak, and XP
    from games (this replaced the fake "reaksiya sürəti");
  - a "Məşq et" card that opens the game for the weakest (or untried) skill;
  - a "Bacarıq xəritəm" radar for the last 7 days.
- **Parent dashboard (`/analitika`):**
  - the radar now uses the backend history; before, it showed the local
    history only, so a real account saw sample numbers;
  - the previous period is drawn as a dashed outline, with a "+N bal" trend
    badge;
  - stats: active days and average score; recent results show their level;
  - the tip names the games for the weakest and the unmeasured skills;
  - the comparison view fetches each child's own history.
- **Info buttons (requested with screenshots):** `components/ui/InfoTip.tsx`
  is an "i" button with a popover. It opens on hover, focus or tap, closes
  with Escape or an outside tap, and is clamped 16px inside the screen.
  - Both radars put the formula behind one (`SkillRadarInfo.tsx`: the
    weights and which games feed each skill, built from `SKILLS`).
  - On Oyunlar, the purple info banner was removed; its text now opens from
    the "i" in front of "Bugünkü tapmacalar".
- **Radar chart** (`RadarChart`): a skill with no plays is drawn as "—", not
  a sample number. The seed values in `parentDashboard.json` and the mock
  achievements in `games.json` were removed.
- **Verified:** in the browser with a disposable two-child family and
  backdated plays. Each value matched a hand calculation:
  - radar 71/58/33/56/—, trend +14;
  - daily, weekly and monthly windows; streak 3; 4/7 active days;
  - the comparison columns;
  - no sideways scroll on a phone.
  The test data was deleted afterwards.

A local-only (no account) child was checked in the browser on 2026-12-14:
the clock, the result (+10 XP, saved locally with its time, no backend call)
and the "Bu gün oynanıldı" lock. The same check fixed the games header, which
showed the sample name "Farid Bağıyev" to every child; it now uses the active
child's name.

**Not verified in the browser:** a level
going down in the UI (covered by the script), and playing a reverse Colors
round past its first colour.

## Beta banner and one shared dropdown (2026-12-16)

Requested together: mark the site as a beta/pilot, and make every dropdown
match the site's design.

- **Beta banner** (`src/components/BetaBanner.tsx`): «Beta versiya · SİMART
  pilot rejimdədir və hələ təkmilləşdirilir», only "Beta versiya" under 400px.
  Decided by the user: **logged-in app only, always shown (no close
  button)**.
  - **Shown in:** `AppShell`, `AdminShell`, `TeacherShell`,
    `PartnerDashboardPage`, `ExamPanelShell`, `QuizHost` and both lesson
    rooms.
  - **Not shown on:** the public pages, the login/signup/password pages, the
    family gate or the public quiz (`/quiz`).
  - **Layout:** it sits in normal flow, 32px tall (`--beta-h` in
    `index.css`). The three shells are now a column (banner, then a row with
    the sidebar and main column), and the sidebars lost `h-screen`. The chat
    pages subtract `var(--beta-h)` from their height.
- **`src/components/ui/Select.tsx`** replaces every native `<select>` (no
  `<select>` is left in `src`) and the old hand-made `ChildSwitcher`
  dropdown.
  - **API:** `value`/`onChange(string)` with `options` (or groups).
    `variant="bold"` (`rounded-xl border-2`) matches forms whose inputs use
    that style; `default` matches `Input`.
  - **Accessibility:** follows the select-only combobox ARIA pattern, with
    full keyboard support and type-ahead using Azerbaijani lowercasing
    ("i" finds "İyun").
  - **Popup:** portaled to `body`, `fixed`, `z-[70]` (above modals). It
    flips upward when needed and stays inside the screen at 375px.
  - **Forms:** `name` adds a hidden input. `required` adds an invisible
    required input, so the browser's required-field check still works.
  - **Styling:** theme tokens only, so it follows every theme. The Contact
    form styles its own copy in `LandingPage.css`, because
    `.landing-page button` would restyle the trigger.
- **Verified** by `simart-test` in the browser, desktop and 375px:
  - where the banner is shown and where it isn't;
  - the shell layouts and keyboard use;
  - the popup over the `lg` modal;
  - real submissions: signup and add-child dates of birth, a custom habit,
    the allowance child pick, and the contact topic. Disposable data was
    deleted (0 leftovers).
- **Not verified:** the lesson rooms, the quiz host, and the selects that
  need admin or teacher data (`AssignModal`, `ClassesCard`,
  `TeacherLessonsPage`, `AdminHabitsPage`, `AdminRewardProposalsPage`),
  for lack of credentials; Safari and Firefox.
- **Found in passing, older than this change:**
  - the chat pages assume a 76px topbar, so they scroll a little at 375px
    and under the illustrated theme;
  - `/partners` and `/admin` scroll sideways at 375px (the "Axtar" button
    and the topbar buttons);
  - the partner icon picker shows English slugs;
  - the add-child button shows the sample name "Farid".

## Dashboard polish with taste-skill and Emil Kowalski's skills (2026-12-16)

Requested explicitly: apply two installed skill sets across the logged-in
app.
- **The skills:** `~/.claude/skills/taste-skill` and Emil Kowalski's 22
  skills in `~/.claude/skills/*`.
- **Decided by the user:**
  - keep the purple brand and every child theme (taste-skill's "no violet"
    rule is ignored);
  - scope: child pages, parent pages, admin/teacher/partner and auth pages;
    not the public site;
  - polish only, no redesign;
  - bigger small text (D1);
  - keep ALL CAPS but fix "İ" (D2);
  - an optimistic habit toggle (D3);
  - the live-lesson banner as a fixed pill (D4).
- **Plan and per-area notes:** in the leader's side-session notes
  (`dashboard-polish-plan.md`), not in the repo.

**taste-skill caution:** its `SKILL.md` declares a Stop hook that runs its
`gate.mjs` browser checker while the skill is in use. The agents read its
files directly and never ran its scripts.

- **Foundation:**
  - `index.html`: `lang="az"`, so CSS caps give "İ". Also
    `viewport-fit=cover` and `theme-color`; the unused Fredoka/Poppins fonts
    were dropped.
  - **The type scale works now.** `index.css` defined the sizes as
    `--font-size-*`, which Tailwind v4 ignores, so every `text-h2`,
    `text-body-sm` and `text-caption` rendered at 16px. They are `--text-*`
    with line heights now: body-sm 14px, caption 13px, h2 20–24px.
  - `index.css` has motion and focus tokens (`--dur-*`, `--ring`, `press`,
    `focus-ring`), a global `:focus-visible` outline and 16px inputs on touch
    screens.
  - New `ui/` pieces: `ConfirmDialog`, `Switch`, `LoadingState`,
    `EmptyState`, `ErrorState`, `Skeleton`, `Textarea`, `MobileDrawer`,
    `useOverlay`, `motion.ts`, `initials.ts` (`initialsOf`).
  - `Button` has `loading`. `Input` and `Field` have `variant="bold"`.
    `Modal`/drawers are real dialogs (Escape, focus trap and return, scroll
    lock). `Tabs` is a real tablist. `PinPad` takes the keyboard.
  - The admin and teacher sidebars' active item has white text.
- **Child pages:**
  - the habit toggle is optimistic, rolling back with a toast on failure;
  - the sample names ("Farid", "KB") are gone;
  - the page-load staggers were removed;
  - `tabular-nums` on timers and scores;
  - shared loading, error and empty states.
- **Parent pages:**
  - Settings is grouped into "Hesab", "Uşaqlar" and "Təhlükəsizlik", and
    its last card is now "Çıxış və sıfırlama";
  - reset uses a ConfirmDialog instead of `confirm()`;
  - `/analitika` shows skeletons, and its 3-column grid starts at `xl`.
- **Staff panels:**
  - ConfirmDialogs everywhere;
  - underline Tabs;
  - state components and 375px overflow fixes;
  - the small "2× xal" gold is darker (`#a86f00`) so its white text reads;
  - `BombIntro` respects reduced motion.
- **Auth pages:**
  - `autoComplete` on every field;
  - labelled show-password toggles;
  - generic placeholders;
  - "Profili Yarat" until a name is typed;
  - the brand panel stays compact on phones.
- **Verified** by `simart-test` with a disposable family (deleted, 0 left):
  - signup, add-child and both PIN gates;
  - the real habit toggle, plus simulated failure and rollback;
  - Settings PIN and the ConfirmDialog;
  - a game play and `/analitika`;
  - every page at 375px with no sideways scroll;
  - three themes, keyboard and dialog behaviour, and the public pages.
- **Not verified:**
  - real admin, teacher and partner data, since there is no admin password
    (layout was checked with fake tokens);
  - reduced motion;
  - real phones;
  - the real live-lesson banner (a mocked request was used).
- **Left for later:**
  - chat, teacher, lesson and exam services can still toast the backend's
    English error text;
  - `QrScanner`'s camera UI is English (html5-qrcode);
  - HomePage's habit count and streak use local sample data for a backend
    child;
  - FamilyPage shows "7 gün" for every child.

## Robot guide tour ("Bələdçi") — 2026-12-16

Requested explicitly: a virtual robot guide that walks a parent and a child
through the site step by step on first entry. Everything outside the
highlighted part is dimmed black. Decided with the user:
- build now with a stand-in robot, to be swapped when they send their
  model;
- auto-start on each person's first visit, with a replay button;
- walk across pages, showing only the important parts;
- remember "seen" on the account.

- **Backend (identity):** migration `identity/0002_guide_progress.sql`
  creates `guide_progress (subject parent|child, subject_id, family_id,
  version, status completed|skipped, updated_at)`. Endpoints:
  `GET`/`PUT /api/identity/families/{familyId}/guide`, with the family token
  and the same ownership check as the children endpoints. Details are in
  "Guide tour progress (identity)" in `backend/README.md`. **The production
  backend on Render must be deployed together with the frontend**, or the
  tour can't save its state.
- **Frontend:**
  - Steps live in `src/data/guideTour.json`: a child tour of 12 steps and a
    parent tour of up to 9. Each tour has a `version`; raising it shows a
    changed tour again.
  - Targets are `data-tour="…"` attributes on the pages and the shell.
  - The engine is `components/guide/GuideTour.tsx`, mounted once in
    `App.tsx`. It dims the page with a rounded cut-out, makes the page
    behind it `inert`, and shows the robot with a speech bubble (a
    bottom/top sheet on phones). Keys: arrows, Enter, Escape (skip).
  - **The robot** is now the user's own 3D model (see "3D robot" below);
    `components/guide/RobotArt.tsx` is still the one place it comes from.
  - The replay button is `GuideButton` in the Topbar.
  - State goes through `lib/guideService.ts`; local-only people use
    localStorage (`simart-guide:*`).
  - It never auto-starts on public, auth or gate pages, on the staff panels,
    over a modal or drawer, or when the state can't be loaded.
- **Verified** by `simart-test`: both tours end to end at desktop and 375px,
  under default and illustrated, with a disposable two-child family
  (deleted).
  - Saved state outlives a cleared browser.
  - Replay, the missing-target fallback and a failed load were tested.
  - Every API status code was checked, and `go test` passes.
- **Not verified:** a collision with the live-lesson banner, real phones,
  screen readers, and real-time animation smoothness.
- **3D robot that walks between steps (2026-12-17, at the user's request:
  "use 3d models … smooth transition like moving through the page").**
  - **Model:** the user's Meshy model, a 53 MB static mesh with no rig, kept
    outside the repo in `~/Downloads`. It was cut down to
    `assets/guide/robot.glb` (1.46 MB: 22k triangles, 1024px textures).
    Brew/Blender was blocked, so it was done in a three.js page in the
    browser: meshoptimizer simplify, plus a 15-bone skeleton weighted by
    vertex position.
  - **Poses:** idle, wave, point, think, explain, lean and celebrate, stored
    in `data/robotPoses.json` (Euler degrees per bone). Each step's `pose` is
    in `guideTour.json`; when it's missing, `point` is used with a target and
    `explain` without.
  - **Fallback images:** `assets/guide/robot-<pose>.webp`, rendered from the
    same angles. They show while the model loads, without WebGL, or if
    loading fails.
  - **How it was made:** the tool and steps are in the leader's side-session
    notes (`robot-poses/README.md`), not in the repo. Adding a pose means
    rendering all the fallback images again, so they keep the same crop.
  - **Code:** `robot3d.ts` is lazy (three.js plus the GLB load only when a
    tour opens; chunk 142 kB gzip). `RobotActor.tsx` is the desktop walker.
    `RobotArt.tsx` shows the 3D robot with the image fallback.
    `skeleton.pose()` rebuilds the rest pose, because the exported bones
    carry no translation.
  - **Desktop:** the robot walks along a curved path to the next target,
    turning toward the direction it moves. It then faces the user and
    blends into the step's pose. Sided poses mirror in 3D so the arm faces
    the target. The page smooth-scrolls while it walks. Before a step on
    another page, it walks to that page's sidebar link and points at it,
    then the page changes; with no link visible, it walks off the edge and
    back in. A new click retargets it from where it stands.
  - **Phones:** the robot poses inside the sheet and doesn't walk.
  - **Arm joints:** `robotSkin.ts` rewrites both arms' skin weights at
    load, blending across planes perpendicular to each bone.
    - **Why:** the GLB's weights split by world height, which tore the
      wrist and elbow in the raised wave arm (a user report).
    - **Still there:** think's sharp elbow shows a slightly rough black
      fold when enlarged, the limit of simple skinning on this mesh. The
      legs keep the old weights.
  - **Idle animation** (asked next: standing still "looks boring").
    `robotAlive.ts` gives each pose its own loop while it waits:
    - wave: waves in bursts;
    - point: jabs and nods toward the target;
    - think: head tilt and chin taps;
    - explain: talking gestures;
    - lean: sways and taps its foot;
    - celebrate: bounces;
    - idle: shifts its weight and looks around.

    Every 4–8 s a random extra plays: look at the user, glance, nod, hop,
    stretch or shrug. The animation stops while walking and is off under
    reduced motion.
    - **Pose changes:** the old loop fades out over 0.16 s before the new
      one fades in.
    - **Foot lock:** it keeps the ankles from going below the floor.
    - **Checked** by `simart-test`, after one round of fixes (the phone kept
      the first step's loop, and the soles were cut off), on every child
      step at desktop and 375px.
    - **Left as is:** one toe touches the bottom edge by about 1 px in the
      point and think poses, and there's a small nudge when the new loop
      starts.
  - **Reduced motion:** no walking, and poses change instantly.
  - **Verified** by `simart-test`, with a local-only family:
    - both tours;
    - a page change, fast clicks, Geri and Escape mid-walk;
    - replay, and resizing between 1280 and 375;
    - 800px and 375px widths;
    - reduced motion and the image fallbacks (via an iframe with patches);
    - 20 open/close cycles without a leak, and about 120 fps.
    Its two findings (a clipped hand, a 6 px overlap with the bubble) were
    fixed and checked again.
  - **Not verified:** real phones, Safari and Firefox, a backend family, the
    parent steps that need a backend or two children, and a real OS
    reduced-motion setting.

## Separate child and parent accounts, linked by code, link or QR (2026-12-21)

User's request: separate the family login into child and parent accounts. Signup
and login get a "Uşaq | Valideyn" switch at the top. Each account has its own
email, password and master PIN. A child with no linked parent can use every
feature except Social. Linking works from either side with a unique code, link
or QR, and the app only shows them; sending them is up to the user.

**Decided by the user:**
- **Shape:** a child belongs to one family. A family has at most 2 parents and
  any number of children.
- **Codes:** one permanent code per account, which its owner can regenerate
  (the old code stops working at once). A parent can unlink a child that has
  its own login. The child keeps its data and is unlinked again, so Social
  locks.
- **PINs:** the parent PIN opens parent pages, as before. The child PIN, now
  set at child signup, locks the child's profile on a shared device. A child
  account never opens parent pages.
- **Old flow removed:** a parent can no longer create a child profile without a
  login. Children sign up themselves and get linked. Existing child profiles
  without a login keep working in their family ("Hesabsız profil").

**Backend.** The contracts are in `backend/README.md`: "Child accounts and
linking (identity)", "Child account tokens and the Social gate (family)", and
"Exam module" → "Who acts for a child".
- **Tokens:** `auth.IssueChild` / `auth.ChildID` issue a child token: sub = the
  child id, a `childId` claim, and **no familyId**. A child's family changes
  when it is linked, so every service reads it from the database on each
  request. `auth.FamilyID` is false for a child token, so parent-only
  endpoints refuse it with no extra code.
- **Identity:** migration `identity/0003_child_accounts.sql` (applied to Neon
  on 2026-12-21) adds:
  - `children.email`, `password_hash`, `invite_code`;
  - `parents.invite_code`;
  - `families.retired_at`, `merged_into`;
  - a `child_id` on `password_reset_tokens`.
- **Identity endpoints:**
  - `child/signup` and `child/login`;
  - `/me` for both kinds;
  - `invite`, `invite/regenerate`, the `invite/{code}` preview, `link`, and
    `.../children/{id}/unlink`.
  - `forgot-password` takes `kind`.
  - The old add-child POST is gone (405).
- **Codes and emails:**
  - Codes are `XXXX-XXXX` from an alphabet without 0/O/1/I/L.
  - The link is `{FRONTEND_BASE_URL}/qosul/CODE`, and the QR encodes it.
  - An email is unique across parents and children, case-insensitive. Both
    signups take an advisory lock on the email.
- **Link rules:**
  - A child with no parent moves into the parent's family.
  - A lone parent (no children) joins a child's one-parent family as the
    second parent.
  - Otherwise 409, with `already_linked`, `family_full`, `both_have_families`
    or `wrong_code_kind`.
  - Both families are locked, in id order. Two parents linking at once still
    end with 2 parents.
  - An emptied family is retired (soft-deleted, `merged_into` set).
  - Only the person's own row and their `guide_progress` move. Everything else
    is keyed by `child_id`. A parent's custom habits (`habit_tasks.family_id`)
    stay with the family.
- **Parent token refresh:** parent `/me`, link and unlink responses carry a
  fresh `token`, because a parent who moves gets a new familyId. The frontend
  stores it.
- **Rate limit:** preview and link share 20 per 10 min per account and 60 per
  10 min per IP, then 429.
- **Unlinked child:** a profile change applies at once, since there is no
  parent to approve it.
- **Family, exam, chat, lesson:** every child-scoped route accepts the child's
  own token (any other childId gets 403). Parent-only routes refuse it:
  allowance, reward approvals, custom habits, exam authoring, teacher routes.
  An unlinked child's reward redemption just stays pending.
- **Social gate:** every `/api/social` call by or for a child with no parent
  gets 403 `{"error":"Sosial bölməyə daxil olmaq üçün valideynini əlavə et.","code":"parent_required"}`.
  It is checked on each request, so linking opens Social at once.
- **Joining a class:** a child token can join with `POST /api/classes/join
  {code}` alone. New cross-service read: family reads `parents`.

**Frontend:**
- **Auth pages:** `components/AccountKindSwitch.tsx` puts the switch on
  `/giris`, `/qeydiyyat` and `/sifre-unutdum`. `?kind=` and `?next=` are
  carried between them. From an invite link (`next=/qosul/…`) neither kind is
  preselected (`lib/authNext.ts`).
- **Store:** persist v9 adds `childAccount` and `familyParents`; the migrate
  step keeps v8 parent sessions. `useFamilySession()` / `getFamilySession()`
  give every child page the right token for either account kind.
  `FamilySessionSync` refreshes `/me` on load and on focus.
- **Guards:** a child account is sent from every parent route to
  `/ana-sehife`. `/tənzimləmələr` shows a child only its own sections
  (Valideynlərim, code, profile, PIN, theme, sign out).
- **Linking:** `components/InviteCard.tsx` has the code, copy, share, QR and
  regenerate (with a ConfirmDialog), plus entering or scanning the other
  side's code, a preview, and link.
  - `/usaq-elave-et` is now this link page. A parent with no children lands
    there.
  - Parent Settings has an "Ailə üzvləri" card with badges and unlink.
  - `/qosul/:code` (`JoinByCodePage`) shows a preview and a confirm, and sends
    a logged-out visitor through login or signup and back.
- **Unlinked child:** Social is locked in the nav, `/sosial` shows
  `AddParentCard`, and the home page has a prompt card. The guide tour's
  social step is skipped (`requires: "socialOpen"`).
- **Other pages:**
  - `/imtahanlar` has "Sinfə qoşul" for a child account.
  - The İmtahan paneli skips the child picker for a child account, and its
    exit button now says «Paneldən çıx».
  - `/daxil-ol` treats a child account as signed in.

**Verified** by `simart-test` against its own backend on other ports and Neon,
with throwaway data deleted afterwards (0 left):
- **Automated:** `go test ./internal/...`, the build and lint.
- **API:**
  - signup and login validation, and the case-insensitive cross-kind email
    409, including 4 parallel signups;
  - `/me`, codes and regeneration;
  - every link rule, unlink and the token refresh;
  - the 429;
  - parent-only 403s, and 403 for another child's id in all five services;
  - the Social gate before linking, after linking and after unlinking;
  - an unlinked child using habits, games, redeem (pending), wallet, videos,
    exams with class join, chat and lessons;
  - the parent seeing the child's data after linking;
  - a child's password reset (with a token inserted into the database).
- **Browser,** at desktop and 375px, in the default and illustrated themes:
  - both signups and logins, and the switch's keyboard use;
  - InviteCard, and linking from both sides and through `/qosul` (logged in
    and out);
  - Social opening on focus without a reload, and Settings unlink;
  - a child bounced from parent pages;
  - `/daxil-ol` and the İmtahan paneli for a child;
  - the family gate with 2 children, the v8 → v9 store upgrade, and the guide
    tour.

The fixes from that test (no preselected kind on invite links, the preview
wording, the theme button covering «Skan et», the exam panel's exit label, and
Azerbaijani error texts) were retested, and passed.
Two more rounds followed, each retested and passed:
- **The link preview now depends on who is linking.** For a child the text
  differs by how many parents it has:
  - none: «…sən onun ailəsinə qoşulacaqsan…»;
  - one: «X ailənə ikinci valideyn kimi qoşulacaq»;
  - two: «Sənin ailəndə artıq iki valideyn var.», with «Bağla» disabled.
  `linkOutcomeText` and `useLinkContext` hold this logic, and `linkErrorText`
  gives each 409 its own child and parent wording.
- **«sən» for child screens, «siz» for parent screens.** Screens shown before
  the account kind is picked are neutral.
- **Keyboard:** the switch works with nothing picked.
- **Forgot password from an invite link** keeps `next` and asks which account
  kind first.

**Small known gaps:**
- The `/qosul` preview doesn't know when the code's owner is already in your
  family. It describes a new link until the server answers «artıq bağlıdır».
- A linked child's PIN hint mentions siblings even when there are none.

**Not verified:**
- admin endpoints and the admin directory with child accounts (no admin
  password);
- real email delivery, since Resend rejects `example.com`;
- a real clipboard and a camera scan of the QR;
- Safari and Firefox, real phones, two machines.

**Deploy:** the schema is already on Neon. Deploy the backend and frontend
together. The new backend refuses the old add-child call, and the new
frontend needs the new endpoints.

**Left as found (older than this change):**
- the Social feed shows pending posts from every family (no approval filter in
  `social.go`), and a post left pending by a child who is later unlinked can't
  be approved;
- the home page shows sample "4 / 7" and "7 gün" stats to new child accounts;
- the leaderboard still ranks an unlinked child by XP;
- some identity texts are still English (signup and change-pin PIN errors,
  "Incorrect current PIN.", the profile-change 409, and the platform's
  "Invalid JSON body.");
- the admin accounts page shows child accounts with a login like any other
  child.

**Follow-ups the same day:**
- **City/region dropdown.** The user asked: "in seher/region part add
  dropdown and add all the regions".
  - **Data:** `src/data/regions.json` (via `lib/regions.ts`). It has 11
    cities, 59 rayons written as "X rayonu", and Naxçıvan MR (the city plus 7
    rayons), in Azerbaijani alphabetical order, checked against ISO 3166-2:AZ.
  - **Şuşa** is listed both as a city and as a rayon.
  - **Unknown values:** a stored value not in the list shows under «Hazırkı
    dəyər».
  - **Where:** child signup and the admin child edit.
- **Auth-page art panels.** The user asked for the child mockup, then "this
  one for the family", then "add animation like this"
  (`SIMART-switch.html`), and finally "for mobile part you can disable these
  banners".
  - **Desktop (`lg` and up):** `/giris`, `/qeydiyyat` and `/sifre-unutdum`
    show the user's art: `assets/auth/child-reading.webp` for «Uşaq» and
    `family-reading.webp` for «Valideyn» and for no kind picked. Each kind
    has its own greeting: «sən» for the child, «siz» for the parent, neutral
    when nothing is picked. The signup child greeting uses the first name on
    one line and shrinks to fit (70% floor, then an ellipsis).
  - **How it's built:** `AuthLayout`'s `artPanel` prop, with copy in
    `familyAuth.json` (`childPanel`/`familyPanel`).
  - **Placement:** the art is bottom-anchored and capped so the heads stay at
    least 24px below the subtitle. The subtitle always reserves 2 lines, and
    the box is rounded to whole pixels, so switching never moves or rescales
    the art. The form column is top-aligned there, so the switch stays under
    the pointer.
  - **The switch reveal** (`authArtReveal.ts`) follows the user's reference.
    The family image appears through a radial CSS mask that grows from the
    book (1150 ms, smoothstep, reversible mid-way). A canvas draws only the
    gold ring and sparkles. There's no rAF loop when idle, and the swap is
    instant under reduced motion.
  - **Bug fixed:** the user saw the art "zoom, then animate" on a MacBook.
    The art box moved when the subtitle wrapped, and a lower-resolution
    canvas copy took over from the real image. Both causes are fixed.
  - **Below `lg`:** only a slim logo row, with no art, no canvas and no image
    downloads.
  - **Other pages:** reset password, `/usaq-elave-et` and `/qosul` keep the
    old purple panel.
  - **Not verified:** real Safari, Firefox and Retina hardware, and frame
    times of the final mask version (the test pane was throttled).
  - **Looks empty:** tall, narrow screens (1024×1440) show a lot of plain sky
    above the family art.
- **Guide after linking:** a device that didn't make the link kept the old
  familyId until `/me` refreshed it, so guide calls got 403/404. Now
  `GuideTour` re-reads `/me` on a 403/404 and retries for the new family.

## Child's school (2026-12-21)

User's request: "add all the schools and add other option when other selected
there should be input field to enter the school for children".

**Decided by the user:**
- **List:** compiled from official sources.
- **Signup field:** filtered by the picked region, and optional.
- **Where:** shown and editable in the child profile and parent Settings,
  editable on the admin accounts page, and shown to teachers.

**Data:** `src/data/schools.json` holds 4,291 schools under the same 78 keys
as `regions.json`.
- **Sources:** the edu.gov.az lists, the 12 regional education offices'
  lists, the Bakı school sites, and for Naxçıvan the 2024 polling-station
  list (its ministry site was down). The sources and gaps are in the leader's
  notes, `schools-contract.md`.
- **Cleanup:** only obvious spacing and typo fixes; nothing was invented.
- **Gaps:**
  - no private schools;
  - small Naxçıvan primary schools are probably missing;
  - 15 Bakı numbers are missing;
  - Abşeron and Sumqayıt look low;
  - 165 names are cut short in the source (mostly Goranboy and Balakən).
  
  «Digər» plus free text covers anything missing.
- **Loading:** `lib/schools.ts` loads the list lazily, as its own 39 kB gzip
  chunk, only when the field shows.

**Backend:**
- **identity:** migration `0004_child_school.sql` (applied to Neon on
  2026-12-21) adds `children.school` and the request columns
  `school_change`/`new_school`.
  - Signup takes `school`, and `childDTO.school` is returned everywhere.
  - Profile-change requests take `newSchool?`: a missing key keeps the
    school, `null` or `""` clears it. Requests carry
    `currentSchool`/`newSchool`/`changesSchool`.
  - The admin PATCH child takes `school?`.
  - Max 200 characters, with an Azerbaijani 400.
- **exam:** `school` appears on the class roster, results rows, grading items
  and the author's attempt view; the child's own view doesn't have it.
- **Contracts:** "Child's school (identity)" and "Exam module → Students'
  school" in `backend/README.md`.
- **Deploy:** exam's queries need the identity migration to have run first.
  `cmd/all` runs it at start-up.

**Frontend:**
- **`components/SchoolField.tsx`:** after the user's follow-up ("dont make
  it dependant from city"), the field no longer depends on the city.
  - It always shows every school, grouped by region, with «Seçilməyib» first
    and «Digər» last; «Digər» opens «Məktəbin adı».
  - A city change never resets the school.
  - A saved name that isn't in the list opens as «Digər».
  - The list loads on idle or within 2 s; until then the saved value shows.
- **`ui/Select.tsx`:** gained optional search (`searchable`).
  - **Matching:** it ignores diacritics and matches group names and
    `keywords` too («Naxçıvan MR» on the MR rayons).
  - **Ranking:** label matches beat group matches, and groups are sorted by
    best match, then by match count.
  - **Virtualized:** every one of the 4,291 schools can be reached by
    scrolling.
  - **Keyboard:** typing «diger»/«secilmeyib» highlights the sticky entry.
  - The city/region select uses it too (signup and the admin edit).
- **Where it's used:**
  - signup;
  - Settings «Profilim» (via approval, applied at once when unlinked). Its
    drafts follow the props until edited, so an approved change shows on
    reload;
  - the parent's request card;
  - FamilyPage, ChildProfilePage and the «Ailə Profili» card;
  - the admin accounts edit;
  - the teacher's class roster, ResultsModal and GradingQueue.

**Verified** by `simart-test` with throwaway data, deleted (0 left):
- **API:** the contract and the teacher views, using a throwaway teacher DB
  row.
- **Browser:** signup search and «Digər», the unlinked and linked changes,
  375px layouts, and the lazy chunk.

**Not verified:**
- a real admin save (no admin password);
- Safari, Firefox and real phones.

## No avatar, exam-panel login, new auth art (2026-12-21)

**«Heç biri» avatar.** The user wanted an option to choose no avatar in the
child avatar grid.
- **Backend (identity):** child signup's `avatarEmoji` and profile-change
  `newAvatarEmoji` may be ""/null/missing, stored as "" (no migration).
  - A profile change must send the current avatar to keep it.
  - A blank name gets 400 «Ad tələb olunur.».
  - Contract: "No avatar (2026-12-21)" in `backend/README.md`.
- **Frontend:**
  - a «Heç biri» tile first in the signup and Settings «Profilim» grids (🐰
    stays the default);
  - `ui/AvatarGlyph.tsx` draws the child's initials on a tinted circle when
    the avatar is "". `ThemeAvatar`, `ChildAvatar` (chat/lesson) and every
    other avatar spot use it;
  - `avatarLabel()` keeps select labels free of a leading space.
- **Verified** by `simart-test` with a throwaway teacher row:
  - the API;
  - signup and Settings, linked and unlinked;
  - fallbacks in both themes at 375 and desktop, including social, chat,
    lessons and parent pages;
  - no regression for children with an avatar.

**Auth banner follow-ups:**
- **New child art:** the boy on a stack of books
  (`assets/auth/child-reading.webp`). The reveal now grows from his book
  (690, 850) in both directions, and the head constant is 0.278.
- **Text animation:** the banner text animates on a kind switch, at the
  user's request, then made slower: out 290 ms; in 520 ms after a 120 ms
  delay, with the subtitle 100 ms behind. It uses lift, blur and fade, the
  leaving text is `aria-hidden`, and reduced motion is opacity only.

**İmtahan paneli is for children only.** The user wanted: "in that page
login should be avaliable for children only … registration also".
- **The entry pages:** login, signup and forgot password with
  `next=/imtahan-paneli` show the exam art (`assets/auth/exam-child.webp`)
  and the `examPanel` copy.
- **Child only:** the kind is locked to child (`authNext.ts`), and the switch
  is replaced by `ChildOnlyBadge`. A parent's credentials fail there.
- **A parent session on `/imtahan-paneli`:** it gets a card «İmtahan paneli
  yalnız uşaq hesabları üçündür.», which offers to sign out and log in as a
  child. The parent's child picker and PIN step are gone, and
  `PanelExamRoute` admits child accounts only.
- **Not changed:** the `/daxil-ol` card text («SİMART imtahanları — tam
  ekranda»), which is the public agent's.

**Exam text wrapping:** long unbroken words in exam and quiz text now wrap
with `[overflow-wrap:anywhere]`. That covers questions, options, open
answers, feedback and nicknames, in GradingQueue, AttemptReview, QuizHost,
QuizPlayPage and ExamTakePage. Ranking nicknames truncate.

**Verified** by `simart-test`:
- the art gaps at 12 sizes;
- first and last frames identical to the resting images;
- the exam-panel flows, including a parent refused and the parent card;
- the Select fixes.

**Not verified:** Safari, Firefox and real phones, admin pages (no
password), and a full exam run in the panel.

## Sign out from the family gate (2026-12-22)

User's request: the profile picker (`/aile-qapisi`) had no way to log out.
`FamilyGatePage.tsx` now has an outline «Çıxış» button under the profile
list. It opens a `ConfirmDialog` («Hesabdan çıxılsın?», no PIN), then
navigates to `/giris` (replace) and calls `resetAll()`. A child account never
reaches this page, so it still signs out from Settings.
- **Verified** by `simart-test` with a real local parent and a linked child
  account (throwaway, deleted, 0 left): cancel/Escape, keyboard and focus
  trap, both PIN panels open, 375px and desktop, both themes, the reset store,
  and redirects after sign-out.
- **Notes:** the confirm button is purple (as in Settings), not red; on a
  phone the button sits between the list and an open PIN keypad. Sign-out is
  local only: the JWT stays valid until it expires.

## The family gate is gone (2026-12-22)

User's request: "we don't need account switch window … each account will have
its own email and pass login … parents can access data of their children from
dropdown from main dashboard". This replaces the gate sign-out button added
earlier the same day.

**Decided by the user:** no parent PIN anywhere, and a parent session sees
only parent pages. Child-side pages are for child accounts only, so a child
profile without its own login («Hesabsız profil») can only be viewed.

- **Entry:**
  - a parent with children lands on `/analitika`;
  - a parent with none lands on `/usaq-elave-et`;
  - a child account lands on `/ana-sehife`.
  `lib/appEntry.ts`, LoginPage, JoinByCodePage and AddChildPage all follow
  this. `/aile-qapisi` now renders `RootRedirect`, and `FamilyGatePage.tsx`
  was deleted.
- **Guards** (`routes/Guards.tsx`):
  - `RequireChildAccount` covers the child pages; a parent is sent to
    `/analitika`.
  - `RequireParentAuth` has no PIN check; `RequireParentAccount` was removed.
  - `RequireFamily` (both kinds) covers `/tənzimləmələr` and `/sosial`.
    Parents moderate there, and can't post.
- **Store:** `authedAsParent` is removed, and `useIsParentSession()` replaces
  it. Persist moved to v10, whose migrate drops only that field. `tryPin`,
  `verifyPinAsync`, `verifyChildPinAsync` and `logoutParent` are gone.
- **Navigation:**
  - The child pages are `childOnly` in `sidebarNav.json`.
  - A parent has its own bottom bar: Analitika, Ailə, Mesajlar, Sosial and
    Daha.
  - `ChildSwitcher` («Baxılan uşaq», no PIN) is in the sidebar, and in the
    dashboard card when there are 2+ children.
- **Custom habit creation** moved from `/vərdişlər` to Settings → Uşaqlar
  (`components/habits/NewHabitCard.tsx`).
- **Sign-out:** «Çıxış» in Settings and in the dashboard topbar, with a
  ConfirmDialog, goes to `/giris` and runs `resetAll()`.
- **Parent guide tour:** version 2, without the PIN steps.

**Verified** by `simart-test` with a real local backend and throwaway
accounts (3 parents, 5 children, all deleted; 0 left):
- logins and landing pages;
- redirects for every child page and every parent page;
- dropdown switching against real data;
- a custom habit made in Settings and used by the child;
- `/qosul` linking, logged in and out;
- the v9 → v10 upgrade;
- both sign-outs and both tours;
- 375px, both themes, and no console errors.

**Open:**
- **Logged-out visits:** `/aile-qapisi` shows the landing page, like any
  unknown path.
- **Social as a parent:** likes and comments act as the selected child
  (older behaviour).
- **Two «Aktiv uşaq» comboboxes** on the dashboard confuse screen readers.

## PIN screens removed, custom habits list (2026-12-22)

User's request, right after the gate removal: remove the PIN screens that no
longer did anything, and let a parent see and remove the family's custom
habits.

- **Optional PIN (identity):** both signups accept a missing or `""` `pin`.
  Any other value must be 4 digits. Migration
  `identity/0005_parent_pin_optional.sql` drops NOT NULL on
  `parents.pin_hash`; it was applied to Neon on 2026-12-22 by a local run.
  The PIN endpoints stay, handle a null PIN, and answer in Azerbaijani. No
  frontend caller is left. Contract: "Optional PIN (2026-12-22)" in
  `backend/README.md`.
- **Frontend PIN removal:**
  - the PIN field is gone from both signups;
  - the Master PIN, child PINs and the child's own PIN cards are gone from
    Settings, and the parent's last section is «Çıxış və sıfırlama»;
  - `PinPad.tsx` was deleted;
  - `pin`, `setPin`, `changePinAsync`, `setChildPinAsync` and
    `ChildProfile.hasPin` were removed. Persist is now **v11**, whose migrate
    drops `pin` and `hasPin` and keeps the session;
  - the PIN functions were removed from `identityService`.
- **Custom habits (family):**
  - `GET /api/habits/families/{familyId}/tasks` and
    `DELETE .../tasks/{taskId}`, both parent only;
  - delete is a soft delete. The habit disappears from the child's
    categories, completions and progress, past XP stays, and the slot in the
    5-habit limit is freed;
  - un-completing a deleted habit gets 404, so paid XP can't be taken back;
  - the custom-habit POST errors are Azerbaijani now.
  Contract: "Family custom habits: list and remove (family)" in
  `backend/README.md`.
- **Frontend habits:** `components/habits/FamilyHabitsCard.tsx` in Settings
  → Uşaqlar shows:
  - each habit's title, category, XP, note and «Kimə: …», with «N / 5»;
  - delete with a ConfirmDialog, after which focus moves to a neighbouring
    row;
  - empty, loading and error states.
  `NewHabitCard`'s limit follows the list. Long words in habit titles and
  notes now wrap on `/vərdişlər`.
- **Verified** by `simart-test` in two rounds against a local backend and
  Neon, with throwaway data deleted (0 left):
  - the API: signups with and without a PIN, the PIN endpoints, and list and
    delete with every status code;
  - the v10 → v11 upgrade for a parent and a child;
  - both signups through the UI;
  - Settings for a parent and a child;
  - the habit card by mouse and keyboard, including the 404 path, the limit
    and the error state;
  - the child's view before and after a delete;
  - 375px, both themes, and no PIN text anywhere.
- **Not verified:** Safari, Firefox, real phones, and admin views of
  accounts without a PIN.
- **Deployed 2026-12-22:** commit `b4f7cac` is on Render (`/readyz` all ok,
  the new habit-list route answers 401 without a token) and Netlify
  (`/giris` 200, the bundle has the new code). No live signup was made.
- **Leftovers:**
  - the backend PIN endpoints and `hasPin` in responses are unused;
  - the 5-habit limit isn't locked, so two parallel creates could make 6.

## Home button on auth pages, no «Oyun oyna» (2026-12-22)

User's request: the login page had no way back to the public site, and
«Oyun oyna» should go from the public site.
- **`components/HomeLink.tsx`:**
  - `HomeLink` is an «Ana səhifə» pill (house icon that becomes a back arrow
    on hover; plain swap under reduced motion);
  - `HomeLogoLink` makes the bare logo a link to `/`.
- **Where:** in `AuthLayout` the pill is at the top-left of the form column
  from `lg` up, and at the right end of the logo row below that. On the
  admin, partner and teacher logins it is fixed at the top-left.
- **Public header:** the `btn-play` link to simart-game.netlify.app was
  removed from `siteHeader()`, along with its CSS.
- **Verified** by `simart-test` on every auth and staff login page at 375,
  1024, 1280×600 and 1440×900:
  - no overlaps, and the kind switch and art reveal are unchanged;
  - keyboard, hover and clicks;
  - a logged-in parent stays logged in after going home;
  - the header on `/`, `/haqqinda` and `/elaqe`.
- **Note:** the logo and the pill share the name «Ana səhifəyə qayıt». On
  `/qosul` the error button with the same name goes to the app, not to `/`.

## Teacher signup and approval (2026-12-22)

User's request: a teacher register page and a teacher login page, with the
user's own illustration as the left banner. **Decided by the user:** anyone
can sign up as a teacher, but the account can't log in until the admin
approves it.

- **Backend (identity):** contract in "Teacher signup and approval
  (identity)" in `backend/README.md`.
  - Migration `identity/0006_teacher_status.sql` adds `teachers.status`
    (`pending`/`active`/`rejected`, default `active`), `school`,
    `reviewed_at` and `reviewed_by`. It was applied to Neon on 2026-12-22 by
    a local start.
  - `POST /api/teachers/signup {fullName, email, password, school?}` gives
    201 `{status:"pending"}` with no token. The password needs 8+
    characters, the teacher rule. The email is unique among teachers only.
    There are 10 signups per IP per hour, counted in memory.
  - Login checks the password first. A wrong password is always the plain
    401. A pending account gets 403 `pending_approval`, a rejected one 403
    `rejected`.
  - Admin: the teacher list has `status`, `school`, `createdAt` and
    `reviewedAt`, and a `?status=` filter. `POST
    /api/admin/teachers/{id}/approve` works from pending or rejected, and
    `.../reject` from pending only. Admin-created teachers are active at
    once.
  - Deactivation (`is_deleted`) is a separate switch on top of the status.
- **Frontend:**
  - `/muellim/qeydiyyat` (`TeacherSignupPage.tsx`, with `SchoolField` for
    the school) and `/muellim/giris` now use `AuthLayout` with the art
    `assets/auth/teacher-class.webp` (art kind `'teacher'`, no reveal). Copy
    is in `data/teacherAuth.json`.
  - Pending and rejected logins show notices, not red errors. There is no
    teacher password reset: «Şifrəni unutmusunuz? Admin ilə əlaqə
    saxlayın.» links to `/elaqe`.
  - `/admin/teachers` has the tabs «Gözləyənlər (N)», «Aktiv», «Rədd
    edilənlər» and «Deaktiv edilmiş», status badges, «Təsdiqlə», and «Rədd
    et» behind a ConfirmDialog.
  - `/daxil-ol`: the teacher card has «Hesabınız yoxdur? Qeydiyyatdan
    keçin», hidden for a signed-in teacher.
  - Shared fixes: `Field` keeps a caller's own `aria-invalid`, and
    `ConfirmDialog` text wraps long words.
- **Verified** by `simart-test` with throwaway teachers (0 left):
  - every signup and login status, including the 429 and the 401 for a
    wrong password in every state;
  - the admin routes' 401/403;
  - the pages at 375, 1024×640 and 1440;
  - the other logins' art unchanged;
  - the `/daxil-ol` link;
  - the admin page with a mocked API.
- **Not verified:** a real admin approve or reject, since there is no admin
  password here and minting an admin token was refused. Also not verified:
  Safari, Firefox and real phones.
- **Not built:**
  - emails on approval or rejection;
  - a notice to the admin when someone signs up.
  (A teacher password reset was added the same day; see below.)
- **Deployed 2026-12-22:** commit `a41484b` is on Render (`/readyz` all ok;
  the signup route answers 400 to an empty body, and approve gives 401
  without a token) and on Netlify (the teacher pages give 200, and the bundle
  has the new code and art). No live signup was made.
- **Leftovers:**
  - the `/daxil-ol` link is a 21px touch target;
  - the teacher pages' tab title is «SİMART · Ailə Hesabı»;
  - a teacher token stays valid after deactivation, as before.

## Teacher and partner password reset, partner signup (2026-12-22)

User's requests: "add teacher password reset with email", then, with a new
banner (a potter handing a glowing voucher to a mother and boy), "make it for
partner page login and sign up please also forgot pass logic as well".
**Decided by the user:** partner signup needs admin approval, like teachers.
Signup asks for the business name, phone and business type (no contact
person).

- **Backend (identity):** contracts are in `backend/README.md`: "Teacher
  password reset (identity)", "Partner signup, approval and password reset
  (identity)" and "Forgot-password rate limit (identity)".
  - **Migrations:** `0007_teacher_password_reset.sql` and
    `0008_partner_signup.sql` were applied to Neon on 2026-12-22 by a local
    start.
    - 0007 adds `password_reset_tokens.teacher_id`.
    - 0008 adds `partner_id` there, with the owner check
      `num_nonnulls(parent_id, child_id, teacher_id, partner_id) = 1`.
    - 0008 also adds `partners.status` (default `active`, so the six demo
      partners stay active), `phone`, `business_type`, `reviewed_at` and
      `reviewed_by`.
  - **Forgot and reset:** `forgot-password` takes `kind: teacher|partner`.
    - It sends for any non-deactivated account, whatever its status; login
      still checks the status.
    - Links are `/sifre-sifirla?token=…&kind=teacher|partner`.
    - Teacher and partner tokens need 8+ characters; parents and children
      still need 6.
    - Emails are in Azerbaijani, «siz».
  - **Rate limit:** forgot-password now has one for every kind: 5 per email
    and 20 per IP per hour, then 429. The counts are in memory.
  - **Partner signup:** `POST /api/partners/signup {businessName, email,
    password, phone, businessType}` → 201 pending.
    - Business type slugs: `bookstore`, `cafe`, `bank`, `toy_store`,
      `education`, `entertainment`, `other`.
    - The email must be unique among partners in any case. There is no
      unique index; an advisory lock is used instead.
    - 10 signups per IP per hour.
  - **Partner login** works like the teacher one: the password is checked
    first, then 403 `pending_approval` or `rejected`. The email is matched
    case-insensitively.
  - **Admin:** `GET /api/admin/partners[?status=]` and `POST
    /api/admin/partners/{id}/approve|reject`. Partners have no deactivation.
- **Gateway:** routes `/api/partners/signup` (exact) and `/api/admin/partners`
  to identity.
- **Frontend:**
  - **New pages:** `/muellim/sifre-unutdum`, `/partners/qeydiyyat` and
    `/partners/sifre-unutdum`. The two forgot pages share
    `components/StaffForgotPassword.tsx`.
  - **Partner login:** `/partners/login` now uses `AuthLayout` with the art
    `assets/auth/partner-shop.webp` (art kind `'partner'`). Copy is in
    `data/partnerAuth.json`.
  - **Reset page:** `ResetPasswordPage` has teacher and partner variants
    (`RESET_VARIANTS`). Families see it exactly as before.
  - **Admin:** `/admin/partners` («Partnyorlar» in the admin sidebar) has the
    tabs Gözləyənlər / Aktiv / Rədd edilənlər, with approve and reject.
  - **`/daxil-ol`:** partner and teacher signup links were added, then
    removed the same day at the user's request («remove them»). The signup
    pages are reached only from the teacher and partner login pages.
  - **Shared changes:** `Select` takes `aria-invalid` and `aria-describedby`.
    The family forgot page shows its own 429 text («sən» for a child).
- **Verified** by `simart-test` against a local backend, with throwaway rows
  deleted (0 left; the six demo partners' fingerprint was unchanged):
  - partner signup, including every 400, 409 in any case, a parallel race
    and 429;
  - partner login in every status, and the demo partner login;
  - forgot-password kinds and both rate limits;
  - reset with inserted teacher, partner and parent tokens, then login with
    the new password;
  - the owner check;
  - the admin routes' 401/403;
  - every page at 1440, 1024×640 and 375, and the art gaps;
  - `/admin/partners` with a mocked API.
  
  Four small UI findings were fixed after that and checked with mocks: the
  admin 401 text, the child's 429 wording, focus on the invalid-link screen,
  and the business type's invalid state.
- **Not verified:**
  - real email delivery (the local Resend sandbox rejects other addresses);
  - real admin approve and reject (no admin password here);
  - a deactivated teacher's reset;
  - Safari, Firefox and real phones.
- **Deployed 2026-12-22:** commit `f987664` is on Render (`/readyz` all ok;
  `/api/admin/partners` gives 401 without a token, partner signup answers
  400 to an empty body, and the forgot-password kind error lists partner)
  and on Netlify (the new pages give 200, and the bundle has the new code).
  No live signup or reset was made.
- **Known:**
  - When Resend fails, forgot-password answers 500 for a real account but 204
    for an unknown one, which tells someone that an account exists. This was
    already true for parents. With a working sender it is always 204.
  - Partner login with a blank field gets an English 400; the page checks
    for blank fields before sending.

## The exam expiry check lets the database sleep (2026-12-22)

User's request: "make the exam check not to wake up db". The aim is that Neon
can scale to zero (after 5 minutes with no queries) once the backend is
always on.

- **Exam (`internal/exam/expiry.go`):** the 2-minute ticker is gone.
  - A scheduler keeps the earliest in-progress deadline in memory and sleeps
    until deadline + 35 s.
  - Then it hands in expired attempts from their saved answers and reads the
    next deadline (`nextDeadlineSQL`).
  - With nothing timed open, it runs no timer and no query.
  - `startAttempt` calls `noteDeadline`, which wakes it early for an earlier
    deadline.
  - At start-up it sweeps once, then once more 5 minutes later (for a deploy
    overlap).
  - Sweeps are at least 1 minute apart.
- **DB pool (`internal/platform/db`):**
  - `MaxConnIdleTime` is 4 minutes, so idle connections close before Neon
    cuts them.
  - `MinConns` and `MinIdleConns` are explicitly 0.
  - Neon counts queries as activity, not open idle connections.
- **Nothing else** queries the database on a timer while idle: `/healthz`,
  `/readyz` and the quiz and lesson janitors are memory-only. The lesson
  janitor writes only when a live lesson is abandoned.
- **Verified** by `simart-test` with a local backend and throwaway data (0
  left):
  - `nextDeadlineSQL` on Postgres (9 cases, with shadow tables in a
    rolled-back transaction);
  - 1-minute and 3-minute exams handed in at deadline + ~35 s with no request
    from the child, including an earlier deadline that arrived while the
    scheduler was sleeping;
  - an attempt that expired while the backend was stopped, handed in at
    start-up;
  - a query trace showing 7+ minutes with no queries and no new connections
    while idle;
  - the on-request hand-ins still working.
- **Known:**
  - A deadline that falls right after another can be handed in up to about a
    minute later, because of the 1-minute gap between sweeps.
  - An attempt that keeps failing to hand in brings back a query every minute.
- **Deployed 2026-12-22:** commit `217accc` was pushed to `main`; Render
  redeployed it and `/readyz` shows all 8 services ok. That the new build is
  the one serving was not checked from outside, since this change has no
  visible API.
- **Not verified:** that Neon actually suspends in production. Watch the
  compute state in the Neon console after about 5 idle minutes.

## Email in production: simart.az domain and Resend (2026-12-22)

User's request: make password-reset email work on the live site.

- **Domain:** `simart.az` (registrar online.az) moved to a new Cloudflare
  account the user owns (nameservers `gloria`/`terry.ns.cloudflare.com`).
  Its old Cloudflare account was unknown to the team.
- **Kept as it was:** the existing Hetzner mailboxes (webmail at
  `webmail.your-server.de`). `mail.simart.az` A record, MX, the
  IMAP/POP3/SMTP SRV records, SPF, both DMARC records and the Brevo records
  were copied over, all «DNS only». Never proxy `mail` or the Brevo records.
- **Removed:** the old 2023 website's records. `simart.az` and `www` serve
  nothing for now (user's choice); pointing them at the app later also needs
  the backend's CORS origins and `FRONTEND_BASE_URL` changed.
- **Resend:** domain `mail.simart.az`, region Ireland, verified. Its DKIM TXT
  `resend._domainkey.mail` and CNAMEs `rsend.mail`/`send.mail` (DNS only)
  are in Cloudflare. Receiving isn't set up.
- **Render `simart-gateway`:** `RESEND_API_KEY` (a sending-only key named
  «Simart Render»), `RESEND_FROM_ADDRESS` = `SİMART <noreply@mail.simart.az>`,
  `FRONTEND_BASE_URL` = `https://simart.az` (was the simarttest address until
  the move below). If `FRONTEND_BASE_URL` is missing, reset links point at
  localhost.
- **Verified live:** a parent reset request from the live site was delivered
  from `noreply@mail.simart.az`, with a link to the live site, and the user
  received it. Not checked: the child, teacher and partner kinds live (same
  sender and code path).

## Frontend on simart.az, with a test site (2026-12-22)

User's request: move the frontend to a new Netlify account with the custom
domain, then add a test environment («test.simart.az»; the `test` branch
deploys there, then goes to production).

- **Netlify:** new team «Simart Apps's team» (free plan), connected to GitHub
  `bglyvv/simart`. Build settings live in the Netlify UI, not in a
  netlify.toml: base `frontend`, `npm run build`, publish `frontend/dist`,
  `NODE_VERSION` 24.
  - **Production:** project `simart-prod` (renamed from `simart-az`), branch `main`, public. Domains
    `simart.az` (primary) and `www.simart.az` (redirects to it). Also at
    `simart-prod.netlify.app`.
  - **Test:** project `simart-test`, branch `test`, public since 2026-12-22 (was private; it needed a
    Netlify login to the team). Domain `test.simart.az`; also at
    `simart-test.netlify.app`.
- **Cloudflare (all DNS only):** `@` CNAME `apex-loadbalancer.netlify.com`,
  `www` CNAME `simart-prod.netlify.app`, `test` CNAME
  `simart-test.netlify.app`. The mail records were not touched.
- **Backend and database:** each site has its own backend and database now;
  see "Separate prod and test backends" below. The old Render
  `simart-gateway` and the old Neon database are no longer used by either.
- **How deploys work now:** a push to `main` deploys production (Netlify
  `simart-prod` and Render `simart-prod`); a push to `test` deploys the test
  site (Netlify `simart-test` and Render `simart-test`). Manual
  `netlify deploy` is no longer used.
- **Decided by the user (2026-12-22): work happens on `test`.** The local
  checkout stays on the `test` branch, and "commit and push" means push to
  `test` only. `main` stays as it is (simart.az shows the maintenance page)
  until the user explicitly asks to release to production; only then merge
  `test` into `main`.
- **Verified:** `simart.az` served by Netlify with a valid certificate,
  `www` redirects to it, CORS allows all four origins, the new site reads the
  backend (books 200), and a reset email from `simart.az` linked to
  `https://simart.az` (the user checked it). `test.simart.az` waited on DNS
  for its certificate at the time of writing.
- **Netlify badge:** the user moved the team to the Personal plan on
  2026-12-22, and «Powered by Netlify» was turned off on both projects
  (General → Powered by Netlify badge). Checked: neither site shows it.
- **Login in front of the test site (2026-12-22):** Cloudflare Zero Trust
  (free plan, team `green-rice-76c8`) puts an Access login in front of
  `test.simart.az`.
  - The `test` DNS record is now «Proxied». Cloudflare's SSL mode is «Full»,
    so there is no redirect loop with Netlify.
  - The Access app «test» uses the One-time PIN login: Cloudflare emails a
    code. The page also shows a «Cloudflare» account button, which only lets
    in the same allowed people.
  - The reusable policy «Test site testers» allows only the listed emails.
    Add testers there (Zero Trust → Access controls → Policies).
  - `simart-test.netlify.app` redirects (301) to `test.simart.az`, through a
    host rule in `frontend/public/_redirects`, so it gets the login too.
    `test-api.simart.az` is not behind the login.
  - Checked by the user: an email-code login opened the test site.
- **Old site:** `simarttest.netlify.app` (old Netlify account) still runs the
  last manual deploy; retire it when nothing points there anymore.

## Maintenance page on simart.az (2026-12-22)

User's request: show the user's «Saytımız yenilənir!» design on simart.az for
now, on the whole site, while test.simart.az keeps the real app.

- **Switch:** the build-time env var `VITE_MAINTENANCE=1`, set **only** on the
  Netlify project `simart-prod` (Keys and secrets). To turn it off, delete the
  variable there and redeploy (Deploys → Trigger deploy); no code change.
- **Code:** `src/main.tsx` only branches: with the flag it dynamically imports
  `maintenance/mountMaintenance` (title «SİMART · Saytımız yenilənir», robots
  noindex, theme-color), otherwise `mountApp.tsx` (the old `main.tsx`). Vite
  drops the unused branch, so the maintenance build carries no app code and
  makes no API calls, and the normal build has no maintenance chunk. The app
  now loads through one extra small chunk.
- **Page:** `maintenance/MaintenancePage.tsx` + `.css`, banner
  `assets/maintenance/banner.webp` (the user's clean banner), logo
  `simart-logo-on-dark.png` (not the mock's comet version), Nunito 900. Three
  layouts: cover (16:9 and wider), picture at the bottom (narrower landscape),
  stacked (portrait and phones).
- **Verified** by `simart-test`: both builds, bundle contents, every path in
  the flag-on build, 8 sizes from 1440×900 to 375×667 (no sideways scroll, no
  text on faces, no seam), the flag-off landing, login and hash rewrite.
- **Known:** the static `index.html` is unchanged, so before JS runs the title
  is the old one, noindex is JS-only, and the Google Fonts stylesheet still
  loads; every path answers 200, not 503. At 375×667 the page scrolls 5px.
  Not checked: real phones, Safari, Firefox.

## Separate prod and test backends (2026-12-22)

User's request: a new Render account and a new Neon account, split into test
and prod. **Decided by the user:** the test database is a copy of the old
production data; the prod database starts empty, with only the admin and the
static data (habits, games, books, playlists and videos, league rewards).
Donation campaigns and the six demo partners are not seeded.

- **Neon (new account):** projects `simart-prod` and `simart-test`, both
  Postgres 18, Frankfurt (eu-central-1).
  - `simart-test` was filled with `pg_dump`/`pg_restore` from the old database
    on 2026-12-22; all 58 tables' row counts matched. Changes in the old
    database after that are not in it.
  - `simart-prod` was empty; the backend built it on first start.
  - Local connection strings are in `backend/.env` as `PROD_DATABASE_URL` and
    `TEST_DATABASE_URL` (the backend itself still reads `DATABASE_URL`). Neon
    gives `channel_binding=require`; it must be `disable` (see the Npgsql/Neon
    gotcha above).
- **Empty-database start (commit `e8844d3`):**
  - `internal/platform/baseline` holds the .NET-era schema (35 tables) and the
    `physical` habit category. It runs before every service's migrations, and
    on a database that already has `families` it is only recorded.
  - `internal/platform/seed` loads JSON-lines seed files into a table only
    when that table has no rows. Seed files: content (playlists, videos),
    family (games, rewards; donation campaigns only with
    `SEED_DEMO_CAMPAIGNS=1`) and site (books, authors, images).
  - The admin comes from `ADMIN_SEED_EMAIL`/`ADMIN_SEED_PASSWORD`.
  - Details: "Empty database: baseline and seed data" in `backend/README.md`.
  - Checked by `simart-test`: the schema matches the old database except
    `__EFMigrationsHistory`, the seed rows match, about 290 API calls gave no
    5xx, restarts don't duplicate anything, and an existing database only
    gains two `schema_migrations` rows.
- **Render (new workspace «Simart's workspace»):** two free Docker web
  services in Frankfurt, root directory `backend`, health check `/healthz`,
  `SERVICE=all`, auto-deploy on commit.
  - `simart-prod`: branch `main`, `https://api.simart.az` (also
    `simart-prod.onrender.com`). `CORS_ALLOWED_ORIGINS` =
    `https://simart.az,https://www.simart.az,https://simart-prod.netlify.app`,
    `FRONTEND_BASE_URL` = `https://simart.az`. It has the admin seed variables.
  - `simart-test`: branch `test`, `https://test-api.simart.az` (also
    `simart-test.onrender.com`). `CORS_ALLOWED_ORIGINS` =
    `https://test.simart.az,https://simart-test.netlify.app`,
    `FRONTEND_BASE_URL` = `https://test.simart.az`, sender «SİMART Test».
  - Each has its own `JWT_SIGNING_KEY` (made by Render's «Generate»), so a
    token from one doesn't work on the other. The YouTube and Resend keys are
    the same on both. The user entered every secret.
  - The free plan allows 2 custom domains in the workspace; both are used.
  - Both services are in the Render project «Simart»: `simart-prod` in its
    «Production» environment, `simart-test` in «Test». The grouping is for the
    dashboard only and changes nothing about the services.
- **Cloudflare (DNS only):** `api` CNAME `simart-prod.onrender.com`,
  `test-api` CNAME `simart-test.onrender.com`. Render issued both
  certificates.
- **Netlify:** `VITE_API_BASE_URL` is set per project (`simart-prod`:
  `https://api.simart.az`; `simart-test`: `https://test-api.simart.az`). It
  overrides `frontend/.env.production`. The test site was rebuilt and was
  seen loading books from `test-api`. Production is still the maintenance
  page and wasn't rebuilt; its next build uses `api.simart.az`.
- **Verified:** both `/readyz` all ok; prod has 1 admin, 0 families, 23
  habits, 6 games, 4 rewards, 54 videos, 5 books; test has the copied data;
  each backend's CORS allows only its own sites.
- **Checked by the user on test:** login with an existing account, and a
  reset email from «SİMART Test» linking to `https://test.simart.az`. The
  first reset failed with Resend 403 because a wrong value had been pasted as
  `RESEND_API_KEY`; the user replaced it on both services with the «Simart
  Render» key (`re_MiTLPPQs…`). A Resend 403 that isn't in Resend's own logs
  means the key isn't one of that account's keys.
- **Not verified:** the admin login on prod, and anything on prod through the
  site (it is still the maintenance page).
- **Old services deleted (2026-12-22, by the user):** the old Render
  `simart-gateway` (old account), the old Neon project (`us-west-2`, with its
  account) and the old Netlify site `simarttest.netlify.app`. Checked: the
  old backend and site answer 404 and the old database refuses connections.
  Production data from before the split survives only in the test database
  (`simart-test`, copied 2026-12-22).

## New login pictures and maintenance banner (2026-12-22)

User's request: replace the exam, child, family, partner and teacher login
pictures and the maintenance banner with the user's new artwork.
- **Login art:** all five files in `src/assets/auth/` are now 1024×1536
  (same filenames), and every spec in `AuthLayout.tsx` uses ratio 1024/1536:
  - exam headTop 0.402 (sky `#633a76`);
  - partner and teacher 0.336 (`#6c407e`, `#663d73`);
  - child and family share `READING_ART` (headTop 0.262, sky `#704386`, the
    midpoint of their two top edges).
- **Switch reveal:** `authArtReveal.ts` grows the family picture from the new
  child picture's book glow at (570, 790). On the family picture that point is
  the little boy's face.
- **Encoding:** there is no WebP encoder on the Mac (no cwebp, ffmpeg or PIL;
  `sips` can't write WebP), so the pictures were encoded in the browser with
  canvas `toBlob('image/webp')`.
- **Maintenance:** `src/assets/maintenance/banner.webp` was replaced (still
  1672×941), and a seamless `texture.webp` tile, cut from the banner's empty
  left part, is now the page background. The new banner's lighter textured
  purple left a flat band with a plain fill. The theme-color is `#5f346f`.
- **Verified** by `simart-test`:
  - every login page at 1440×900, 1280×640, 1024×640, 1024×1440 and 375×812:
    the right picture, head gaps of at least 27px, no seam, no sideways
    scroll, the form not covered;
  - the switch frame by frame at 120 fps: the box never moves, the mask grows
    from the book, the canvas is empty at rest, and reduced motion is instant;
  - the maintenance build at 7 sizes: no text on faces or the castle (about
    30px to the builder's sleeve at 1024×768), no seam, no visible tile
    repeat;
  - the normal build has no maintenance assets.
- **Known:**
  - on phones the maintenance banner cuts off the hard-hat boy's shoulder and
    the lamp (faces stay visible);
  - tall, narrow screens still show a lot of plain sky above the login art.
- **Not checked:** real phones, Safari and Firefox.

## Shared email inbox for email.simart.az (2026-12-23)

User's request: "create custom email system like email.simart.az that we can
send and receive email from that page", with our own UI. **Decided by the
user:** one shared inbox, `info@simart.az`, and only an admin login opens it.
The mailbox stays on Hetzner; we run no mail server.

- **Backend:** a ninth Go service, `mail` (`internal/mail`, `cmd/mail`, port
  8090, inside `cmd/all`), gateway prefix `/api/mail`. It reads over IMAP and
  sends over SMTP; only signatures use the database (see below). Contract: "Mail (shared
  inbox)" in `backend/README.md`.
  - **Env:** `MAIL_USERNAME`, `MAIL_PASSWORD`, set only on Render `simart-prod`.
    Hetzner's servers are the defaults. Without them, mail answers 503
    `not_configured` and the rest of the backend runs normally.
  - **The local `.env` has no mailbox login** (removed 2026-12-23 at the user's
    request; don't put it back). For tests, run `cmd/devmail` (a fake IMAP/SMTP
    server) and set every `MAIL_*` value to it.
- **Page:** `frontend/src/mail/`, `lib/mailService.ts`, `data/mail.json`. The
  same Vite project, built with `VITE_APP=mail` (wins over
  `VITE_MAINTENANCE`); neither bundle contains the other's code. Local:
  `npm run dev:mail` (port 5174), with `http://localhost:5174` in
  `CORS_ALLOWED_ORIGINS`.
  - Folders, search, unread filter, bulk actions, reply/forward, attachments
    (20 MB), draft autosave.
  - **New mail** (`useNewMailCheck.ts`, 2026-12-23, after the user had to press
    refresh): while visible, folder counts every 10 s, and the list when they
    change or every 60 s; everything at once on returning to the page. Nothing
    while hidden. «Yeni məktub gəldi» shows when the reader is scrolled down, in
    another folder or searching.
  - HTML mail is sanitised on the server and shown in a sandbox without
    scripts; remote images load only after «Şəkilləri göstər».
- **Unconfirmed sends:** code `maybe_sent` means the letter may have gone out.
  The page warns and asks before resending. The letter isn't in
  «Göndərilənlər» then, and the warning is lost on a page reload.
- **Verified** by `simart-test` in two rounds against the fake mail server:
  access for every account type, hostile HTML, sending, drafts, failures,
  1440/1024/375, and all three builds. On the real mailbox only the IMAP and
  SMTP logins, folder names and MOVE support were checked.
- **Not verified:** real delivery, a real admin login on the page, Safari,
  Firefox and real phones.
- **Live since 2026-12-23 at `https://email.simart.az`**, production only; see
  "Production staff sites" below. The user logged in there and saw the inbox.
  `simart-prod` moved to Render's paid $7 plan the same day (the free plan
  blocks the SMTP ports). The user confirmed that email works live.
- **Not built:** a record of which admin sent a letter, contacts,
  notifications.

## Email signatures and admin accounts (2026-12-23)

User's requests: "add an option to create signature for each admin. And also
one shared signature", then "add a way to add admin accounts".

- **Signatures (`mail` service, migration `mail/0001_signatures.sql`):** a
  personal one per admin id and one shared by everyone. Plain text, at most
  2,000 characters and 20 lines. Each admin picks a default (personal, shared
  or none) and whether replies get it. Only the `/api/mail/signatures*`
  endpoints query the database; without it they give 503 and mail works on.
  - The page puts the signature into the letter's text. «İmza» in the letter
    switches it, and never changes a signature the user edited.
  - Two admins editing the shared one at once: the last save wins.
- **Admin accounts (identity, migration `0009_admin_token_version.sql`):**
  `/admin/admins` («Adminlər»): add, rename, reset password, deactivate,
  reactivate, change own password. Every admin has full access, the inbox
  included. No admin signup. You can't deactivate yourself or the last admin.
  - **Main admin («Əsas admin»):** the user decided the seeded admin's password
    can't be changed in the app, by itself or by others (409
    `seed_admin_password`). It is the account in `ADMIN_SEED_EMAIL`, default
    `admin@simart.az`. A new password for it needs a database change; changing
    `ADMIN_SEED_PASSWORD` does nothing once the account exists. Other admins can
    still deactivate it.
  - **Access ends at once:** admin tokens carry `adminVersion`, and the
    revocations are held in memory (`platform/auth/revoke.go`), loaded at
    start. This works in `cmd/all` only; a separately run service never sees
    them.
  - **Admin login limit:** 10 failed attempts per IP and 30 per email in 15
    minutes, then 429. Someone who knows an admin's email can therefore lock
    that login for a while.
- **Ended sessions:** admin API calls go through `lib/adminSession.ts`
  (`sessionFetch`): a 401 on an admin token goes to `/admin/login` with one
  toast, after one retry if another tab saved a newer token. The webmail has
  its own version (`mail/session.ts`), and an unfinished letter comes back only
  for the admin who wrote it.
- **Contracts:** "Mail (shared inbox)" and "Admin accounts (identity)" in
  `backend/README.md`.
- **Verified** by `simart-test` in two rounds on a throwaway local Postgres and
  the fake mail server, with real admin logins, two real tabs, and an upgrade
  from the previous schema.
- **Not verified:** Render's real `X-Forwarded-For`, Safari, Firefox and real
  phones.
- **Known:** response time still shows whether an admin email exists; a
  restored letter can show an old "session ended" message until the next send;
  `fetchContactMessages` and `markContactMessageRead` in `contactService.ts` are
  unused.

## Production staff sites: email.simart.az and admin.simart.az (2026-12-23)

The user decided the email system runs **in production only, with the
production database**, and asked for `admin.simart.az` too, because simart.az
still shows only the maintenance page.

- **One Vite project, four builds** (`src/main.tsx`): `VITE_APP=mail`,
  `VITE_APP=admin`, `VITE_MAINTENANCE=1`, or none (the real app). `VITE_APP`
  wins over maintenance.
- **Netlify projects**, both on branch `main`, base `frontend`, publish `dist`,
  `NODE_VERSION=24`, `VITE_API_BASE_URL=https://api.simart.az`, production
  public and previews private:
  - `simart-email`: `VITE_APP=mail`, domain `email.simart.az`.
  - `simart-admin`: `VITE_APP=admin`, `VITE_SITE_URL=https://simart.az`,
    domain `admin.simart.az`.
- **Cloudflare (DNS only):** `email` and `admin` CNAMEs to
  `simart-email.netlify.app` and `simart-admin.netlify.app`. If Netlify's first
  certificate attempt fails, press "Set up HTTPS" once the DNS resolves.
- **Render `simart-prod`:** `CORS_ALLOWED_ORIGINS` includes both addresses, and
  it alone has `MAIL_USERNAME`/`MAIL_PASSWORD`. Never add them to `simart-test`.
- **Admin build** (`src/admin/`, routes shared through
  `src/routes/adminRoutes.tsx`): only `/admin/*`; anything else goes to `/admin`.
  Keep family, teacher, partner and public code out of its imports. Links to the
  main site use `lib/siteUrl.ts`. Local: `npm run dev:admin` (port 5175).
- **Until simart.az opens:** nobody can join a live quiz hosted there, and
  teachers created there can't log in.
- Every push to `main` now also deploys these two sites.

## Admin resources page «Resurslar» (2026-12-23)

User's request: a page where an admin can check resources, then "also add
render as well there". `/admin/resources`, read-only, any admin. Contract:
"Admin resources page" in `backend/README.md`; code in `internal/resources`
(runs only in `cmd/all`) and `frontend/src/components/resources/`.

- **Three separate endpoints on purpose:**
  - `/api/admin/resources`: memory, CPU, uptime, the nine services, live
    quizzes and lessons. Polled every 10 s while the tab is visible, so it must
    never query the database (Neon has to be able to sleep).
  - `.../database`: size, connections, the 10 biggest tables. Only on open and
    on «Yenilə», never on a timer.
  - `.../render?range=1h|24h|7d`: plan, last 5 deploys, and memory, CPU,
    traffic and request charts from Render's API. Cached 60 s (failures 10 s).
- **`RENDER_API_KEY`:** a read-only key for the one workspace, created by the
  user and set only on Render `simart-prod`. Without it that section shows
  setup instructions. Render's API has no billing or cost endpoint that we found.
- **Unknown values are null** and shown as «məlum deyil», never 0. Memory and
  CPU are always null on a Mac.
- **Logs:** successful `/healthz` and `/api/admin/resources` requests are no
  longer logged; failures are.
- **Known limit:** while a table is exclusively locked (a migration, `VACUUM
  FULL`), the database section can answer 503 after 10 s; it recovers by itself.
- **Checked live on 2026-12-23:** memory, limits, plan, deploys and the Render
  memory and CPU history match Render's own dashboard. Render's real unit names
  are `mb` for bandwidth (read as decimal) and `unitless` for requests; an
  unknown unit hides that chart and is logged as `resources: unknown Render
  unit`.
- **Server CPU** is the average since the previous poll; only the first reading
  is a short 250 ms sample.

## Password reset finds the right family account (2026-12-23)

User's report: a reset email from the test site never came. Resend was fine:
the reset was asked for as one account type while the email almost certainly
belonged to the other, so no account matched and nothing was sent (the answer
is 204 either way).

- **Forgot password:** for `parent`, `child` or no kind, the picked type is
  looked up first, then the other. An email is unique across parents and
  children (except when a deactivated account's email is reused and that
  account is later reactivated; the picked type wins then). Teacher and partner
  never fall back, since their emails can repeat a family's.
- **Link and login:** the link carries the found account's `kind`, and after
  the reset `/giris` opens with that type selected. Older links without `kind`
  still work.
- **Emails:** all four say «Hesab növü: …» (the user's request). The child's
  email uses «sən».
- **Reading the logs:** a forgot-password request that takes only a few ms
  found no account; one that sent an email takes 100 ms or more.
- **Verified** by `simart-test` on a throwaway database and a fake Resend: all
  four kinds end to end. Real delivery of the new texts wasn't checked.
- **Known (older):** when Resend fails, a real account gets 500 and an unknown
  email 204, and a real one also answers more slowly, so both can reveal that
  an account exists. Sending in the background would fix it.

## New landing page (2026-12-25)

User's request: rebuild `/` to a design made with ChatGPT. Order: "SİMART
nədir?" with a background video, Animasiyalar, Podkastlar, books, footer.
**Decided by the user:** each video section shows the 3 newest real videos with
real high-quality thumbnails.

- **Backend (content):** `GET /api/content/latest` (open) gives `animations`
  (child playlists) and `podcasts` (parent playlists, 10 minutes or longer, so
  short teasers are left out), newest first by the YouTube publish date.
  - Migration `content/0001_video_published_at.sql` (on the Neon test database
    since 2026-12-25). Import and assign store the date; missing dates are
    filled once at startup, which needs `YOUTUBE_API_KEY`.
  - Only videos approved in the admin panel appear.
  - Contract: "Latest videos (content)" in `backend/README.md`.
- **Frontend:** `pages/LandingPage.tsx` and `pages/landing/` (`HeroVideo`,
  `LatestVideos`, `VideoDialog`, `BooksSection`, `home.css`). Copy, links and
  fallback videos are in `data/landing.json`.
  - **Hero film:** the user's own film (made in Higgsfield, 31.5 s), lengthened to
    50.67 s on 2026-12-25 so the user's 7 longer ElevenLabs voice clips fit in full.
    Picture: slowed scenes (frame interpolation, never across a cut), the family clip,
    close-ups, and one new Higgsfield clip (the boy writing, a question balloon pops
    up, 41.5-46.4 s). Parts of the music are repeated.
    - Scripts, clips and the original film are in `video/out/` (git-ignored).
    - Two files with the same timing: `file` (720p, 17 MB) and `filePhone` (480p,
      7 MB, under 720px wide or on phones held sideways), chosen once at load.
    - To swap it, change `hero.video` in `landing.json` (`file`, `filePhone`, `poster`
      = the first frame, `logoAt`, `captions`) and the files in
      `assets/landing/video/`.
  - **Subtitles** are drawn by the page (`FilmCaptions.tsx`), never burned in, and
    match the voice word for word. The same list feeds a fullscreen track.
  - **Logo ending:** on desktop it collides with the headline, so the background
    film fades out at `logoAt`. The player («Videoya bax») shows all of it.
  - **Waves:** the three section edges drift slowly (CSS transform only, one shared
    path in `waveMarkup.ts`; still under reduced motion). One solid wave each: the
    user rejected a second, see-through one («white cover»).
  - **Books:** the real books and the whole page-turning journey stay, in the
    night look. All scroll maths is relative to the section, which has its full
    height from the first render, so jumping to the footer stays there.
  - The page no longer has the "Bizimlə əməkdaşlıq üçün" section.
- **Verified** by `simart-test` in two rounds with real wheel, mouse and key
  input in WebKit, API failures, 320 to 1920 px, all four builds, and the
  import/assign inserts on a throwaway Postgres. `/haqqinda` and `/elaqe` are
  pixel-identical to before.
- **Not verified:** real phones, the Safari app, Firefox, and a real admin save.

**3D intro film:** stopped by the user on 2026-12-25 after a rough cut; don't
fix or render it. Its renderer was removed; only the rough videos and stills in
`video/out/preview/` (git-ignored) and the storyboard remain. The user made the
film on the landing page instead.

## Deployed 2026-12-21

At the user's request ("commit and deploy everything"), commit `e9afa11` was
pushed to `main`, and Render redeployed `simart-gateway` from it. The frontend
was then deployed to Netlify (`simarttest`) with
`npx netlify-cli deploy --prod --dir dist --site simarttest`.
- **What's live:** everything up to now: habits with questions and parts,
  the 3D guide robot, the screenshot shield, child accounts, schools,
  «Heç biri», the auth art and the child-only exam panel.
- **Checked live:**
  - `/readyz` reports all 8 services ok;
  - CORS allows the Netlify origin on the new endpoints;
  - `child/login` answers (401 on bad credentials);
  - the old add-child POST gives 405;
  - `/giris` and the exam-panel login load;
  - the bundle carries the three art files and the lazy schools chunk.
- **Not checked live:** a real signup or login through the live site (to
  keep test rows off production), and real email.

## SİMART LLM — fine-tuned Qwen, data drafted by an open model (in progress)

Started 2026-12-14. Everything lives in `llm/` (owner: `simart-llm`); start
with `llm/README.md`.

- **Decision (user):** fine-tune an open Qwen model on Kaggle's free GPUs
  instead of paying per request for an API. The Claude API stays the fallback.
- **Scope, narrowed by the user on 2026-12-14:** family side only. Teacher and
  admin AI (question generation, grade suggestions, staff help) was removed,
  and so was homework help (the assistant redirects homework to a parent or
  teacher). General-knowledge curiosity chat was kept, with a
  `needs_fact_check` review flag. Don't bring these back without asking.
- **Anthropic's terms:** the Usage Policy forbids training a model on Claude
  outputs without Anthropic's prior authorization, and the user's Claude plan
  (Ultra, consumer terms) must not be used to generate training data. A
  request sent through the sales chat got no approval. So:
  - **Training text is drafted by `Qwen/Qwen3-32B-AWQ`** (Apache-2.0) on
    Kaggle 2×T4 (`llm/notebooks/draft_data.ipynb`, steps in
    `llm/notebooks/KAGGLE_GUIDE.md`), then reviewed by a native speaker
    (`llm/generation/REVIEW_GUIDE.az.md`). Agents build the pipeline, specs
    and checks, never training examples.
  - **`llm/data/gold.jsonl` (57 examples) is Claude-written:** `style_ref`
    only, never shown to the generator, refused by
    `validate_data.py --training`.
  - **Open:** the system prompts (`child.v2`, `parent_help.v1`) and the specs
    are Claude-written; the user may rewrite the prompts.
- **App facts:** `llm/knowledge/*.md`, fact sheets written from the code by the
  owning agents (the settings screen is always «Tənzimləmələr» there). They
  also list app behaviour that differs from this file, and bugs found in
  passing.
- **Kaggle notebook:**
  - vLLM goes into its own uv venv (Python 3.12) under `/tmp/simart`, and
    generation runs detached (`llm/generation/run_gen_job.py`); the notebook
    only polls files. Earlier versions crashed or froze the kernel.
  - Guided JSON decoding is on.
  - Settings: `TASKS`, `MODEL`, `FULL_RUN`, `COMPARE`.
- **Gemma ruled out (2026-12-14):** vLLM refuses `gemma3` in fp16 and the T4
  has no bf16. Its licence would also make a model trained on its outputs a
  Gemma "Model Derivative".
- **What Qwen-32B is good for:** app help is usable with editing. Child chat
  and safety drafts were often meaningless in Azerbaijani, so **only app_help
  was drafted** (open: how to build child chat and safety data; options in
  `llm/README.md`).
- **Full app_help run (2026-12-15):** a Kaggle commit run, 1,665 drafts in
  2 h 40 min (~44 tok/s).
  - Raw download: `llm/data/drafts/full/`.
  - Re-filtered with extra checks: `llm/data/drafts/full_v2/` has 1,283 kept
    and 107 flagged, and `review.xlsx` is the reviewer's file.
  - Every category is at target except wallet_vouchers (55/60).
  - **Audit** (`llm/data/drafts/full/AUDIT.md`, 54 drafts): about 6% approvable
    as is, and about 1 in 3 has a wrong or invented app fact.
  - Review estimate: about 50 hours by someone who knows the app.
- **Human review merged (2026-12-15):** a person decided all 1,283 rows
  (`full_v2/review_reviewed.xlsx`), but wrote edits as change notes
  (`"old" → "new"`, `sil`, free text) instead of full text.
  - `gen.py apply-corrections` applies only exact quoted replacements, never
    writing text itself.
  - `full_v2/reviewed.jsonl`: 962 usable (236 approved, 726 edited), 112
    rejected, 209 `needs_edit`, listed in `full_v2/needs_full_text.xlsx` for
    the reviewer to write out in full.
  - Only 4 of 18 categories reach target. Five stay short even with all 209
    fixed (habits_xp, leagues_rewards, profile, unknown_feature,
    wallet_vouchers).
- **Fine-tuning (2026-12-15/16), all on Kaggle T4.** Code is in `llm/finetune/`
  (`prep.py`, `train_job.py`, `report.py`, `fact_audit.py`, `simart_ft/`).
  Notebook: `llm/notebooks/finetune.ipynb`; `finetune_final_run.ipynb` is the
  exact settings of the final run.
  - **Base model:** Qwen/Qwen3-4B with QLoRA (4-bit, r16/α32, lr 2e-4,
    effective batch 16, thinking off, loss on answers only).
  - **Retrieval** (`simart_ft/retrieve.py`): BM25 over the `llm/knowledge`
    sections, the top 3 within 4,500 characters, with a reserved "does NOT do"
    slot. A per-audience rule says "answer only from these facts".
  - **Splits** (`llm/data/splits/`): v1 is 867/95 reviewed answers. v2 is v1
    with the retrieved facts in the system prompt. v3 adds the reviewed
    "facts don't cover it" round (`drafts/gaps/`) and 14 fixed reference
    answers. v4 adds the second round (`drafts/gaps2/`): 1,060/118.
  - **Reviewer provenance:** the gaps rounds were reviewed by ZAHRA. Two
    earlier returns were Claude-written and were discarded. For the later
    returns, which were script-saved and uniform, the user confirmed the
    corrections were hand-written; see the README in each `drafts/` folder.
- **Results.** These come from a blind fact audit (`FACT_AUDIT.md` in each run
  folder; usable = correct + minor):
  - **No fine-tuning:** the base model alone is 5% usable; with retrieval, 54%.
  - **First fine-tune, no facts** (`finetune/full/`): 39%.
  - **Retrieval test with that model** (`rag_eval/`): 76%.
  - **Trained with facts** (`facts_run2_merged/`): 79%.
  - **Final run, v4, 2 epochs** (`facts_run3/`): **93/118, 79%**. It is clearly
    better on questions the facts don't cover (11/14, against 7/14), with
    fewer invented answers and no over-refusal found.
- **Serve the `facts_run3` adapter, always with retrieval:** without facts it
  is only 15% usable.
  - Still needed before families see it: a loop guard (one answer looped on
    made-up countries), a fix for the missed lesson-length lookup, and
    watching answers that deny real features.
  - About 1 in 5 answers isn't usable, so a human should check answers for
    now.
  - The adapter zips (122 MB) are git-ignored; keep them outside the repo.
- `llm/anthropic-authorization-request.md` holds the user's contact details
  and is git-ignored.

## Open items / natural next steps

1. ~~Fill in the real "Tədbirlər" video list (14 of 15 are missing
   titles/IDs)~~ — effectively done. The real YouTube Data API sync (item 3)
   found all 14 and correctly suggests them into "Tədbirlər" in the admin
   review queue; one was confirmed during that feature's own verification,
   the other 13 are a real admin task waiting in `/admin`, not a data
   gap needing a fix. See "YouTube content sync" above.
2. ~~Point `fetchPlaylists` at the real backend~~ — done; it's a real `fetch`
   gated behind `VITE_API_BASE_URL`.
3. ~~Replace the seed-file sync with a real YouTube Data API v3 one~~ —
   done. `POST /api/content/sync` calls the real API and returns new videos
   for review; `POST /api/content/videos` is the write an admin confirms.
   See "YouTube content sync" above and "Content" in `backend/README.md`.
4. ~~No login/session layer~~ — done. JWT bearer auth: `POST
   /api/identity/login` + signup auto-issues a token too, and
   `POST /api/identity/families/{id}/children` requires it and checks the
   token's familyId matches the URL (see "Backend" above and
   `backend/README.md` — "Identity (account creation + login)" for the full
   design: single symmetric signing key, 7-day expiry, no refresh flow).
   `SignupPage`'s `setPin(pin)` bridge is still just a stopgap for the local
   PIN gate, unrelated to this — login verifies the *password*, nothing
   verifies the PIN.
5. ~~Wire signup/add-child to the frontend~~ — done;
   `src/lib/identityService.ts` + `SignupPage.tsx`/`AddChildPage.tsx`, see
   "Backend" above.
6. ~~A frontend login page.~~ — done. `LoginPage.tsx` at `/giris`, now the
   app's default entry point; signup reachable via a button from there. See
   "Family login" above for the full design, including the PIN-restoration
   limitation and the new `GET /api/identity/families/{id}/children`
   endpoint this needed.
7. ~~`POST /api/content/sync` is still unauthenticated — needs a separate
   admin-auth concept~~ — done. `POST /api/admin/login` +
   `LoginAdminCommand`/`IAdminAccountRepository`, issuing a JWT with an
   `adminId` claim instead of `familyId` (not `SignUpAdminCommand` — there's
   no admin signup, a seeded demo account instead, see "Admin panel" above).
   `POST /api/content/sync`, both Habits writes, and `GET /api/admin/families`
   are all now gated behind it; `useAdminStore` carries the real token.
8. ~~If real YouTube playback progress tracking is wanted (vs. the manual
   "mark as watched" button)~~ — done. `YoutubePlayer.tsx` already loaded
   the IFrame Player API for its own controls; it now also reports real
   position via `onProgress`/`onCompleted` props, and `AnimationsPage.tsx`
   uses them to drive `watchedPct`/XP instead of a button click. See "Real
   YouTube playback progress tracking" above.
9. ~~No automated tests~~ — partially done. `backend/tests/SimartBackend.Tests`
   has 44 xUnit tests across three layers: 31 unit tests (Identity slice's
   three command handlers + `PasswordHasherAdapter`/`JwtAuthTokenService`
   directly; Content slice's `GetPlaylistsQueryHandler`/`DurationFormat` —
   the old seed-sync handler test was deleted along with the command it
   tested when the real YouTube API sync replaced it, see "YouTube content
   sync" above) using
   hand-rolled in-memory fakes instead of a mocking library, plus 13 real-HTTP
   integration tests via `WebApplicationFactory<Program>` + EF Core's
   InMemory provider (no Postgres/Docker needed) covering the
   signup/login/add-child endpoints end to end — including the add-child
   family-ownership check (401/403/404 cases), which lives directly in
   `Program.cs`'s endpoint lambda and had zero coverage from the unit tests
   alone (see "Tests" in `backend/README.md` for the full design, including
   the "two EF providers registered" gotcha hit and fixed while building
   this). Still untested: the `Ef*`/`Db*` Infrastructure implementations
   against a *real* database (needs Testcontainers or similar), and the
   entire frontend — no test runner/framework set up there at all yet.
   **The Habits catalog slice, `GET /api/admin/families`,
   `GET /api/identity/families/{id}/children`, the admin-auth slice
   (`LoginAdminCommand`/`IAdminAccountRepository` and the admin-gating
   checks in `Program.cs`), the family-habits slice
   (`CreateFamilyHabitTaskCommand`, the three completion handlers,
   `HabitChildOwnership`), and the YouTube content-sync slice
   (`GetNewContentQueryHandler`/`AssignVideoCommandHandler`/
   `YouTubeApiContentSource`/`EfContentCatalogRepository` — all built after
   this, see "Admin panel", "Family login", "Family habits", and "YouTube
   content sync" above) have zero automated coverage** — verified by hand
   only (curl + the live UI, the content-sync slice against the real
   channel), at explicit user direction to deprioritize more test-writing
   for now. Test count is still 44, not higher, as a result.
10. ~~Habit completions have no handlers; parents can't create their own
    habits~~ — done. See "Family habits" above: `CompleteHabitTask`/
    `UncompleteHabitTask`/`GetHabitCompletions`, plus
    `CreateFamilyHabitTaskCommand` capped at 5 tasks/family and 10 XP/task.
    `HabitsPage.tsx` reads the real catalog + completions now, and
    `SettingsPage.tsx` is where a parent creates a custom habit.
11. ~~Focus Mode (screen-time locks/tracking) is still entirely
    frontend-only mock data~~ — done, in full now. The *lock* half:
    `FocusSession` has real handlers, a real trigger (2 videos/day), and
    real enforcement (`RequireNotFocusLocked`) — see "Focus Mode" above.
    The *tracking* half: `ScreenTimeEntry` (a genuinely separate new table,
    not an extension of `FocusSession`) backs `HabitsPage.tsx`'s "Bugünkü
    ekran vaxtı" stat with real cumulative seconds — see "Screen time
    tracking and real watch-progress sync" above.
12. ~~`watch_progress` has no handlers; `watchedPct` is local-only~~ —
    done. See "Screen time tracking and real watch-progress sync" above —
    `AnimationsPage.tsx`'s real playback percentage now round-trips through
    `GET`/`POST /api/content/children/{childId}/watch-progress`, merged
    server-side via `Math.Max` on top of the frontend's own already-
    monotonic logic.
13. ~~`Game`/`GameResult` have no handlers; the six mini-games' results and
    XP are local-only~~ — done. See "Mini-games" above —
    `GamesPage.tsx`'s `handleFinish` now calls
    `POST /api/games/children/{childId}/plays` for a backend-synced child,
    crediting the server-computed `xpAwarded` rather than a local guess.
14. ~~`WalletTransaction`/`DonationCampaign` have no handlers; the wallet's
    balance/history/donate flow are local-only~~ — done. See "Wallet"
    above — `WalletPage.tsx`'s balance and transaction history now come
    from the real backend for a backend-synced child, donating spends real
    XP and logs a real AZN ledger entry, and a new "Cib Pulu Göndər" card
    in Settings lets a parent manually credit real pocket money. **Every
    domain in the original 22-table schema now has at least one real
    handler** — see "Next steps" in `backend/README.md` for what's still
    thin (test coverage, a few flagged loose ends) rather than entirely
    unbuilt.
15. ~~The Node 18 vs. `rolldown` environment issue~~ — resolved; the user
    upgraded to Node v24 via `nvm`. See "The Node 18 vs. rolldown blocker
    is resolved" above.
16. A QR voucher on redeem/donate, and a partner panel to scan and fulfill
    it — done. See "Vouchers and partners" above: a new `Partner`/
    `Voucher` domain, six seeded demo partner accounts,
    `PartnerDashboardPage.tsx`'s camera scan + manual entry, and the first
    round verified through the real running frontend since the Node fix.
17. A partner can propose a new XP-redeemable reward, admin accepts/edits
    it (an edit goes back to the partner's panel for them to approve or
    reject), approving publishes it, with a full history — done. See
    "Reward proposals" above: `RewardProposal`/`RewardProposalEvent`, the
    accept/edit/approve/reject state machine, `IRewardRepository
    .AddRewardAsync` as the catalog's first non-seed write path, and the
    second round verified through the real running frontend.
18. The landing page's books are admin-managed — done. See "Landing-page
    books" above: a `Books` slice with images stored in Postgres,
    `/admin/books` with a "Silinmiş" tab, gender-based author placeholders,
    and a bundled-books fallback on `/` when the API is slow or down.
19. A public "Əlaqə" page whose form messages land on `/admin/messages` — done.
    See "Contact page" above.
20. An exam module (exams with single/multiple/open questions, teacher
    classes with join codes, hand grading, XP, live QR quizzes) — done. See
    "Exam module" above.
21. Live teacher ↔ student messaging with teacher-made groups and a
    read-only parent view — done. See "Teacher messaging" above.
22. Live lessons (whiteboard, voice with the teacher as hub, board pictures
    in the lesson history) — done. See "Live lessons" above.
23. Daily, adaptive mini-games (new content every day, Asan/Orta/Çətin from
    each child's recent results, more XP for harder) — done. See "Adaptive
    daily mini-games" above.
24. The SİMART LLM — in progress. The app-help model is trained: Qwen3-4B
    with retrieval gives a usable answer to 79% of test questions
    (`llm/finetune/facts_run3/`). Next:
    - an `assistant` service (parents first), with a loop guard and a human
      checking answers;
    - hosting: CPU VPS, serverless GPU, or the Claude API fallback;
    - the 209 drafts still waiting for full-text corrections;
    - an approach for child chat and safety data.
    See "SİMART LLM" above.
25. Separate child and parent accounts (own email, password and PIN; an
    unlinked child is locked out of Social only; linking by code, link or QR
    from either side; at most 2 parents per family) — done. See "Separate child
    and parent accounts" above.
26. A child's school (an official list filtered by region, plus «Digər» with
    free text; shown to parents, admin and teachers) — done. See "Child's
    school" above.
27. A «Heç biri» (no avatar) option, a children-only İmtahan paneli login
    and signup, and new auth art — done. See "No avatar, exam-panel login,
    new auth art" above.
