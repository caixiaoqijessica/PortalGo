# 0002 — Build payments / a paid plan?

**Status:** Gated (not built) · **Owner:** _you_ · **Reviewed:** monthly · **Live gate:** `/admin/decisions` · **Numbers:** `/admin/economics`

## Context

PortalGo is free. Every list costs real money: LLM calls, sometimes a vision model, geocoding, place
details, and serverless compute (runs that download video can take minutes). Guardrails cap that
spend (per-user and per-IP limits, a daily budget, a result cache, a kill switch), but a cap isn't a
business: the open questions are **whether people would pay, how much, and whether the numbers work**.

What we don't know yet: the true cost per run (the unit prices in `api_cost_rates` are still 0, so
costs show as *unknown*, not free), whether people would miss the product, and what they would pay.

**A legal flag that isn't product evidence:** the product extracts places from TikTok, Instagram and
YouTube content and uses a video downloader. Charging money for something built on that raises the
legal stakes. **Get legal review before any paid launch.** No amount of demand makes this optional.

## Options

| Option | What it is | Verdict |
|--------|-----------|---------|
| **A. Stay free** | Cost-capped by the guardrails; maybe tip jar or sponsor | **Chosen for now** |
| B. Subscription (Pro) | Higher limits, saved history; monthly | Needs accounts ([0001](0001-user-accounts.md)); evaluated by the gate below |
| C. Credit packs / pay per list | No account needed; pay when you need more | Cheapest to pilot; try this first if the gate passes |
| D. Affiliate / partner revenue | Earn from links to places, tours or bookings; users pay nothing | Worth exploring independently; no price test needed |
| E. Sell to a business | White-label or API for travel companies | Different product; out of scope |

## The evidence ladder

Each rung costs more to run and tells you more. Move up only when the rung below shows signal.

| Rung | Evidence | Instrument (built) | What it can't tell you |
|------|----------|--------------------|------------------------|
| 1. Would they miss it? | Product-market-fit survey ("very disappointed") | `ProductSurvey` → `pmf` | Whether they'd pay |
| 2. Would they say they'd pay? | One price per visitor, yes / maybe / no | `price_interest` (server assigns the price) | Real behaviour; stated interest is optimistic |
| 3. Do they act? | Waitlist signup with an email | `pro_waitlist` leads | Whether they'd hand over money |
| 4. Do they pay? | A real payment link / pre-order for a small cohort | **Not built** (the first thing to build if the gate passes) | Long-term retention |
| 5. Do they stay? | A pilot with real billing for 2–3 billing cycles | **Not built** | n/a |

The survey is **off by default**: set `SURVEY_ENABLED=true` and `PRICE_TEST_POINTS_USD` (e.g. `3,5,8`;
no defaults, because price points are a product decision). It is shown once, after a successful
export, never on sample data, and says plainly that nothing is for sale.

## Decision

**Do not build payments yet.** Revisit when **all four** gates are met:

| Gate | Threshold | Minimum sample | Why this number |
|------|-----------|----------------|-----------------|
| Product-market fit | ≥ 40 % "very disappointed" (people who no longer use it excluded) | 40 responses | The commonly used benchmark for "people would miss it"; below it, charging is premature |
| Price interest | ≥ 10 % answer "yes" at the **target price** | 30 answers at that price | A deliberately modest bar: a minority of a free product's users is all a paid plan needs |
| Waitlist | ≥ 25 signups | none | An email costs the user something, so it is stronger than a survey answer |
| Economics | Contribution margin ≥ 50 % at the target price **and** break-even conversion ≤ 30 % of the stated "yes" rate | needs measured costs | Stated "yes" overstates purchases, so we assume only 30 % of it would convert and require the plan to work even then |

Reading the economics gate: if 10 % say "yes" and you assume 30 % of them would really pay, the
plausible conversion is 3 %, so the break-even conversion must be at most 3 %. See
[unit-economics](../unit-economics.md) for the model.

These are **proposals**, fixed before looking at data. The 30 % factor is an assumption to be replaced
by real conversion from the rung-4 pilot.

## If the gate passes

Smallest next step, **not** a billing system:

1. Pick the cheapest model to test: **credit packs** or a single "Pro" tier (option C or B).
2. Rung 4: a **payment link** from a merchant-of-record provider (which handles tax and invoicing),
   fulfilled by hand: raise the limit for paid emails through a simple allow-list, no billing UI.
3. Run it with a small cohort for a couple of billing cycles; measure paid conversion, refunds and churn.
4. Only then build real billing (and accounts, if the model needs them).

**Kill criteria for the pilot** (write them before starting): e.g. paid conversion below the
break-even conversion after the pilot, or refunds above the assumed rate. If hit, stop and stay free.

## Risks

| Risk | Containment |
|------|-------------|
| Platform terms and copyright exposure when charging for content-derived data | Legal review before any paid launch (see Context) |
| Tax, invoicing and chargebacks | Use a merchant of record for the pilot; don't build billing first |
| Stated willingness to pay is inflated | Waitlist + haircut + a real-money pilot before any build |
| A few heavy users drive most of the cost | Check the per-user cost distribution (`decisions.sql` 4b); cap what a paid plan includes |
| Cost per run is unknown | Fill in `api_cost_rates` (including `compute_seconds`) before trusting any economics |
| Survey fatigue or bias | Shown once per 30 days, after value was delivered, one price per visitor |

## What would change our mind

- **Toward paying sooner:** unprompted requests to pay for higher limits; heavy users hitting the daily
  quota repeatedly (watch `DAILY_QUOTA_EXCEEDED` refusals).
- **Toward staying free / another model:** costs per delivered list turn out tiny (the guardrails are
  enough) or huge (no price works); partner revenue (option D) looks more promising.

## Review log

| Date | Numbers (PMF · price yes-rate · waitlist · economics) | Decision | Next step |
|------|--------------------------------------------------------|----------|-----------|
| _initial_ | Not measured yet: instruments added in Phase 4; survey off until enabled | Stay gated | Fill `api_cost_rates`; enable the survey; first review a month later |
