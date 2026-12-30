# PortalGo observability and guardrails

How we know whether PortalGo is working, where it breaks, what it costs, and how it protects
itself from runaway cost and abuse.

```
browser ──► /api/generate
              │  1 kill switch (env or console)         ─► refuse: 503 GENERATION_PAUSED
              │  2 result cache (same video)            ─► serve instantly, no quota, no cost
              │  3 quota + IP limit + daily budget      ─► refuse: 429 / 503 (fails closed)
              ▼
          pipeline in a RunTracker (stage timings · API call counts · issues · deadline)
              │   timeouts + retries on every upstream call
              ▼
   structured log line  +  row in Supabase `generation_runs`  +  list saved in Firestore
              │
   ┌──────────┼──────────────────┐
   ▼          ▼                  ▼
/admin/runs   SQL (supabase/     GA4 funnel
console       queries)           (browser events)
```

## Setup

1. **Run all three migrations** in the Supabase SQL editor, in order:
   `supabase/migrations/20261201000000_generation_runs.sql`, then
   `20261202000000_run_guardrails.sql` (adds the `rejected` status and `cache_hit`), then
   `20261203000000_experiments_feedback.sql` (experiment arms, saved-list id and subject id on runs,
   plus the `feedback_events` and `backlog_items` tables). Row-level security is on with no
   policies, so only the server's service-role key can read or write.
