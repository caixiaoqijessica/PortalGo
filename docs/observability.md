# PortalGo observability

How we know whether PortalGo is working, where it breaks, and what it costs.

```
browser ──► /api/generate ──► RunTracker (per request, via AsyncLocalStorage)
                                 │  stage timings · API call counts · issues · outcome
                                 ▼
                       one structured log line  +  one row in Supabase `generation_runs`
                                 │
              ┌──────────────────┼───────────────────┐
              ▼                  ▼                   ▼
   /admin/runs console     SQL (supabase/queries)   GA4 funnel (browser events)
```

## Setup

1. **Create the tables.** Run `supabase/migrations/20261201000000_generation_runs.sql` in the
   Supabase SQL editor (or `supabase db push`). It enables row-level security with no
   policies, so only the server's service-role key can read or write.
2. **Set env vars** (see `.env.local.example`):
   - `SUPABASE_SERVICE_ROLE_KEY` — server only, never `NEXT_PUBLIC_`.
   - `RUN_LOG_HASH_SALT` — any long random string; used to pseudonymise emails.
   - `ADMIN_TOKEN` — at least 16 characters. Unset or shorter = console and deep health
     check are disabled (secure by default).
3. **Price your API calls.** `api_cost_rates` defaults to `0`. Fill in each provider's
   *current* price per call before quoting cost figures.
4. **Register GA4 custom dimensions** (GA4 → Admin → Custom definitions → event-scoped):
   `platform`, `error_code`, `method`, `action`. Without this the parameters are collected
   but not reportable.

Without Supabase the app still works: each run writes one JSON log line (visible in the
Vercel/host log) and nothing else.

## What a run record contains

| Field | Meaning |
|-------|---------|
| `status` | `success` (no fallback used) · `degraded` (finished, but a fallback fired) · `failed` |
| `mode` | `live`, or `mock` when demo data was served (no AI key, or a demo link). Filter mock out of every KPI. |
| `platform` | `tiktok` / `instagram` / `youtube` / `unknown` |
| `failure_stage`, `error_code` | Where and why a failed run stopped (taxonomy below) |
| `stage_ms` | Self-time per stage: `caption`, `vision`, `extract`, `geocode`, `enrich`. Vision runs *inside* caption, so its time is subtracted from caption. |
| `total_ms` | End-to-end server time |
| `places_extracted / geocoded / enriched` | Quality funnel inside a run |
| `used_vision`, `content_richness` | Did the caption suffice, or did we need the expensive path? |
| `api_calls` | Counts of paid or quota-limited calls: `zhipu_chat`, `zhipu_vision`, `vision_frames`, `google_geocode`, `google_places`, `nominatim` |
| `issues` | Non-fatal problems: `{stage, code, count, message}`, max 25 distinct per run |
| `email_hash` | HMAC-SHA256 of the email — repeat-use counting only; never shown in the console |
| `video_url` | The public link submitted (for reproducing failures) |
| `app_version` | Commit SHA on Vercel — compare outcomes across releases (canary check) |

## Error taxonomy

Codes live in `lib/observability/error-codes.ts`; keep them stable because dashboards and
alerts key on them. **Fatal** codes are shown to the user (with a retry hint); **degrading**
and **info** codes are only recorded.

| Code | Severity | First thing to check |
|------|----------|----------------------|
| `LEAD_STORE_FAILED` | fatal | Firebase env vars / Firestore status |
| `LLM_NOT_CONFIGURED` | fatal | `ZHIPU_API_KEY` set in the deployed env? |
| `INSUFFICIENT_SOURCE_TEXT` | fatal | Expected for videos with no caption; spike = scraping broke |
| `NO_PLACES_FOUND` | fatal | Detail says how many candidates the model returned vs kept after the hallucination filter |
| `LLM_RATE_LIMITED` | fatal | Zhipu quota / concurrency |
| `LLM_REQUEST_FAILED` | fatal | Zhipu outage, bad key, network |
| `LLM_BAD_JSON` | fatal | Model returned unparseable output; check model/version change |
| `INTERNAL_ERROR` | fatal | A bug: read `error_message` in the log line |
| `PLATFORM_BLOCKED` | degrading | TikTok returned 401/403/429 to our server |
| `PLATFORM_PARSE_FAILED` | degrading | TikTok page markup changed (or a challenge page) — **highest-risk scraper failure** |
| `VIDEO_PAGE_UNREACHABLE` | degrading | Network, or no metadata from any oEmbed provider |
| `VIDEO_DOWNLOAD_FAILED` | degrading | yt-dlp failing / blocked; is the binary present in the deploy? |
| `FRAME_EXTRACTION_FAILED` | degrading | ffmpeg missing or video unreadable |
| `VISION_FAILED` | degrading | Zhipu vision error or rate limit |
| `GEOCODE_DENIED` | degrading | Google Geocoding API not enabled, key restricted, or quota hit. Each denied query is also a wasted call. |
| `GEOCODE_REQUEST_FAILED` | degrading | Non-OK from Google/Nominatim |
| `GEOCODE_NO_RESULT` | degrading | Some places have no coordinates (shown without a pin) |
| `PLACES_ENRICH_FAILED` | degrading | Places API (New) not enabled / key restricted; body text is in `issues.message` |
| `PERSIST_FAILED` | degrading | Supabase `itineraries` table missing or unreachable (share links) |
| `OEMBED_UNAVAILABLE` | info | Routine oEmbed miss |
| `HIGHLIGHT_FAILED` | info | A per-place blurb couldn't be generated |

Client-side only (GA4, never stored server-side): `NETWORK_ERROR`, `STREAM_INTERRUPTED`.

## Metrics and queries

