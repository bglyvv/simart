# SİMART backend (Go, microservices)

The Go rewrite of `../backend` (ASP.NET Core). It was migrated
**incrementally**: each service took over its part of the API while a gateway
sent everything not yet ported to the .NET backend. **Every route is ported
now**; the .NET fallback is only a safety net until it's retired. The frontend
talks only to the gateway, so it never has to know which backend answered.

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

## Services

| Service | Owns (tables) | Routes |
|---|---|---|
| **gateway** | — | everything; routes by prefix, falls back to `LEGACY_URL` |
| **identity** — accounts | `families`, `parents`, `children`, `child_profile_change_requests`, `password_reset_tokens`, `admins`, `partners` | `/api/identity/*`, `POST /api/admin/login`, `POST /api/partners/login`, `/api/admin/families*`, `PATCH /api/admin/parents/{id}`, `PATCH /api/admin/children/{id}` |
| **site** — the public website (index page) | `books`, `book_authors`, `book_store_links`, `book_images`, `contact_messages` | `/api/books*`, `POST /api/contact/messages`, `/api/admin/contact-messages*` |
| **family** — the parental-control dashboard | `habit_categories`, `habit_tasks`, `habit_task_assignments`, `habit_completions`, `xp_transactions`, `focus_sessions`, `screen_time_entries`, `rewards`, `reward_redemptions`, `donation_campaigns`, `wallet_transactions`, `games`, `game_results`, `social_posts`, `post_likes`, `social_comments`, `comment_likes`, `watch_progresses` | `/api/habits*`, `/api/focus*`, `/api/leagues*`, `/api/wallet*`, `/api/games*`, `/api/social*`, `/api/content/children/*` (watch progress) |
| **content** — videos (always played from YouTube) | `playlists`, `videos` | `/api/content/*` (playlists, sync and review, delete/restore, move) |
| **partners** | `vouchers`, `reward_proposals`, `reward_proposal_events` | `/api/partners/vouchers*`, `/api/partners/reward-proposals*`, `/api/admin/reward-proposals*` (partner login is identity's) |

### Service boundaries

A service writes only to its own tables. The exceptions are deliberate and
listed here, so they can be removed as the migration finishes:

- **family reads `children`** (identity's) for every ownership check ("does
  this child belong to the caller's family?") and for avatars on the social
  feed. It's a narrow read-only query on each request; an HTTP call to
  identity each time wasn't worth the latency. If the databases are ever
  split, replace it with an identity API or a replicated projection.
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

## Compatibility with the .NET backend (both run side by side)

- **Same database and tables.** The schema is still owned by the EF Core
  migrations in `../backend`; the Go services never change it. Once the .NET
  backend is retired, move the schema to per-service SQL migrations
  (e.g. golang-migrate).
- **Same API.** Paths, status codes, JSON shapes (camelCase) and error bodies
  (`{"error": "..."}`, English or Azerbaijani exactly as before) match. Empty
  401/403/404 bodies match too. Three scripts check this against the running
  .NET backend (270 checks): `scripts/parity_test.py` (identity + site, 98),
  `scripts/parity_family.py` (family, 79) and
  `scripts/parity_content_partners.py` (content + partners, 93, including a
  real YouTube sync compared on both).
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
  first author) so the .NET backend keeps reading valid rows.

## Running locally

Needs Go 1.25+. From this folder:

```bash
cp .env.example .env        # then fill in DATABASE_URL and JWT_SIGNING_KEY
go build -o bin/ ./cmd/...
```

Start each in its own terminal (`.env` is read from the working directory):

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

The .NET backend isn't needed to run the app any more; start it
(`dotnet run --project ../backend/src/SimartBackend.Api`, port 5025) only for
the parity scripts. Check everything is up:

```bash
curl http://localhost:8080/readyz
```

To use it from the frontend, create `frontend/.env.development.local`
(git-ignored) with `VITE_API_BASE_URL=http://localhost:8080` and restart
`npm run dev`. Delete the file to go back to the .NET backend.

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
| `DATABASE_URL` | all but gateway | the shared Neon DB; add `channel_binding=disable` |
| `JWT_SIGNING_KEY` | all but gateway | must equal the .NET backend's `Jwt:SigningKey` |
| `JWT_ISSUER`, `JWT_AUDIENCE` | all but gateway | default `SimartBackend` / `SimartFrontend` |
| `YOUTUBE_API_KEY` | content | YouTube Data API v3; only sync / verify / import need it |
| `RESEND_API_KEY`, `RESEND_FROM_ADDRESS`, `FRONTEND_BASE_URL` | identity | password-reset email |
| `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD` | identity | optional, fresh databases only |
| `CONTACT_RATE_LIMIT`, `CONTACT_RATE_WINDOW` | site | default 5 per `15m` per client |
| `IDENTITY_URL`, `SITE_URL`, `FAMILY_URL`, `CONTENT_URL`, `PARTNERS_URL` | gateway | the services' base URLs |
| `LEGACY_URL` | gateway | optional .NET fallback; empty disables it |
| `INTERNAL_TOKEN` | all | shared secret: the gateway adds it, services require it (empty = off) |
| `CORS_ALLOWED_ORIGINS` | gateway | comma-separated |

## Code layout

```
cmd/<service>/main.go        wiring: config, DB pool, routes, graceful shutdown
internal/gateway             routing table, reverse proxies, CORS
internal/identity            accounts service (handlers, store, Resend mailer)
internal/site                books + contact (validation, handlers, store, seed)
internal/family              habits/XP, focus, leagues, wallet, games, social, watch progress
internal/content             playlists, videos, YouTube Data API client
internal/partners            vouchers, reward proposals
internal/platform/auth       JWT issue/verify + Require middleware
internal/platform/password   ASP.NET Identity-compatible PBKDF2
internal/platform/httpx      JSON helpers, middleware, server runner
internal/platform/db         pgx pool, transactions
internal/platform/ratelimit  fixed-window limiter
internal/platform/config     env + .env loading
internal/platform/dates      calendar dates (.NET DateOnly on the wire)
scripts/parity_test.py       Go vs .NET parity, identity + site (writes test data, cleans up)
scripts/parity_family.py     Go vs .NET parity, family (writes test data, cleans up)
scripts/parity_content_partners.py  Go vs .NET parity, content + partners (same)
```

Standard library `net/http` routing (Go 1.22 patterns), `log/slog` JSON logs,
`crypto/pbkdf2`; dependencies are only `pgx`, `golang-jwt` and `google/uuid`.

## Tests

```bash
go test ./...
```

Unit tests cover routing, CORS, tokens, password-hash compatibility (including
a hash produced by .NET), book and contact validation, price rounding, the
rate limiter, social handles (.NET byte order), game XP, the streak bonus,
the weekly streak, video durations (ISO 8601 and display format) and the
reward-proposal validation and change note. The three `scripts/parity_*.py`
are the end-to-end checks against the real database and the .NET backend.

## Deploying (Render)

`render.yaml` in this folder is a Render Blueprint for the whole backend. It
isn't connected to Render yet; create it in the dashboard with
**New → Blueprint** and Blueprint path `backend-go/render.yaml`.

- **All six are free web services.** Free instances can't receive
  private-network traffic, so the gateway calls the services on their public
  `onrender.com` URLs. `INTERNAL_TOKEN` keeps those URLs closed: a service
  answers 403 to anything that didn't come through the gateway. Check the
  services' real URLs after the first deploy: Render adds a suffix when a name
  is taken. If so, correct the gateway's `*_URL` values.
- **Sleeping:** a free service sleeps after 15 minutes without traffic and
  takes about a minute to wake. When the gateway wakes, it pings every service
  at once (`WarmUp`), so the first request after a quiet period takes about one
  to two minutes. The gateway waits up to 120 s for an upstream.
- **Free hours:** the workspace gets 750 free instance hours a month, shared
  by all free services; sleeping ones use none. If they run out, Render
  suspends every free service until the next month. With steady all-day
  traffic, six services would run out. Moving the five services to paid
  private services (`type: pserv`, `plan: 0.5c-512mb`, URLs from
  `fromService … property: hostport`) fixes both the hours and the sleeping.
- Everything runs in **Oregon**, the Neon database's region (`us-west-2`), so
  a database round trip is a few milliseconds instead of ~220 ms.
- One Dockerfile for all of them: Render passes each service's environment
  variables to the Docker build as build args, so `SERVICE` picks the binary.
- `INTERNAL_TOKEN` is generated once in a shared env group.
- When you create the Blueprint, the dashboard asks for each `sync: false`
  value:
  - `DATABASE_URL`: the same database as the .NET service's
    `ConnectionStrings__SimartDb`, written as a
    `postgres://…?sslmode=require&channel_binding=disable` URL.
  - `JWT_SIGNING_KEY`: must equal the .NET service's `Jwt__SigningKey`, so
    tokens already issued keep working.
  - `YOUTUBE_API_KEY`
  - `CORS_ALLOWED_ORIGINS`: the Netlify origin.
  - The optional Resend settings.

Cut-over order:

1. Create the Blueprint. Check `https://<gateway>/readyz` shows every
   service `ok`.
2. Point the frontend at the gateway (`VITE_API_BASE_URL` in
   `frontend/.env.production`) and redeploy Netlify.
3. Keep the .NET service running for a week as the `LEGACY_URL` fallback.
   Then remove `LEGACY_URL` and delete `simart-backend` (and its entry in the
   root `render.yaml`).

Rollback at any point: point `VITE_API_BASE_URL` back at
`https://simart-backend.onrender.com`. Both backends share the database and
tokens, so nothing needs migrating either way.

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
4. **Phase 4 (in progress):** free-plan Render Blueprint and internal token are ready (`render.yaml`); next, switch the frontend and the deployment to the gateway, then retire
   the .NET backend: drop `LEGACY_URL`, move schema ownership to per-service
   migrations, drop the legacy `books.author_*` columns, and replace the
   cross-service writes above with outbox events.