2. **Set env vars** (see `.env.local.example`):
   - `SUPABASE_SERVICE_ROLE_KEY` — server only, never `NEXT_PUBLIC_`.
   - `RUN_LOG_HASH_SALT` — any long random string; pseudonymises emails and IPs.
   - `ADMIN_USERS` and/or `ADMIN_TOKEN` — who may use the console ([users and roles](#admin-users-and-roles)).
     `ADMIN_TOKEN` (at least 16 characters) still works and signs in as the owner `admin`. With neither set,
     the console, the deep health check and the debug endpoint are all disabled (secure by default).
   - Optional guardrail knobs (below).
   - Optional alerting ([Alerts](#alerts-from-thresholds-to-a-message)): `ALERT_WEBHOOK_URL` (an https
     chat webhook), `ALERT_CONSOLE_URL` (your site's public URL, for the link in messages) and
     `CRON_SECRET` (lets a scheduler call the check without holding the admin token).
   - Optional sign-in lockout knobs (see [Admin console](#admin-console)): `ADMIN_LOGIN_MAX_FAILURES`
     (default 5) and `ADMIN_LOGIN_WINDOW_MINUTES` (default 15).
3. **Add Firestore TTL policies** (Firebase console → Firestore → TTL) on the `expireAt` field for the
   collections `usage_counters`, `result_cache` and `itineraries`. Until then old documents are
   simply ignored on read, not deleted.
4. **Price your API calls.** `api_cost_rates` defaults to `0`. Fill in each provider's *current*
   price per call before quoting cost figures.
5. **Register GA4 custom dimensions** (GA4 → Admin → Custom definitions → event-scoped):
   `platform`, `error_code`, `method`, `action`, `is_demo`, `exp_email_gate`, `position`,
   `feedback_type`, `rating`. Without this the parameters are collected but not reportable.

Without Supabase the app still works: each run writes one JSON log line (visible in the
Vercel/host log) and nothing else.

## Guardrails

Checked in this order, before any paid work starts. Cache hits and demo links bypass 3.

| # | Guardrail | Refusal | HTTP | Default |
|---|-----------|---------|------|---------|
| 1 | Kill switch: `GENERATION_ENABLED=false` (hard) or the console toggle | `GENERATION_PAUSED` | 503 | on |
| 2 | Result cache: same video again is free | — | 200 | 7 days |
| 3a | Per-IP rate limit | `RATE_LIMITED` | 429 | 30 / hour |
| 3b | Per-user daily quota (by email) | `DAILY_QUOTA_EXCEEDED` | 429 | 10 / day |
| 3b′ | Anonymous visitor quota (email-after-result experiment only; ids are easy to rotate) | `DAILY_QUOTA_EXCEEDED` | 429 | 3 / day |
| 3c | Global daily budget (cost ceiling), shared with trip imports | `CAPACITY_REACHED` | 503 | 300 / day |

Trip imports run in the background (`lib/trips/import.ts`) with 1, 2, 3c and a monthly allowance per account
(`TRIP_ALLOWANCE_REACHED`, default 60 videos, `TRIP_VIDEOS_PER_MONTH`) instead of 3a and 3b. A refusal is recorded on
the video. Their runs have `goal` = `trip_import` and no subject hash, so they count for cost but not for repeat use.

The defaults are **starting points, not numbers from usage data**. Tune them from query 8 in
`metrics.sql` once there is traffic. Limits reset at UTC boundaries; refusals carry `Retry-After`.

Rules worth knowing:
- **Fails closed.** If the counters can't be checked (Firestore down) the request is refused with
  `GUARDRAIL_CHECK_FAILED` instead of starting unmetered paid work. The kill-switch *flag* read
  fails open, because a flaky flag read shouldn't pause the whole app (and the counter check that
  follows is what protects cost).
- **Refunds.** A slot is returned when the run failed for a reason that isn't the user's: LLM or
  network failures, a missing key, hitting the deadline. It is kept when the *video* was the
  problem (`NO_PLACES_FOUND`, `INSUFFICIENT_SOURCE_TEXT`), because the work was done.
- **Demo links** and mock output don't use quota.
- **Generation count** (Firestore `leads.generationCount`) now increments only when the user
  actually received a result (including cache hits), not on every attempt.
- Counters are atomic: one Firestore transaction checks every limit and increments all of them,
  so concurrent requests can't slip past a limit.
- Counter keys hold only HMAC hashes of the email and IP.
- **IP trust.** The IP comes from `x-forwarded-for`, which Vercel sets itself. Behind any other
  proxy a client could spoof it; configure the proxy to overwrite the header.

### Kill switch in the console

`/admin/runs` → **Controls**: shows running/paused and why, runs started today vs the budget, the
configured limits, and a pause/resume button.

- **Pausing** needs the operator role, the confirmation tick and **a reason** (3+ characters). It can be
  **timed** (15 minutes, 1, 4 or 24 hours) so a forgotten pause can't become permanent; the default is
  "until I resume it". A timed pause ends by itself: the flag is judged against the clock every time it is
  read, so it works even while nothing else is happening, and the console says "ended by itself at 12:05 UTC".
- **Resuming** needs the operator role only and no reason: the safe direction should be easy.
- Every change is written to `admin_audit` with **who** made it, **why**, and the state **before and after**,
  and shown under "Recent changes".
- **Undo** appears on a change when it can be reversed safely ([rules](#undo)).
- If it was paused with the `GENERATION_ENABLED` environment variable, the console says so and can't override
  it, and no timer can lift it.
- Every action re-checks the signed-in person's session AND role itself, because server actions are
  public endpoints.

## Reliability: timeouts, retries and the degradation ladder

Every upstream call has a hard timeout; transient failures (network errors, timeouts, 408/429/5xx)
get bounded retries with exponential backoff and jitter. Retries are recorded as `UPSTREAM_RETRIED`
(info, so a flaky dependency is visible without degrading the run).

| Call | Timeout | Retries |
|------|---------|---------|
| LLM extraction / highlight (Zhipu) | 45 s | 1 |
| Vision model (up to 20 frames) | 60 s | 0 (falls back across models) |
| Google geocoding / Places | 8 s / 10 s | 1 |
| Nominatim | 10 s | 0 (strict usage policy) |
| TikTok page / oEmbed | 12 s / 8 s | 0 |
| yt-dlp download / ffmpeg | 90 s / 60 s | 0 |

**Soft deadline** (`RUN_DEADLINE_MS`, default 250 s; the platform kills the function at 300 s and
would leave no result and no log). Optional work is dropped as time runs out:
- Not enough time left for the vision fallback (< 100 s) → skipped, `DEADLINE_EXCEEDED` recorded.
- Not enough time to start extraction (< 50 s) → fails cleanly, slot refunded.
- Out of time while looking up places (< 25 s) → remaining places are returned by name (with the
  video's own blurb) but without map pin or details; run is `degraded`, not `failed`.

**Stop paying for doomed calls.** After Google geocoding or Places is denied (API off, key
restricted, quota), the rest of that run skips Google instead of repeating the failure for every
query and place (`GEOCODE_DENIED` / `PLACES_ENRICH_FAILED` are recorded once).

**The ladder**, best to worst: full result → fallback geocoder (Nominatim) → names without
details → caption-only (no vision) → clean failure with a retry hint. A run that used any fallback
is `degraded`, so quality problems are measured rather than hidden. Demo data is never used to
paper over a real failure: in production a missing AI key fails loudly (`LLM_NOT_CONFIGURED`) for
real links, and sample output is always labelled "Demo data" in the UI.

## Result cache and share links

- A finished list is saved in Firestore (`itineraries/{id}`, 30 days) so share links work across
  devices: the page asks `GET /api/itineraries/:id` when the browser doesn't have the list.
- The same video pasted in a different form (`youtu.be/ID`, `watch?v=ID`, `shorts/ID`, TikTok
  with tracking params, Instagram `reel`/`p`…) maps to one key, so it is served from cache
  (`result_cache`, `CACHE_TTL_HOURS`) with no pipeline work, no quota and no paid calls.
- **Only clean successes are cached.** A degraded result isn't pinned for days; retrying may do
  better. It is still saved for sharing.
- Bump `PIPELINE_VERSION` in `lib/cache/result-store.ts` whenever extraction logic or prompts
  change, so stale results aren't served.
- Cached place details (hours, ratings) can age up to the TTL; that is the trade-off for cost.
- Ids are random UUIDs and lists contain only public data (no email).
- **Share links from accounts** (`/s/{shareId}`) are separate: they point at the owner's saved copy and last until
  the owner stops sharing, not 30 days. Design and privacy rules: `docs/accounts.md` → Sharing. Counters in
  `metric_counters`: `list_shared`, `share_stopped`, `shared_list_opened`, `shared_list_saved`.
- **Public profiles** (`/u/{handle}`) list some of a person's share links. Counters: `profile_published` (a
  profile went from off to on) and `profile_opened` (a profile page was served). Showing an unshared list on a
  profile shares it, so it also counts as `list_shared`. Design: `docs/accounts.md` → Profiles.
- **Trips** (decision 0003). Counters: `trip_created`, `trip_videos_added` (a batch added at least one new video),
  `trip_invite_created` and `trip_joined`. Store failures are logged as `trips_store_failed` with the operation and the database's
  error code only.

## What a run record contains

| Field | Meaning |
|-------|---------|
| `status` | `success` (no fallback) · `degraded` (result, but a fallback fired) · `failed` · `rejected` (a guardrail refused it; **not** a reliability failure, so rates exclude it) |
| `mode` | `live`, or `mock` when demo data was served. Filter mock out of every KPI. |
| `cache_hit` | Served from the result cache: no pipeline work, no paid calls |
| `platform` | `tiktok` / `instagram` / `youtube` / `unknown` |
| `failure_stage`, `error_code` | Where and why a failed run stopped; `failure_stage` is null for rejections |
| `stage_ms` | Self-time per stage: `caption`, `vision`, `extract`, `geocode`, `enrich` (vision is subtracted from caption) |
| `total_ms` | End-to-end server time |
| `places_extracted / geocoded / enriched` | Quality funnel inside a run |
| `used_vision`, `content_richness` | Did the caption suffice, or did we need the expensive path? |
| `api_calls` | Counts of paid or quota-limited calls: `zhipu_chat`, `zhipu_vision`, `vision_frames`, `google_geocode`, `google_places`, `nominatim`, plus `compute_seconds` (the run's duration in seconds, added when it finishes, so serverless time can be priced like any other cost) |
| `issues` | Non-fatal problems: `{stage, code, count, message}`, max 25 distinct per run |
| `email_hash` | HMAC-SHA256 of the email, for repeat-use counting; never shown in the console |
| `video_url` | The public link submitted (for reproducing failures) |
| `app_version` | Commit SHA on Vercel, to compare outcomes across releases |
| `experiments` | Arms of the experiments that were *running*, e.g. `{"extraction_model": {"variant": "treatment", "params": {"model": "…"}}}`; empty when none |
| `itinerary_id` | The saved list this run produced; joins feedback (thumbs, reports, export outcome) to the run |
| `subject_hash` | HMAC of whoever started the run: the email hash, or the visitor hash before an email is known |

## Error taxonomy

Codes live in `lib/observability/error-codes.ts`; keep them stable because dashboards and alerts
key on them. **Fatal** and **reject** codes are shown to the user; **degrading** and **info** are
only recorded.

| Code | Severity | First thing to check |
|------|----------|----------------------|
| `GUARDRAIL_CHECK_FAILED` | fatal | Firestore reachable? (guardrails fail closed) |
| `LLM_NOT_CONFIGURED` | fatal | `ZHIPU_API_KEY` set in the deployed env? |
| `VIDEO_UNREADABLE` | fatal | The site gave no title, author, caption or on-screen text: private, deleted, or it refuses our server. A spike on one platform = we are blocked there (look for `PLATFORM_BLOCKED`) |
| `INSUFFICIENT_SOURCE_TEXT` | fatal (video's fault) | Expected for videos with no caption; a spike = scraping broke |
| `NO_PLACES_FOUND` | fatal (video's fault) | Detail says candidates returned vs kept after the hallucination filter |
| `LLM_RATE_LIMITED` | fatal | Zhipu quota / concurrency |
| `LLM_REQUEST_FAILED` | fatal | Zhipu outage, bad key, timeout (after the retry) |
| `LLM_BAD_JSON` | fatal | Model returned unparseable output; check model/version change |
| `INTERNAL_ERROR` | fatal | A bug: read `error_message` in the log line |
| `GENERATION_PAUSED` | reject | Kill switch: console flag or `GENERATION_ENABLED` |
| `CAPACITY_REACHED` | reject | Daily budget hit; raise it or investigate why |
| `DAILY_QUOTA_EXCEEDED` | reject | One user hit their daily limit |
| `RATE_LIMITED` | reject | One IP hit its hourly limit |
| `TRIP_ALLOWANCE_REACHED` | reject | One account used its trip videos for the month |
| `DEADLINE_EXCEEDED` | degrading | Run hit its soft deadline; check slow stages in `stage_ms` |
| `LEAD_STORE_FAILED` | degrading | Usage counter on `leads` couldn't be updated |
| `LIST_SAVE_FAILED` | degrading | A signed-in person's finished list couldn't be saved to their account (the list was still delivered; the page offers Save). A full account (100 lists) is not recorded as a fault |
| `PLATFORM_BLOCKED` | degrading | TikTok returned 401/403/429 to our server |
| `PLATFORM_PARSE_FAILED` | degrading | TikTok markup changed (or a challenge page): **highest-risk scraper failure** |
| `VIDEO_PAGE_UNREACHABLE` | degrading | Network, or no metadata from any oEmbed provider |
| `VIDEO_DOWNLOAD_FAILED` | degrading | yt-dlp failing / blocked / timed out; is the binary in the deploy? |
| `FRAME_EXTRACTION_FAILED` | degrading | ffmpeg missing, timed out, or video unreadable |
| `VISION_FAILED` | degrading | Zhipu vision error or rate limit |
| `GEOCODE_DENIED` | degrading | Google Geocoding API not enabled, key restricted, or quota hit |
| `GEOCODE_REQUEST_FAILED` | degrading | Non-OK from Google/Nominatim |
| `GEOCODE_NO_RESULT` | degrading | Some places have no coordinates (shown without a pin) |
| `PLACES_ENRICH_FAILED` | degrading | Places API (New) not enabled / key restricted; body text is in `issues.message` |
| `PERSIST_FAILED` | degrading | The list couldn't be saved to Firestore (share links) |
| `UPSTREAM_RETRIED` | info | A transient failure was retried successfully; frequent = flaky dependency |
| `CACHE_UNAVAILABLE` | info | Cache read failed; treated as a miss |
| `OEMBED_UNAVAILABLE` | info | Routine oEmbed miss |
| `HIGHLIGHT_FAILED` | info | A per-place blurb couldn't be generated |

Client-side only (GA4, never stored server-side): `NETWORK_ERROR`, `STREAM_INTERRUPTED`.

## Run references

Every error a user sees ends with a short code, for example
`We couldn't start your request just now. Please try again in a moment. (Reference: 1a2b3c4d)`.
It is the first 8 characters of that run's id, so support can find the exact run without asking for an
email or a screenshot.

- **Where it appears:** the error message on the landing page; the `ref` field of a refusal (the plain
  JSON answer for a paused, rate-limited or over-capacity request); the `ref` of an in-stream `error` line;
  and a `{"type":"started","ref":…}` line that is the *first* thing every pipeline stream sends, so a
  connection that drops mid-run still has a reference to show. Cache hits do no work and have none.
- **Finding the run:** `/admin/runs` → **Find by reference** (paste the code or the whole message; it
  ignores the other filters and looks back 30 days). The table also has a **Ref** column. Without
  Supabase the same id is in the run's log line as `run_id`.
- **Privacy:** it is only the front of a random id. It says nothing about the person, the video or the
  system, and users can quote it freely.
- **How it works:** the lookup is a range over the primary key (`id >= ref-0000-… and id <= ref-ffff-…`),
  so there's no extra column or migration. 8 hex characters can collide in principle; the console lists
  every match with its time, which is enough to pick the right one at this scale.
- Older clients ignore the new `started` line, and an older server just omits `ref`, so the two can be
  deployed in either order.

## Metrics and queries

`supabase/queries/metrics.sql` holds the queries behind the product brief's metrics: completion and
clean-success rate by platform, p50/p95 per stage, top failure reasons, fallback frequency and
geocode coverage, cost per completed run, vision-vs-no-vision cost, repeat usage, outcome by
release, **refusals per day, daily budget burn, and cache hit rate and savings**. Reliability
queries exclude `rejected` runs.

### Suggested alert thresholds (starting points; tune after a week of data)

| Signal | Threshold | Why |
|--------|-----------|-----|
| Completion rate (live, attempted, 1 h, ≥ 10 runs) | < 80 % | Core promise is failing |
| `PLATFORM_PARSE_FAILED` share of runs | > 20 % in 1 h | Scraper broke |
| `GEOCODE_DENIED` / `PLACES_ENRICH_FAILED` present | any | Config regression |
| Daily budget burn (query 8b) | > 80 % of `DAILY_RUN_BUDGET` | About to refuse real users |
| `CAPACITY_REACHED` or `GUARDRAIL_CHECK_FAILED` | any | Users are being turned away |
| p95 total latency | > 120 s | Approaching the soft deadline |
| Health check | `status != ok` for 2 checks | Missing config or dependency down |

### Alerts: from thresholds to a message

These thresholds are evaluated by code (`lib/observability/alerts.ts`) in two places that always agree:
the **status banner** at the top of `/admin/runs` (live, no setup), and a **scheduled check** that posts
to a chat webhook when something changes.

**Setup (manual: needs a webhook and a scheduler)**
1. Create an incoming webhook in Slack (or any chat tool that accepts `{"text": …}`; Discord-style
   `{"content": …}` is sent too). Set `ALERT_WEBHOOK_URL` to it. **https only**; anything else is
   ignored. The URL is a secret: it is never logged, returned or put in an error message.
2. Set `ALERT_CONSOLE_URL` to your site's public address so messages link to `/admin/runs`.
3. Call `GET` or `POST /api/alerts/check` every 5-15 minutes with
   `Authorization: Bearer <an operator or owner token, or CRON_SECRET>`. Disabled (404) until one is set.
   Any scheduler works:
   - **Vercel Cron:** a `crons` entry in `vercel.json` with `"path": "/api/alerts/check"`, plus a
     `CRON_SECRET` env var (Vercel sends it as the bearer token itself). Check your plan's cron limits:
     free plans have limited frequency, in which case use one of the next two.
   - **GitHub Actions:** a workflow on `schedule:` that runs
     `curl --fail-with-body -sS -X POST -H "Authorization: Bearer $TOKEN" "$URL"` with both stored as
     repository secrets. Scheduled runs can be delayed, and GitHub pauses them in a repository with no
     activity for 60 days.
   - **An uptime monitor** that can send a header, pointed at the same URL.
4. Try it: `curl -sS -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-domain>/api/alerts/check`
   returns a report (`active`, `skipped`, `notified`, `resolved`, `webhook`, `warnings`). To see a message
   without breaking anything, lower `DAILY_RUN_BUDGET` below today's count in a preview deployment.

**What gets sent, and when**
- One message when an alert **starts**, a **reminder every 6 hours** while it lasts, and one when it
  **clears**. Calling the check twice in a row sends nothing the second time: what has been announced is
  remembered in Firestore (`config/alerts`), so two schedulers can't double up.
- The **health** alert waits for 2 consecutive bad checks (one failed ping is noise); the others fire on the
  first. Rate alerts need at least 10 attempted live runs in the last hour, so one failure in two runs
  isn't an incident. Demo runs are ignored, and so are requests a quota refused (that's the system
  working).
- Messages contain counts, error codes and percentages only: no emails, links or video URLs.

**Failure policy (on purpose)**
- If the **webhook fails**, nothing is marked as sent, so the next check tries again.
- If a **data source can't be read** (run log, budget counter), the rules that need it are reported as
  *not judged*, never as "all clear", and an alert that was open stays open instead of being announced
  as resolved. The banner says "Can't confirm all clear".
- If the **alert state can't be read or kept** (no Firebase, Firestore down), it does not send, because a
  message every few minutes is worse than a late one. The warning says why.

**Limits.** The check looks at the last hour, so a very quiet product (under 10 runs an hour) is not judged
on rates; rely on the banner and on the health, budget and config alerts, which don't need volume. It
alerts on what's measurable from the run log and counters, not on a site that is entirely down: pair it with
an uptime monitor on `/api/health`. Thresholds are constants in `alerts.ts`; change them there.

## GA4 funnel events

Sent from the browser through `lib/analytics.ts`. **No emails, URLs or other personal data are
ever included.**

| Event | When | Params |
|-------|------|--------|
| `link_submitted` | A valid link was submitted | `platform`, `is_demo` |
| `email_submitted` | Email accepted and stored | — |
| `generation_started` | Pipeline request sent | `platform` |
| `generation_succeeded` | Result received | `platform`, `places_count`, `geocoded_count`, `duration_ms` |
| `generation_failed` | Error received (includes refusals) | `platform`, `error_code`, `retryable`, `duration_ms` |
| `places_viewed` | Result page loaded | `is_demo`, `places_count`, `geocoded_count`, `shared` (opened from a share link) |
| `place_selection_changed` | A place or "select all" toggled | `action`, `selected_count`, `total_count` |
| `export_opened` | "Save to Google Maps" clicked | `selected_count` |
| `export_completed` | KML / copy / tabs succeeded | `method`, `place_count` |
| `export_failed` | Export threw | `method` |
| `start_over_clicked` | "Start Over" clicked | — |
| `experiment_exposure` | Visitor first sees their email-gate arm (once per session, only while running) | `experiment`, `variant` |
| `email_gate_shown` / `email_gate_dismissed` | Email asked for at export (treatment arm) / closed without submitting | `position` |
| `feedback_submitted` | A rating, report, suggestion or survey answer was sent (never the text) | `feedback_type`, `rating` |
| `list_opened` | A saved list was opened | `source` (`session` / `local` = this browser; `server` / `supabase` = **not** in this browser; `account` = the person's saved copy; `shared` = from someone's share link, with `named`), `is_demo` |
| `survey_shown` / `survey_answered` | The research survey appeared / one of its questions was answered | `survey` (`pmf` / `price`), `answer`, `price_usd` |
| `waitlist_joined` | An email was left for a possible paid plan | `price_usd` |
| `sign_in_started` / `sign_in_succeeded` / `sign_in_failed` | Account sign-in (only when accounts are on) | `method` (`google` / `apple` / `email_link` / `password` / `demo`), `error_code` on failure (the provider's `auth/...` code, never an email) |
| `sign_out` | Signed out | `everywhere` (true for "all devices") |
| `list_saved` | A list was saved to the account | `source` (`auto` after generating / `button` on the list page) |
| `lists_claimed` | Lists from this browser were added to the account | `count`, `expired_count`, `shared_count` |
| `account_exported` / `account_deleted` | Data download / account deletion | — |
| `share_opened` | The Share window was opened | `kind` (`account` = lasting link / `plain` = the list's 30-day link / `forward` = re-sharing a share link), `from` |
| `share_link_created` | A lasting share link was created | `show_name` |
| `share_link_copied` | A link was copied or sent through the phone's share sheet | `method` (`copy` / `native`), `kind` |
| `share_name_toggled` / `share_plan_toggled` / `share_stopped` | "Show my name" changed / "Include my day plan" changed / a link was turned off | `on` |
| `shared_list_saved` | Someone saved a list from a share link to their account | `source` |
| `trip_started` / `trip_videos_submitted` / `trip_place_voted` / `trip_invite_copied` / `trip_invite_accepted` | Planning a trip (only when trips are on) | `count` (videos), `rating` (`want` / `maybe` / `skip`) |
| `profile_viewed` | A public profile was opened | `lists_count` |
| `profile_saved` | The owner saved profile settings or turned the profile on or off | `public`, `has_name`, `has_bio` |
| `profile_list_toggled` | A list was put on or taken off the profile | `on`, `newly_shared` |
| `profile_link_copied` | A profile link was copied or sent through the share sheet | `method` (`copy` / `native`), `own` |

`email_submitted` also carries `position` (`before_result` | `at_export`). While the email-gate
experiment is running, every event additionally carries `exp_email_gate` = `control` | `treatment`.
See `docs/experiments.md` for how to analyse them.

Funnel (GA4 Explore → Funnel exploration): `link_submitted` → `generation_succeeded` →
`places_viewed` → `export_completed`. Page views are collected automatically. Sharing funnel:
`share_opened` → `share_link_created` → `share_link_copied` → (recipient) `list_opened` with `source=shared` →
`shared_list_saved`. Profile funnel: `profile_saved` (with `public=true`) → `profile_link_copied` → (visitor)
`profile_viewed` → `list_opened` with `source=shared` → `shared_list_saved`.

## Health check

`GET /api/health` — public, **no external calls**, safe to ping every minute.

```json
{ "status": "ok | degraded | unavailable", "mode": "live | mock", "version": "a1b2c3d",
  "time": "…", "config": { "firebase": true, "zhipu": true, "googleMapsKey": true,
                           "googlePlacesKey": true, "runLog": true } }
```

- `unavailable` (HTTP 503): Firebase not configured, so generation cannot work.
- `degraded` (HTTP 200): serving **mock/demo data** because `ZHIPU_API_KEY` is missing — a silent
  production failure a plain "is it up" check would miss.
- Only booleans are exposed, never values.

`GET /api/health?deep=1` with `Authorization: Bearer <any admin user's token>` also pings Firestore and the
run-log table (4 s timeout each) and returns per-check latency. Use it for synthetic checks.

### Uptime monitor (manual step: needs an account)

1. Create a free monitor in UptimeRobot, Better Stack or similar.
2. URL: `https://<your-domain>/api/health`, interval 1–5 min.
3. Alert when the response is not HTTP 200 **or** the body doesn't contain `"status":"ok"`.
4. Optional second monitor on `?deep=1` with the bearer header, every 15 min.

## Admin console

The admin area has six pages (all `noindex`, all behind the same sign-in): `/admin/runs` (this
section), `/admin/experiments`, `/admin/feedback` and `/admin/backlog` (see `docs/experiments.md`),
and `/admin/decisions` and `/admin/economics` (see `docs/decisions/` and `docs/unit-economics.md`).

`/admin/runs` (not linked anywhere): the **Controls** panel above, summary cards
(attempted runs, completion, clean success, p50/p95, cache hits, refusals), top failures, refusals,
fallbacks used, stage latency, and a filterable table (window, status, failed stage, platform, live
vs demo). At the very top is the **status banner**: "All clear", or the alerts that are active right now
with their numbers (the same rules as the scheduled alert check), or "Can't confirm all clear" when a
data source couldn't be read. **Find by reference** looks up a run a user quoted.

### Admin users and roles

One shared token meant everyone was the same person: the audit log couldn't say who changed what, and a
read-only colleague could pause production. Each person now has their own token and a role.

```
ADMIN_USERS="alice:owner:<token>,bob:operator:<token>,carol:viewer:<token>"
```

Entries are separated by commas or new lines. A name is lower-case letters, digits, `_` or `-` (up to 32); a
token is at least 16 characters and must be unique (`openssl rand -hex 24`); the role is `viewer`, `operator`
or `owner`. A malformed entry is **ignored and listed to owners on the Controls panel**, never with its token,
so a typo can't quietly create a weak account. `ADMIN_TOKEN` keeps working as the owner `admin`.

| | Viewer | Operator | Owner |
|---|:-:|:-:|:-:|
| View runs, experiments, feedback, economics, decisions | ✔ | ✔ | ✔ |
| Triage feedback, edit the backlog | | ✔ | ✔ |
| Pause / resume generation, and undo | | ✔ | ✔ |
| Experiment share up to 50 % (and stop) | | ✔ | ✔ |
| Experiment share **above 50 %** | | | ✔ |
| Deep health check (Bearer) | ✔ | ✔ | ✔ |
| Alert check, debug extract (Bearer) | | ✔ | ✔ |

How it holds up:
- The session cookie is `name.signature`, where the signature is keyed by **that user's token**. Editing the
  name, borrowing another user's signature or inventing a user all fail.
- **The role is never read from the cookie.** It is looked up from configuration on every request, so
  demoting someone takes effect on their next click, and removing a user or rotating their token signs
  them out everywhere.
- A viewer sees the pages without the forms; the server refuses the action anyway.
- Every sign-in is logged with the user's name and role (never the token).

### Changing things safely

- **A reason is required** to pause, and to start or change an experiment; it is optional to resume or stop.
  Rule of thumb: the dangerous direction needs a sentence, the safe direction doesn't.
- **Experiment changes take two steps.** *Review change* validates and then shows what the change does in plain
  words (who is affected, what is reversible, the old → new settings, warnings such as a step much bigger than
  the suggested ramp). Only *Apply change* saves. The server re-checks everything on apply, so skipping the
  review screen doesn't skip any rule.
- **Above 50 %** the owner role is required and the experiment's name must be typed in full. A checkbox is
  too easy to tick without reading.

### Undo

*Recent changes* shows an **Undo** button on a change only when it is safe. Undo is deliberately narrow,
because a careless undo is itself a misoperation:

- only the **latest** change to each target (the kill switch, or one experiment): history is unwound in order;
- only while the current value is **still what that change set**. If another admin, or a hand edit in the
  database, touched it since, undoing would overwrite something nobody chose to, so it is refused;
- an **undo can't be undone** (make the change again), so the log reads as a straight line;
- changes made before undo existed have no recorded "before", so they can't be undone.

Applying an undo is an ordinary audited change by whoever clicked, linked to the original, and it needs the same
role as making that change by hand: an operator can't undo their way to an experiment above 50 %.

### Security model
- Disabled (404) unless at least one admin user is configured.
- Sign-in compares the token in constant time against every user (no early exit) and stores only an
  HMAC-derived value in an `httpOnly`, `SameSite=Strict`, `/admin`-scoped cookie (8 h). The token never
  reaches the browser.
- Reads use the service-role key on the server; email hashes are never selected.
- `/api/debug/extract` (runs yt-dlp, ffmpeg and paid vision calls) returns 404 in production unless
  called with an operator or owner token as `Authorization: Bearer <token>`; local development stays open.
- **Sign-in lockout:** after 5 wrong tokens from one network within 15 minutes
  (`ADMIN_LOGIN_MAX_FAILURES`, `ADMIN_LOGIN_WINDOW_MINUTES`), further attempts from it are refused
  **without looking at the token**, so guesses learn nothing, even a correct one. Networks are counted
  separately (an attacker can't lock the operator out from elsewhere); only a hash of the IP is stored
  or logged. If Firestore is down the attempt is let through and logged, because failing closed would
  lock the operator out during the very outage they are investigating; the token still protects the
  console. Covers the sign-in form only: Bearer endpoints (deep health, the alert check, the debug
  endpoint) aren't rate limited, so keep the token long (`openssl rand -hex 24`).

## Privacy and retention

- Emails are stored only as HMAC hashes in the run log and counter keys (plain emails remain in
  the Firestore `leads` collection, as before). IPs are stored only as hashes, in counter keys.
- `video_url` is the public link the user submitted; visible only in the admin console.
- Error messages are scrubbed for `key=`/`token=` query params and `Bearer` tokens, capped at 300 chars.
- Keep 90 days of run rows: run the delete statement at the bottom of `metrics.sql` monthly.

## Runbook

**"It's not working"**
0. A user quoted a reference like `(Reference: 1a2b3c4d)`? Paste it into `/admin/runs` → **Find by
   reference** and go straight to step 4 with that run.
1. `/api/health`: `unavailable` or `degraded`? Fix config first. The status banner on `/admin/runs` has
   already told you which alerts are active.
2. `/admin/runs` → Controls: is generation paused, or is the daily budget used up?
3. Runs table → last 24 h → filter `failed`. Which stage and code dominate?
4. Open one failed row: `issues` shows the root-cause chain (e.g. `vision · VIDEO_DOWNLOAD_FAILED`
   then `extract · INSUFFICIENT_SOURCE_TEXT`). Match the code in the table above.
5. Compare `app_version` before/after a deploy to decide on rollback.

**"Costs are spiking"**
1. Pause generation from the console (confirmation and a reason; consider a timed pause), then investigate.
   Pressed the wrong thing? **Undo** is on the change under *Recent changes*.
2. Query 8 (who is being refused) and 8b (budget burn); query 5 for cost per run.
3. Lower `DAILY_RUN_BUDGET` / `DAILY_RUNS_PER_USER` / `HOURLY_RUNS_PER_IP` and redeploy.

## Known gaps

- Alert delivery needs a webhook and a scheduler that someone has to set up (see
  [Alerts](#alerts-from-thresholds-to-a-message)); until then the banner is the only alerting. Sentry
  isn't wired (needs an account and DSN).
- The sign-in lockout covers the form, not Bearer-authenticated endpoints.
- Limits are per email and per IP; an attacker with many emails and IPs is limited only by the
  global daily budget, which is the intended last line of defence.
- The Places photo URLs embed the Places/Maps API key and are sent to browsers. Make sure that key
  is HTTP-referrer restricted (a proxy route for photos would remove the exposure).
- Firestore TTL policies, the uptime monitor and GA4 dimensions are manual setup steps.
- Scraping TikTok and downloading videos may conflict with the platforms' terms; get a review
  before any public launch.
- Nothing has been load-tested; all numbers here are starting points.
