# Architecture

How PortalGo works today, why it is shaped that way, what would make us change it, and how each piece maps
onto the primitives a larger platform team would use. The last two sections are design, not code: nothing in
them is built.

## Today: one streaming request

```mermaid
flowchart LR
  B[Browser] -- "POST /api/generate" --> R

  subgraph R["Next.js route handler (Vercel function, up to 300 s)"]
    direction TB
    G1["1 Kill switch"] --> G2["2 Result cache"] --> G3["3 Quotas and budget"]
    G3 --> P1["caption: page text, oEmbed, subtitles"]
    P1 --> P2["vision: download, frames, read on-screen text"]
    P2 --> P3["extract: LLM + hallucination filter"]
    P3 --> P4["geocode"] --> P5["enrich: places, highlights"]
  end

  R -- "NDJSON progress lines" --> B
  R -. "after() persist run" .-> S[(Supabase: generation_runs)]
  G3 <--> F[(Firestore: counters, flags, audit, cache)]
  P3 --> L[Zhipu GLM]
  P2 --> L
  P4 --> GG[Google Geocoding]
  P5 --> GP[Google Places]
```

The browser sends a video link. The server answers with a stream of progress lines (newline-delimited
JSON) while it works, and the last line is the result. Each run is recorded by a per-request tracker
(`lib/observability/`): stage timings, outbound call counts, the error taxonomy and a final status of
`success`, `degraded`, `failed` or `rejected`.

**Guardrails run first and fail closed.** If the kill switch is off, the daily budget is spent or the user's
quota is used up, the request is refused before any paid call is made. If the counter store itself is
unreachable the request is refused too, because "can't tell" must not mean "unlimited".

