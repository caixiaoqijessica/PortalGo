# 0003 — From one video to whole trips

**Status:** Accepted · **Owner:** _you_ · **Decided:** 2026-12-23 · **Reviewed:** at the end of each phase

## Context

Today PortalGo turns **one** travel video link into a place list on a map, with optional accounts
([0001](0001-user-accounts.md)), share links (`/s/`) and opt-in profiles (`/u/`). The goal is to become the place
where solo and group travellers plan whole trips:

1. **Collect**: add many saved TikTok, Instagram and YouTube videos at once.
2. **Understand**: one summary of everything in them, with the same place from different videos merged.
3. **Rank**: mark each place *want to go*, *maybe* or *skip*.
4. **Plan**: a day-by-day itinerary that fits the ranking, the dates and the pace.
5. **Decide together**: a group trip where everyone suggests places and votes.
6. **Travel**: split expenses.
7. **Share**: publish the finished trip so others can browse it and copy the plan.

What we know:

- One video takes 20–60 s to process in one streaming request, under a 300 s limit (`docs/architecture.md`).
- Guardrails (quotas, daily budget, result cache, kill switch) already cap spend per video.
- Accounts exist behind a flag but are not on in production.
- No Google place id is stored today, so the same place from two videos can't be matched reliably.
- Multi-day plans today come from the LLM's extraction (`lib/build-from-extraction.ts`), not from route planning.
- There is no speech-to-text, so a video with no caption and no on-screen text yields little.

What we don't know:

- **Cost per video.** `api_cost_rates` is still 0, so costs show as unknown.
- **Whether people plan whole trips with us.** There is no trip data yet.
- **The legal position** of processing many videos per person, and of publishing plans built from them.
- **Whether TikTok and Instagram tolerate batch fetching**, even at low concurrency.

## Options

| Option | What it is | Verdict |
|--------|-----------|---------|
| A. Stay a one-link tool | Polish extraction and export only | Rejected: the owner wants the trip platform. The one-link flow stays as the way in |
| **B. Solo planner first** | Trips, bulk import, ranking and itinerary for one person; then groups, then expenses, then community | **Chosen** |
| C. Groups first | Voting is the most distinctive feature | Rejected: a group needs a planner worth voting on, and invites and notifications add moving parts before the core is proven |
| D. Community first | Publish and copy trips | Rejected: needs a supply of finished trips, and carries the highest moderation and legal stakes |
| E. Native apps first | iOS and Android apps, mainly for the share sheet | Rejected for now: two more codebases. Mobile web plus an Android share target covers most of it |
| F. Video file upload | People upload video files instead of links | Rejected for now: needs storage, speech-to-text and vision, at unknown cost. Links cover saved videos, and TikTok and Instagram don't let apps read Saved folders anyway |
| G. Paid plan at launch | Charge for trips from day one | Rejected: decision [0002](0002-payments-and-pricing.md)'s gates haven't passed |

## Decision

| Topic | Decision |
|---|---|
| Order | Solo planner first, then groups, then expenses, then community |
| Video input | **Many links at once.** No video file upload for now |
| Platform | Mobile-first web app now, installable. Native iOS and Android apps later, mainly for the share sheet and push |
| Paying for AI | Free with monthly limits. Pricing stays behind decision 0002's gates |
| Expenses | Tracking and settle-up suggestions only. PortalGo never holds or moves money |
| Accounts | Trips need an account. One-link lists stay available without one |

**Principle:** every phase ships something usable on its own. The data model is built for groups from day one: a
solo trip is a trip with one member, its owner, so phase 2 needs no rewrite.

### Phases

Durations assume one developer and are rough. Re-plan at the end of each phase from the metrics.

