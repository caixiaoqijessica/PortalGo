# PortalGo

Turn travel video links into Google Maps-ready place lists.

Paste a TikTok, Instagram Reel, or YouTube Shorts link — PortalGo finds the places, enriches them with photos and hours, and helps you save them to Google Maps.

## Quick start

**Just want to see it? No accounts needed.** Demo mode runs the whole product and the admin console on
in-memory stores with synthetic data:

```bash
npm install
npm run demo      # then open http://localhost:3000 (details in docs/demo.md)
```

To run it for real (needs the accounts below):

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Enter your email (100% free) and paste a video link to extract places.

## MVP scope

This version focuses on **places extraction and Google Maps export**:

- Mock AI extraction when `ZHIPU_API_KEY` is not set; **real GLM extraction** when configured
- Demo destinations for Tokyo, Kyoto, Paris, and Bali
- **Real interactive maps** via OpenStreetMap (default) or Google Maps (with API key)
- Email gate with **Firebase Firestore** lead storage
- Session-based storage (optional Supabase for cross-device share links)

## Firebase (email leads)

Required for generation — users must enter an email before extracting places.

1. Create a [Firebase](https://console.firebase.google.com/) project
2. Enable **Firestore Database**
3. Project settings → Service accounts → Generate new private key
4. Add to `.env.local`:

```env
FIREBASE_PROJECT_ID=your-project-id
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxxx@your-project-id.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

Emails are stored in the `leads` collection (document ID = SHA-256 hash of normalized email).

## Maps

For **Google Maps tiles**, geocoding, and place enrichment (photos, hours, ratings):

1. Create a [Google Cloud](https://console.cloud.google.com/) project
2. Enable **Maps JavaScript API**, **Geocoding API**, and **Places API (New)**
3. Create two API keys:
   - **Browser key** (`NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`): restricted to websites (HTTP referrers
     `localhost:3000/*` and your site, for example `your-project.vercel.app/*`) and to **Maps JavaScript API** and
     **Places API (New)**. Visitors' browsers see it: it draws the map and is the key in photo links.
   - **Server key** (`GOOGLE_PLACES_API_KEY`): **not** restricted to websites (Google refuses those from a
     server), restricted to **Geocoding API** and **Places API (New)** instead. Never shown to visitors.
4. Add to `.env.local`:
   ```
   NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=your_browser_key
   GOOGLE_PLACES_API_KEY=your_server_key
   ```
   Without the server key, server calls use the browser key; if that key is restricted to websites, Google
   refuses them, geocoding falls back to OpenStreetMap (slower) and places get no photos, hours or ratings.
5. Restart `npm run dev` and redeploy on Vercel with the same env vars

## Environment variables

| Variable | Purpose |
|----------|---------|
| `FIREBASE_PROJECT_ID` | **Required for generation** — Firebase project ID |
| `FIREBASE_CLIENT_EMAIL` | **Required for generation** — service account email |
| `FIREBASE_PRIVATE_KEY` | **Required for generation** — service account private key |
| `NEXT_PUBLIC_ACCOUNTS_ENABLED` | Optional: `true` turns on optional user accounts (sign-in, saved lists). Off by default; needs the Firebase credentials above (see `docs/accounts.md`) |
| `NEXT_PUBLIC_FIREBASE_API_KEY` / `_AUTH_DOMAIN` / `_PROJECT_ID` / `_APP_ID` | Accounts only: the Firebase **web app** config (public by design). Without them only the demo sign-in is offered |
| `AUTH_SESSION_DAYS` | Accounts only: how long a sign-in lasts, 1–14 days (default 7) |
| `AUTH_EXCHANGES_PER_IP_HOUR` | Accounts only: sign-in attempts one network may make per UTC hour (default 30) |
| `NEXT_PUBLIC_TRIPS_ENABLED` | Optional: `true` turns on trips, `preview` turns them on without a link in the menu ([decision 0003](docs/decisions/0003-trips-platform.md)). Off by default; also needs accounts on and `SUPABASE_SERVICE_ROLE_KEY` with the trips migrations applied |
| `TRIPS_WRITES_PER_HOUR` | Trips only: trips one account may start plus batches of videos it may add, per UTC hour (default 60) |
| `TRIP_VIDEOS_PER_MONTH` | Trips only: videos processed for one account per UTC month; results already saved are free (default 60) |
| `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` | Accounts, local testing only: `host:port` of the Firebase Auth Emulator; ignored in production builds |
| `FIREBASE_AUTH_PROXY` | Accounts, build-time, optional: `true` serves Firebase's sign-in helper pages from your own domain (see `docs/accounts.md`) |
| `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` | Any OpenAI-compatible AI service, instead of Zhipu. Set all three; the base URL ends before `/chat/completions` |
| `AI_VISION_MODEL` | Optional: the model that reads on-screen text (default `AI_MODEL`) |
| `AI_VISION_MAX_IMAGES` | Optional: most images the AI service takes per request (default 4) |
| `YOUTUBE_DL_FILENAME` | **On Vercel:** `yt-dlp_linux`. The default downloader needs Python, which Vercel's Node servers don't have. `scripts/vercel-build.js` fetches it on every build, and stops a production build if this is missing |
| `ZHIPU_API_KEY` | **Required for real extraction** — GLM parses caption + on-screen text |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Google Maps tiles + geocoding for extracted places |
| `GOOGLE_PLACES_API_KEY` | Server key for geocoding and Places API (New) (photos, hours, ratings); not restricted to websites, never shown to visitors. Falls back to the public key |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional: persist place lists for share links |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional: Supabase client auth |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | Google Analytics 4 measurement ID (e.g. `G-ZZVJ9PXLP8`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional, **server only**: writes/reads the `generation_runs` run log |
| `RUN_LOG_HASH_SALT` | Optional: salt for hashing emails in the run log |
| `ADMIN_USERS` | Optional: named admin users with roles, `name:role:token` separated by commas (roles: viewer, operator, owner); see `docs/observability.md` |
| `ADMIN_TOKEN` | Optional (≥ 16 chars): one shared owner token (signs in as `admin`); with `ADMIN_USERS` unset too, the console and `/api/health?deep=1` are disabled |
| `ALERT_WEBHOOK_URL` | Optional: https chat webhook that receives alert messages (see `docs/observability.md`) |
| `ALERT_CONSOLE_URL` | Optional: your public site URL, for the console link in alert messages |
| `CRON_SECRET` | Optional (≥ 16 chars): lets a scheduler call `/api/alerts/check` without the admin token |
| `ADMIN_LOGIN_MAX_FAILURES` / `ADMIN_LOGIN_WINDOW_MINUTES` | Wrong admin tokens allowed per network per window before it is locked out (default 5 per 15 min) |
| `DEMO_MODE` | `true` runs on in-memory stores with synthetic data; `npm run demo` sets it. Refuses to turn on if real Firebase or Supabase credentials exist (see `docs/demo.md`) |
| `GENERATION_ENABLED` | Hard kill switch: `false`/`0`/`off` stops all generation |
| `DAILY_RUNS_PER_USER` | Runs one email may start per UTC day (default 10) |
| `HOURLY_RUNS_PER_IP` | Runs one IP may start per UTC hour (default 30) |
| `DAILY_RUN_BUDGET` | Runs the whole app may start per UTC day, the cost ceiling (default 300) |
| `CACHE_TTL_HOURS` | How long a clean result is served for the same video (default 168) |
| `RUN_DEADLINE_MS` | Soft per-run deadline; optional work is dropped as it nears (default 250000) |
| `EXPERIMENTS_DISABLED` | `true` forces every user into control, ignoring all experiment settings |
| `DAILY_RUNS_PER_ANON` | Runs one anonymous visitor may start per day, used only by the email-gate experiment (default 3) |
| `HOURLY_FEEDBACK_PER_IP` | Feedback submissions one IP may send per hour (default 30) |
| `SURVEY_ENABLED` | `true` turns on the one-time research survey after a successful export (off by default) |
| `PRICE_TEST_POINTS_USD` | Monthly price points to ask about, e.g. `3,5,8`; unset = no price question (no defaults) |

Copy `.env.local.example` to `.env.local` to get the full list.

## Observability

Every generation is recorded (stage timings, API call counts, fallbacks, outcome) as a
structured log line and, when Supabase is configured, a row in `generation_runs`. Failures
carry a stable error code and a user-facing recovery message.

- `GET /api/health` — public liveness/config check (also flags demo-data mode)
- `/admin/runs` — token-protected console: run outcomes, latency, limits and a pause/resume
  kill switch (audited)
- Guardrails before any paid work: kill switch, per-user daily quota, per-IP hourly limit, global
  daily budget (fails closed), plus a same-video result cache and server-side share links
- Timeouts, bounded retries and a soft per-run deadline on every upstream call
- Experiments (off by default): canary/A-B for the extraction model, vision frame sampling and
  "ask for the email after the result", with sticky assignment, audited allocation changes, a
  stop button, and significance, sample-size and sample-ratio checks in `/admin/experiments`
- Feedback loop: 👍/👎 with reasons, "wrong place" reports, suggestions and places-kept-at-export,
  triaged in `/admin/feedback` and prioritised with RICE in `/admin/backlog`
- Decision gates: evidence required before building accounts or payments (repeat use, remote opens,
  product-market fit, price interest, waitlist, unit economics), live in `/admin/decisions` and
  `/admin/economics`, with decision records in [docs/decisions](docs/decisions/README.md) and the cost
  model in [docs/unit-economics.md](docs/unit-economics.md)
- `supabase/migrations/` (apply all four, in order), `supabase/queries/metrics.sql`,
  `experiments.sql` and `decisions.sql`

Experiment rollout playbook, statistics notes and the feedback process: [docs/experiments.md](docs/experiments.md).
- GA4 funnel events — see the event table in `docs/observability.md`

Details, error codes and the runbook: [docs/observability.md](docs/observability.md).
Product goals and metrics: [docs/product-brief.md](docs/product-brief.md).

## Development

Requires Node 22 or newer (`nvm use` reads `.nvmrc`).

```bash
npm run dev         # local server
npm run lint        # ESLint, zero warnings allowed
npm run typecheck   # tsc --noEmit
npm test            # compiles lib/ + API routes, runs 300+ tests with Node's built-in runner (no extra dependencies)
npm run eval        # golden-set accuracy check of place extraction (offline, free)
npm run ci          # lint + typecheck + test + build: exactly what GitHub Actions runs on every pull request
```

- **Tests** use in-memory fakes for Firestore and Supabase and never touch the network, so they need no keys.
- **The golden-set eval** replays 21 recorded cases through the real extraction code and gates on precision,
  recall and hallucination rate. `npm run eval -- --live` runs the same cases against the real model to compare
  models or prompts (costs money; not in CI). See [`evals/README.md`](evals/README.md).
- **CI** (`.github/workflows/ci.yml`) runs lint, typecheck, tests plus the eval, and the production build.
- **How changes ship:** [`docs/delivery/process.md`](docs/delivery/process.md). **How a release rolls out and
  rolls back:** [`docs/delivery/rollout-runbook.md`](docs/delivery/rollout-runbook.md).

### Docs

| Doc | What's in it |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | How it works, its limits, a queue-and-worker alternative, mapping to platform primitives |
| [`docs/observability.md`](docs/observability.md) | Run tracking, guardrails, error codes, health check, runbook |
| [`docs/experiments.md`](docs/experiments.md) | Experiments, canary ramps, feedback loop |
| [`docs/decisions/`](docs/decisions/README.md) | Decision gates for accounts and payments |
| [`docs/unit-economics.md`](docs/unit-economics.md) | Cost per run and break-even price |
| [`docs/design/admin-console.md`](docs/design/admin-console.md) | Admin console requirements, wireframes, permission model |
| [`docs/demo.md`](docs/demo.md) | Run it with no accounts, a ten-minute walkthrough, and what is real vs synthetic |
| [`docs/user-guide.md`](docs/user-guide.md) | For people using PortalGo |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed, by phase |

## Feedback

On a result page: **Was this list accurate?**, **Wrong place?** on any photo, and **Suggest an improvement**.
Bugs and feature requests: [open an issue](https://github.com/caixiaoqijessica/PortalGo/issues/new/choose).
All of it lands in one triage queue (`/admin/feedback`).

## Deploy on Vercel

1. Push to GitHub
2. Import the repo in [Vercel](https://vercel.com)
3. Add Firebase + optional API keys as env vars
4. Deploy

```bash
npm run build
```

## Project structure

```
app/
  page.tsx              # Landing page (email + video URL)
  places/[id]/          # Extracted places result
  api/generate/         # Places extraction API (records a run per request)
  api/leads/            # Email lead capture
  api/health/           # Health check
  api/alerts/check/     # Scheduled alert evaluation: posts to a chat webhook when something changes
  api/itineraries/[id]/ # Saved lists for cross-device share links
  api/experiments/      # Browser-side experiment arm for a visitor
  api/feedback/         # Ratings, reports, suggestions, export outcomes, survey answers
  api/survey/           # Whether the survey runs, and the visitor's single price point
  admin/                # Token-protected console: runs + kill switch, experiments, feedback, backlog
components/             # Reusable UI components
lib/                    # Extraction pipeline, Firebase, map utils
lib/observability/      # Run tracker, error codes, run store, stats
lib/guardrails/         # Limits, kill switch, Firestore-backed stores
lib/cache/              # URL canonicalisation, result cache, share-link storage
lib/experiments/        # Definitions, sticky assignment, allocation store, result analysis
lib/feedback/           # Feedback validation, storage, RICE scoring, triage summaries
lib/decisions/          # Decision gates: thresholds and evaluation
lib/economics/          # Unit-economics model and cost measurement
lib/survey/             # Survey settings, price assignment, browser eligibility
lib/demo/               # Demo mode: in-memory Firestore and Supabase, synthetic seed data, safety switch
scripts/                # demo.js: the one-command demo launcher
lib/metrics/            # Daily counters for signals the run log can't see
docs/                   # Product brief, architecture, observability, experiments, delivery, design
docs/delivery/          # How we ship (process) and how a release rolls out (runbook)
evals/                  # Golden-set accuracy evaluation of place extraction
tests/                  # Unit, route, pipeline and eval tests (node:test, in-memory fakes)
.github/                # CI workflow, PR and issue templates, Dependabot
supabase/               # Migrations and metric queries
```
