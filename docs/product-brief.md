# PortalGo — product brief

> One page. Update the **Baseline** table with real numbers before quoting any of it.
> Anything marked _TBD_ has not been measured yet.

## Problem

People save travel videos (TikTok, Reels, Shorts) that list great places, but the place
names live in captions and on-screen text. Turning "that bar video" into a plan on a map is
manual copy-paste-search work, so most saved videos are never used.

## Users and job to be done

| User | Job to be done | Pain today |
|------|----------------|------------|
| Trip planner (primary) | "Turn the video I saved into places I can open in Google Maps." | Re-watching the video, typing names into Maps one by one |
| Casual saver | "Keep a list of the spots from videos I liked." | Videos disappear in the Saved tab |
| Solo traveller (phase 1) | "Turn all the videos I saved for this trip into a plan for each day." | One video at a time; no way to see everything together, choose, and fit it into days |
| Group of travellers (phase 2) | "Agree where we're going without a 200-message chat." | Everyone sends links; nobody knows what the group wants |

## Solution (current prototype)

Paste a video link → PortalGo reads the caption, and on-screen text via a vision model when
the caption is thin → an LLM extracts venue names → names are geocoded and enriched
(photo, hours, rating) → the user reviews the list on a map and exports to Google Maps
(KML / copied links / open tabs).

**Where it's going ([decision 0003](decisions/0003-trips-platform.md)):** trips. Add many video links at once →
one summary with places merged across videos → rate each place want / maybe / skip → a day-by-day itinerary
that fits the ratings, dates and pace → edit, export, share. Then group trips with voting, then expenses, then
publishing trips for others to copy. Trips need an account (accounts: [decision 0001](decisions/0001-user-accounts.md),
built behind a flag).

**Out of scope for now:** payments, native apps, video file upload, moving money between travellers (expenses
will be tracking only).

## Success metrics

North star: **Successful lists exported** — runs that finish with ≥1 geocoded place *and*
end in an export action.

From phase 1 of decision 0003, the north star becomes **trips planned**: trips with an itinerary that was
exported or opened again on a later day. Funnel: trip created → ≥ 5 videos imported → ranking done → itinerary
generated → exported or shared. Guardrails: cost per trip, import failure rate by platform, p95 time to process
a batch. Nothing is measured yet; there are no trips.

| Layer | Metric | Why it matters | Source |
|-------|--------|----------------|--------|
| Acquisition | Landing → link submitted rate | Is the promise clear? | GA4 funnel |
| Activation | Link submitted → generation succeeded | Does the core pipeline work? | `generation_runs`, GA4 |
| Value | Succeeded → export completed | Did the user get value? | GA4 |
| Retention | Users with ≥2 runs in 14 days | Is it a habit or a one-off? | `generation_runs` (hashed email) |
| Quality | Places kept at export ÷ places extracted; thumbs-up rate; "wrong place" reports per 100 lists; % places geocoded | Is extraction accurate? | `feedback_events` (joined to `generation_runs`), GA4 |
| Learning loop | Share of feedback triaged within 7 days; share linked to a backlog item; time from first report to shipped | Do we act on what users tell us? | `feedback_events`, `backlog_items` |
| Reliability (guardrail) | Success rate; p95 total latency; degraded-run rate | Failures kill trust | `generation_runs` |
| Cost (guardrail) | API calls and estimated cost per successful run | Can this be free? | `generation_runs.api_calls` × `api_cost_rates` |

## Baseline (fill in from real data)

| Metric | Value | Source / date |
|--------|-------|---------------|
| Leads captured (Firestore `leads` docs) | _TBD_ | Firebase console |
| Total generations (sum of `generationCount`) | _TBD_ | Firestore |
| GA4 users / sessions, last 28 days | _TBD_ | GA4 |
| Generation success rate | _TBD — no run log before this change_ | `generation_runs` |

## Hypotheses to test next

1. **H1 — reliability first.** Most drop-off after "link submitted" is pipeline failure, not
   lack of interest. _Test:_ failure rate by stage and platform from the run log.
2. **H2 — email gate friction.** Asking for an email before showing any value lowers
   activation. _Test:_ A/B gate-before vs gate-after-result. **Built, off until turned on**
   (`email_gate` in `/admin/experiments`); decide on leads and exports per 100 visitors together,
   see `docs/experiments.md`.
3. **H3 — cost.** Vision fallback is the main cost and latency driver but is needed for only
   a minority of videos. _Test:_ cost and latency split by `used_vision`.

## Risks

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| TikTok/Instagram page markup changes break caption scraping | High | High | Parse-failure error code + alert on spike (Phase 1); fallback ladder |
| External API quota/denial (Google, Zhipu) | Medium | High | Error taxonomy, health check, budget cap (Phase 2) |
| Abuse of public endpoints drives cost | Medium | High | Built in Phase 2: debug endpoint gated, per-user/per-IP limits, global daily budget, audited kill switch, same-video cache. Limits are untuned starting points. |
| Extraction hallucinates places | Medium | Medium | Evidence check already in pipeline; track edits/deselects |
| Platform ToS on downloading videos; more exposure with bulk import and published trips | Medium | High | Legal review before any public launch, before trips' public launch (phase 1) and before publishing (phase 4) |
| Batch imports get rate-limited or blocked by TikTok / Instagram | Medium | High | Per-platform concurrency and backoff, result cache, per-video failure with retry |

## Decision gates (do not build until the evidence exists)

| Capability | Build only if… |
|------------|----------------|
| Accounts / saved lists across devices | **Built behind a flag by owner decision** (optional accounts: see `docs/accounts.md`); the original evidence gate (≥ 20 % of ≥ 50 active users return for a 2nd list in 28 days; ≥ 10 lists opened outside the browser that made them per 100 completed lists; ≥ 5 triaged "accounts" requests) stays as the measure of whether it paid off. Record: `docs/decisions/0001-user-accounts.md` |
| Payments | **All** of: ≥ 40 % "very disappointed" (n ≥ 40); ≥ 10 % "yes" at the target price (n ≥ 30); ≥ 25 waitlist signups; margin ≥ 50 % and break-even conversion within a 30 % haircut of the stated "yes". Cost per run must be known (`api_cost_rates` filled in). Legal review first. Record: `docs/decisions/0002-payments-and-pricing.md` |
| Native app (iOS share extension, push) | Mobile web retention is proven, and people ask to share videos straight from the app |
| Video file upload (storage, speech-to-text, vision) | Measured demand from people who can't get a link, and a known cost per file. Record: `docs/decisions/0003-trips-platform.md` |
| Partner bookings and affiliate links | Enough planned trips a month to matter (threshold _TBD_). Record: `docs/decisions/0003-trips-platform.md` |

## Rollout approach

Internal → ~10 friendly users (canary) → public. Roll back if success rate drops below
_TBD_% or p95 latency exceeds _TBD_ s. See `docs/observability.md` for the signals.