| Phase | Ships | Done when |
|---|---|---|
| **0. Foundations** (~2 weeks) | Cost measurement, legal check, accounts on in production, trip data model, background job runner | Cost per video known; one trip imports 20 links in the background on a preview deploy |
| **1. Solo planner** (~6–8 weeks) | Trips, bulk import, summary, ranking, itinerary, editing, export, a read-only trip link (`/t/`) | 10 canary users each plan a real trip end to end |
| **2. Group trips** (~4–6 weeks) | Members and invites, suggestions, group voting, group itinerary, email notifications | 3 or more real groups decide a trip in PortalGo |
| **3. Expenses** (~3 weeks) | Expenses, splits, multi-currency balances, settle-up | Groups log expenses on a real trip |
| **4. Community** (~4–6 weeks) | Publish a trip, public trip pages, discovery, "Use this plan", moderation | Published trips get copied by strangers |
| **5. Later, on evidence** | Native apps, video file upload, paid plan, partner bookings | Each has its own gate (`docs/product-brief.md` → Decision gates) |

### Technical choices

- **Trips live in Supabase Postgres**, read and written only by the server with the service key, keyed by the
  Firebase uid from the session. Trips, members, places, votes and expenses are relational; group scores,
  balances and discovery are queries. Firestore keeps sessions, quotas, accounts, share links and profiles. The
  tables: `supabase/migrations/20261223000000_trips.sql`. Row-level security is on with no policies, so
  `lib/trips/store.ts` is the access control.
- **Background runner.** A batch can't run in one request: 20 videos at 20–60 s each, against the 300 s limit.
  Recommended: **Vercel Workflow**, one durable step per video with retries, and Vercel Queues as the fallback.
  The phase 0 spike must show the current pipeline, including yt-dlp and ffmpeg, running as a step.
- **The itinerary planner is deterministic first.** Code picks places from the ratings, groups them into days by
  area, orders each day by travel time and checks opening hours. The LLM only names the days and writes the short
  notes. That keeps plans cheap, repeatable and testable.
- **Places are merged by Google place id**, which the enrichment step must start storing. Without an id, they are
  merged by name within about 150 m.

## If the plan stalls

Each phase ships alone, so stopping after any phase leaves a working product: the one-link tool, then a solo
planner, then group planning. Nothing in a later phase is started before the earlier one's "done when" is met.

## Risks

| Risk | Containment |
|------|-------------|
| Batch fetching gets rate-limited or blocked by TikTok or Instagram | Per-platform concurrency and backoff, the result cache, a clear per-video failure with retry, the parse-failure alert |
| Cost grows with videos per trip | Monthly allowances set from measured cost; the cache; the daily budget and kill switch stay in force |
| Itineraries feel generic or impossible | Deterministic planner with travel-time and opening-hours checks; editing; locked items; regenerate |
| Scope is large for one person | Each phase ships alone; re-plan from the metrics at each phase end |
| Platform terms and copyright, worse once trips are public | Legal review before phase 1's public launch, and again before phase 4 |
| Abuse once content is public | Moderation queue, reports, text rules, takedown with an audit trail |
| A bug in the store exposes a trip to a non-member (the database has no policies to catch it) | Every store function takes the caller's uid and checks membership first; access tests and a mutation check on each check |

## What would change our mind

- **Toward groups sooner:** canary users already plan with others (trip links opened by several people, requests
  for voting).
- **Toward pausing bulk import:** the legal review advises against it; platforms block batch fetching; or cost
  per video makes useful free limits impossible.
- **Toward native apps sooner:** mobile web retention is proven and share-sheet requests show up (the
  `docs/product-brief.md` gate).
- **Toward file upload:** measured demand (people who can't get a link) and a known cost per file.
- **Away from the trip platform:** canary users don't get from import to an itinerary they keep. The threshold is
  _TBD_: set it before the phase 1 canary starts, not after.

## Review log

| Date | Numbers | Decision | Next step |
|------|---------|----------|-----------|
| 2026-12-23 | Nothing measured: no trips exist; `api_cost_rates` not filled in | Accepted; start phase 0 | Trip tables and store done in code (migration not applied yet). Still to do: fill `api_cost_rates`, legal review, accounts on in production, runner spike |
