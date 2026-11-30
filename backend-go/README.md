# SİMART backend (Go, microservices)

The Go rewrite of `../backend` (ASP.NET Core). It is being migrated
**incrementally**: each service takes over its part of the API, and a gateway
sends every request that isn't ported yet to the .NET backend. The frontend
talks only to the gateway, so it never has to know which backend answered.

```
                     ┌───────────────────── gateway :8080 ──────────────────────┐
  frontend ──HTTPS──►│ CORS · request ids · routing by path prefix              │
                     └───┬──────────────┬────────────────┬──────────────┬───────┘
                         │              │                │              │ not ported yet
               /api/identity/*   /api/books/*    /api/habits, focus,    ▼
               logins, admin     /api/contact/*  leagues, wallet,   legacy .NET backend
               account dir.      admin inbox     games, social,     (content, partners)
                                                 watch progress
                         ▼              ▼                ▼
                  identity :8081    site :8082     family :8084
                         └──────────────┼────────────────┘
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

Planned (phase 3), served by the .NET backend through the gateway until then:

| Service | Will own |
|---|---|
| **content** — videos | YouTube playlists, sync and review |
| **partners** | vouchers, reward proposals (partner login is already in identity) |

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
  never exists without its payment. When the partners service is built, move
  this to a call to it or an outbox event.

### Improvements over the .NET behaviour

- **No double spending.** Redeeming, donating and completing a habit run in
  one transaction behind a per-child advisory lock
  (`pg_advisory_xact_lock`). In .NET the balance check and the spend were
  separate steps, so two simultaneous redeems could both pass the check.

## Compatibility with the .NET backend (both run side by side)

- **Same database and tables.** The schema is still owned by the EF Core
  migrations in `../backend`; the Go services never change it. Once the .NET
  backend is retired, move the schema to per-service SQL migrations
  (e.g. golang-migrate).
- **Same API.** Paths, status codes, JSON shapes (camelCase) and error bodies
  (`{"error": "..."}`, English or Azerbaijani exactly as before) match. Empty
  401/403/404 bodies match too. Two scripts check this against the running
  .NET backend: `scripts/parity_test.py` (identity + site, 98 checks) and
  `scripts/parity_family.py` (family, 79 checks).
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
./bin/gateway
```

Also start the .NET backend (`dotnet run --project ../backend/src/SimartBackend.Api`,
port 5025) so the not-yet-ported routes work. Check everything is up:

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
| `DATABASE_URL` | identity, site, family | the shared Neon DB; add `channel_binding=disable` |
| `JWT_SIGNING_KEY` | identity, site, family | must equal the .NET backend's `Jwt:SigningKey` |
| `JWT_ISSUER`, `JWT_AUDIENCE` | identity, site, family | default `SimartBackend` / `SimartFrontend` |
| `RESEND_API_KEY`, `RESEND_FROM_ADDRESS`, `FRONTEND_BASE_URL` | identity | password-reset email |
| `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD` | identity | optional, fresh databases only |
| `CONTACT_RATE_LIMIT`, `CONTACT_RATE_WINDOW` | site | default 5 per `15m` per client |
| `IDENTITY_URL`, `SITE_URL`, `FAMILY_URL`, `LEGACY_URL` | gateway | `LEGACY_URL` empty disables the fallback |
| `CORS_ALLOWED_ORIGINS` | gateway | comma-separated |

## Code layout

```
cmd/<service>/main.go        wiring: config, DB pool, routes, graceful shutdown
internal/gateway             routing table, reverse proxies, CORS
internal/identity            accounts service (handlers, store, Resend mailer)
internal/site                books + contact (validation, handlers, store, seed)
internal/family              habits/XP, focus, leagues, wallet, games, social, watch progress
internal/platform/auth       JWT issue/verify + Require middleware
internal/platform/password   ASP.NET Identity-compatible PBKDF2
internal/platform/httpx      JSON helpers, middleware, server runner
internal/platform/db         pgx pool, transactions
internal/platform/ratelimit  fixed-window limiter
internal/platform/config     env + .env loading
internal/platform/dates      calendar dates (.NET DateOnly on the wire)
scripts/parity_test.py       Go vs .NET parity, identity + site (writes test data, cleans up)
scripts/parity_family.py     Go vs .NET parity, family (writes test data, cleans up)
```

Standard library `net/http` routing (Go 1.22 patterns), `log/slog` JSON logs,
`crypto/pbkdf2`; dependencies are only `pgx`, `golang-jwt` and `google/uuid`.

## Tests

```bash
go test ./...
```

Unit tests cover routing, CORS, tokens, password-hash compatibility (including
a hash produced by .NET), book and contact validation, price rounding, the
rate limiter, social handles (.NET byte order), game XP, the streak bonus and
the weekly streak. The two `scripts/parity_*.py` are the end-to-end checks
against the real database and the .NET backend.

## Security notes

- Services trust `X-Client-IP` (set by the gateway, which overwrites any
  client-sent value) for rate limiting, so **only the gateway may be
  publicly reachable**. Keep identity and site on a private network.
- The contact-form rate limit is per instance (in memory). Move it to Redis
  before running more than one site instance.

## Migration plan

1. **Phase 1 (done):** gateway, identity, site; frontend can point at the gateway.
2. **Phase 2 (done):** family dashboard service (habits, focus, leagues, wallet, games, social, watch progress).
3. **Phase 3:** content (YouTube) and partners (vouchers, proposals); move voucher issuing behind the partners service.
4. **Phase 4:** retire the .NET backend: drop `LEGACY_URL`, move schema
   ownership to per-service migrations, drop the legacy `books.author_*` columns.