**Every outbound call has a timeout and a bounded retry**, and a soft deadline at 250 s leaves room to answer
before the platform's 300 s hard limit. A missing optional step (no Places data, one place not geocoded)
degrades the result instead of failing it ([the ladder](observability.md#reliability-timeouts-retries-and-the-degradation-ladder)).

### Where state lives

| State | Store | Why there |
| --- | --- | --- |
| Quotas and daily budget (`usage_counters`) | Firestore | Transactions give atomic reserve-and-refund |
| Kill switch and experiment config (`config`), audit trail (`admin_audit`) | Firestore | Small, read often, needs to change without a deploy |
| Result cache (`result_cache`) and the lists it points to | Firestore | Keyed by canonical video URL; a popular video costs once |
| Daily product counters (`metric_counters`), email leads (`leads`) | Firestore | Simple increments and one doc per person |
| Run log (`generation_runs`), feedback, backlog, cost rates, share links | Supabase (Postgres) | Needs SQL: funnels, percentiles, joins |
| Trips: `trips`, `trip_members`, `trip_sources`, `trip_places`, `place_ratings`, `trip_itineraries`, `trip_invites` ([decision 0003](decisions/0003-trips-platform.md)) | Supabase (Postgres) | Relational (members, places, votes, later expenses), and group scores and balances are queries. Server-only through the service key, keyed by the Firebase uid from the session; `lib/trips/store.ts` checks membership and role on every call. API routes under `/api/trips` (off unless `NEXT_PUBLIC_TRIPS_ENABLED`); no page uses them yet |

In **demo mode** (`docs/demo.md`) both stores are replaced by in-memory implementations of the same
interfaces, seeded with synthetic data, so the whole system runs with no accounts. Nothing else changes.

Two databases is a deliberate split, not an accident of history: Firestore for small hot documents that need
transactions, Postgres for data we want to ask questions of. The cost is two sets of credentials and no
cross-store query. The run log deliberately stores only a salted hash of the user's email, so it can't be
joined to the lead list: that is a privacy choice, and it means questions that span both ("do people who
gave an email come back?") have to be answered from one side.

### Why synchronous was the right call

For a product with one user-facing action that takes 20-60 s, one request that streams progress is the
simplest thing that works: no job table, no worker fleet, no polling endpoint, no result-delivery problem,
one place to read a failure. It let us build observability, guardrails and experiments first, which are the
things that would make a more complex design safe to run.

### Where it will start to hurt

| Limit | Why it bites | How we'd notice |
| --- | --- | --- |
| **Function time limit (300 s)** | A slow download plus several vision calls approaches it; the soft deadline degrades rather than fails, but only by dropping steps | p95 total latency > 120 s; `DEADLINE_EXCEEDED` in `/admin/runs` |
| **Concurrency** | Each run holds a function instance for its whole duration, and yt-dlp and ffmpeg are heavy | Rising `LLM_RATE_LIMITED`, platform concurrency errors, cold starts |
| **Client connection** | If the tab closes or the network drops, the run's work is wasted and the user sees `STREAM_INTERRUPTED` | Rate of interrupted streams in the funnel |
| **Retries are user-driven** | A transient failure after 90 s of work means starting over | Retry rate after retryable errors |
| **Burst absorption** | A viral post sends everyone at once; the only options are to serve or to refuse | `CAPACITY_REACHED` and budget burn |

None of these has been seen yet. They are what to watch, with the metric that shows each one.

## Proposed: queue and worker

```mermaid
flowchart LR
  B[Browser] -- "1 POST /api/jobs" --> A["API (cheap, fast)"]
  A -- "2 guardrails" --> Q[(Queue)]
  A -- "3 202 + job id" --> B
  Q --> W["Worker pool: caption, vision, extract, geocode, enrich"]
  W --> J[(Job table: status, stage, result)]
  W -- "failed N times" --> D[(Dead-letter queue)]
  B -- "4 poll or stream /api/jobs/:id" --> J
```

- **Submit** does only the cheap, deterministic things: validate the URL, check the cache, reserve quota,
  enqueue, return a job id in milliseconds.
- **Workers** run the same pipeline code, pulling jobs at a rate we choose, so a burst waits in a queue
  instead of becoming a stampede on yt-dlp, the AI provider and Google.
- **The job table** is the single source of truth for progress and results. The browser polls it (or streams
  from it), so closing the tab doesn't lose the work and a returning user sees the finished list.
- **Retries become server-side and idempotent**, with backoff, and poison jobs end up in a dead-letter queue
  with the run record attached instead of failing silently.
- **Scaling and cost control separate:** worker count sets throughput, queue depth and age show saturation,
  and the budget guardrail still applies at submit time.

**What it costs:** a job table and state machine, a queue, a worker runtime that can run yt-dlp and ffmpeg
(not a serverless function), an at-least-once delivery problem that forces idempotency, a status API, and
more moving parts to monitor. That is real complexity for a product that has not yet
shown it needs it.

### When to build it

Not before one of these is true, measured in `generation_runs`:

- p95 total latency stays above ~120 s for a week, or timeouts are more than a few percent of runs;
- platform concurrency limits cause failures during normal (not burst) traffic;
- a launch or a viral post produced refusals we would rather have queued;
- we need work that outlives a request: scheduled re-checks, batch imports, notifications.

A cheaper intermediate step exists: keep the single request, but move only the **slow, heavy stage** (video
download and frame extraction) behind a queue. It captures most of the benefit for a fraction of the change.

### Built for trips: bulk import

[Decision 0003](decisions/0003-trips-platform.md) makes the last trigger real: a trip imports up to 30 links at
once, and 20 videos at 20–60 s each can't fit in one 300 s request. So trip imports use the queue-and-worker
shape above, on Vercel Workflow. It is built but has **not yet run on Vercel with real videos**:

- **Submit** (`POST /api/trips/:id/sources`) checks the links and an hourly brake per account,
  records one `trip_sources` row per new video as `queued`, starts a run and answers at once.
- **Saving a finished video:** `savePlacesFromSource` in `lib/trips/store.ts` merges its places into the
  trip (`lib/trips/merge.ts`: same Google place id, or close by with matching names) and marks the video done. It
  is safe to repeat, and safe when several videos of one trip finish at once.
- **The runner:** `workflows/import-trip-videos.ts`, one Vercel Workflow run per batch and one durable step per
  video (`lib/trips/import.ts`). Each video checks the kill switch, the cache, the monthly allowance and the daily
  budget when its turn comes. Still to show on a preview: yt-dlp and ffmpeg running inside a step, as they do inside
  `/api/generate`. Vercel Queues is the fallback.
- **The job table** is `trip_sources`: status, error code, the `generation_runs` row, places found. The browser
  polls the trip while imports run, so closing the tab loses nothing.
- **Concurrency is capped at 3 per person and 2 per platform** with the SDK's (experimental) lock, so a batch doesn't trip TikTok or Instagram rate limits.

The one-link flow stays a single streaming request.

## How the pieces map to platform primitives

For discussion, not a claim that PortalGo uses these. The product problems are the same ones infrastructure
platforms solve at scale; the left column is what exists today.

| Need | PortalGo today | Platform equivalent |
| --- | --- | --- |
| Throttle and protect upstream | Per-user, per-visitor, per-IP quotas and a daily budget in Firestore | API gateway throttling and usage plans; WAF rate rules |
| Emergency stop | Kill switch: audited console flag plus an environment variable the console can't override | Feature flag service with a kill-switch flag and change audit (for example AWS AppConfig) |
| Gradual rollout | Sticky bucketing, ramps that only add users, hard stop, sample-ratio check | Weighted canary deployments, flag rollouts with automatic rollback on alarm |
| Metrics and alarms | Run tracker, `generation_runs`, SQL, a status banner and a scheduled alert check that posts to a chat webhook | Metrics and alarms (CloudWatch or equivalent), SLOs with burn-rate alerts |
| Tracing a request | One run record with stage timings and an issue chain | Distributed tracing (X-Ray, OpenTelemetry) across API, queue and workers |
| Buffer bursts, retry safely | Not built: the proposed design | Message queue with visibility timeout, redrive and a dead-letter queue (SQS) |
| Secrets and access | Env vars; per-person admin tokens with viewer / operator / owner roles, compared in constant time; service-role key server-only | Secrets manager, role-based access, short-lived credentials, audit trail |
| Guard against operator error | Roles; a required reason; a review step; typed confirmation and the owner role above 50 %; timed pauses; undo; validated config; an audit log with who, why, before and after | Approvals and change windows for production config; permission boundaries |
| Safe database change | Additive migrations applied before code | Migration tooling with expand/contract and rollback plans |

### What this tells a product owner

The same four questions come up at every scale, and the answer is the same shape:

1. **What is the failure we are most afraid of?** (cost runaway, wrong data, outage) → that gets the guardrail.
2. **How will we know before users tell us?** → a metric with a threshold and somewhere it pages.
3. **What is the smallest action that stops the harm?** → a switch, not a deploy.
4. **Who can do that action, and how do we stop them doing it by mistake?** → permissions, confirmations,
   an audit trail ([admin console design](design/admin-console.md)).