`supabase/queries/metrics.sql` contains the queries behind the product brief's metrics:
completion/clean-success rate by platform, p50/p95 per stage, top failure reasons,
fallback frequency and geocode coverage, cost per completed run, vision-vs-no-vision cost
and latency, repeat usage, and outcome by release.

### Suggested alert thresholds (starting points — tune after a week of data)

| Signal | Threshold | Why |
|--------|-----------|-----|
| Completion rate (live, 1 h, ≥ 10 runs) | < 80 % | Core promise is failing |
| `PLATFORM_PARSE_FAILED` share of runs | > 20 % in 1 h | Scraper broke |
| `GEOCODE_DENIED` / `PLACES_ENRICH_FAILED` present | any | Config regression; also burns quota |
| p95 total latency | > 120 s | Approaching the 300 s function limit |
| Health check | `status != ok` for 2 checks | Missing config or dependency down |

Alerting itself is not wired yet (Phase 2); today these are checked in `/admin/runs` or SQL.

## GA4 funnel events

All events are sent from the browser through `lib/analytics.ts`. **No emails, URLs or other
personal data are ever included.**

| Event | When | Params |
|-------|------|--------|
| `link_submitted` | A valid link was submitted | `platform`, `is_demo` |
| `email_submitted` | Email accepted and stored | — |
| `generation_started` | Pipeline request sent | `platform` |
| `generation_succeeded` | Result received | `platform`, `places_count`, `geocoded_count`, `duration_ms` |
| `generation_failed` | Error received | `platform`, `error_code`, `retryable`, `duration_ms` |
| `places_viewed` | Result page loaded | `places_count`, `geocoded_count` |
| `place_selection_changed` | A place or "select all" toggled | `action`, `selected_count`, `total_count` |
| `export_opened` | "Save to Google Maps" clicked | `selected_count` |
| `export_completed` | KML / copy / tabs succeeded | `method`, `place_count` |
| `export_failed` | Export threw | `method` |
| `start_over_clicked` | "Start Over" clicked | — |

Funnel (GA4 Explore → Funnel exploration): `link_submitted` → `generation_succeeded` →
`places_viewed` → `export_completed`.
Page views (`page_view`) are collected automatically and cover landing traffic.

There is no share-link feature yet, so there is no share event.

## Health check

`GET /api/health` — public, **no external calls**, safe to ping every minute.

```json
{ "status": "ok | degraded | unavailable", "mode": "live | mock", "version": "a1b2c3d",
  "time": "…", "config": { "firebase": true, "zhipu": true, "googleMapsKey": true,
                           "googlePlacesKey": true, "runLog": true } }
```

- `unavailable` (HTTP 503): Firebase not configured, so generation cannot work.
- `degraded` (HTTP 200): serving **mock/demo data** because `ZHIPU_API_KEY` is missing — a
  silent production failure that a plain "is it up" check would miss.
- Only booleans are exposed — never values.

`GET /api/health?deep=1` with `Authorization: Bearer <ADMIN_TOKEN>` also pings Firestore and the
run-log table (4 s timeout each) and returns per-check latency. Use it for synthetic checks,
not high-frequency pings.

### Uptime monitor (manual step — needs an account)

1. Create a free monitor in UptimeRobot, Better Stack or similar.
2. URL: `https://<your-domain>/api/health`, interval 1–5 min.
3. Alert when the response is not HTTP 200 **or** the body does not contain `"status":"ok"`
   (this also catches mock-mode `degraded`).
4. Optional second monitor on `?deep=1` with the bearer header, every 15 min.

## Admin console

`/admin/runs` (not linked anywhere, `noindex`): summary cards (runs, completion, clean
success, p50/p95), top failures, fallbacks used, stage latency, and a filterable table
(window, status, failed stage, platform, live vs demo).

Security model:
- Disabled (404) unless `ADMIN_TOKEN` is set to ≥ 16 characters.
- Sign-in compares the token in constant time and stores only an HMAC-derived value in an
  `httpOnly`, `SameSite=Strict`, `/admin`-scoped cookie (8 h). The token itself never reaches
  the browser.
- Reads use the service-role key on the server; email hashes are never selected.
- Known limit: no login rate limiting yet. Use a long random token (e.g. `openssl rand -hex 24`).

## Privacy and retention

- Emails are stored only as HMAC hashes in the run log (plain emails remain in the Firestore
  `leads` collection, as before).
- `video_url` is the public link the user submitted; it is visible only in the admin console.
- Error messages are scrubbed for `key=`/`token=` query params and `Bearer` tokens and capped
  at 300 characters.
- Keep 90 days: run the delete statement at the bottom of `metrics.sql` monthly.

## Runbook: "it's not working"

1. `/api/health` — `unavailable` or `degraded`? Fix config first.
2. `/admin/runs` → last 24 h → filter `failed`. Which stage and code dominate?
3. Open one failed row: the `issues` column shows the root cause chain (e.g.
   `vision · VIDEO_DOWNLOAD_FAILED` followed by `extract · INSUFFICIENT_SOURCE_TEXT`).
4. Match the code in the table above, fix, then confirm the next runs are `success`.
5. Compare `app_version` before/after a deploy to decide on rollback.

## Known gaps (next phase)

- No timeouts or retries on external calls; a hung call can run to the 300 s limit.
- `/api/debug/extract` is still public in production; gate it with the admin helpers.
- No rate limiting or budget kill switch on `/api/generate`.
- `generationCount` in Firestore still counts attempts, not successes.
- Google geocoding keeps trying every query variant after a `REQUEST_DENIED`; stopping after the
  first denial would save wasted calls (visible today as `google_geocode` counts).
- Sentry / alert routing not wired (needs an account and DSN).
- The `itineraries` table for share links has no migration yet.
