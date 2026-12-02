# Experiments, canary rollouts and the feedback loop

How PortalGo tests changes safely, and how user feedback becomes a prioritised backlog.

Everything here is **off by default**: with no configuration, every user sees today's product.

## Principles

| Principle | How it is enforced |
|-----------|--------------------|
| Default off | Every experiment starts at 0 % treatment; at 0 % it leaves no trace in the run log |
| Sticky | A user's arm depends only on (experiment, user id), never on traffic or time |
| Ramps only add | Raising 10 % → 50 % keeps the original 10 % in treatment; nobody flips back |
| Independent | Each experiment is bucketed separately, so arms don't line up across experiments |
| Server-verified | The server assigns arms and re-checks them; a client can't claim one |
| Fails safe | Any config problem (read error, invalid setting) means *control for everyone* |
| Audited | Every change is written to the audit log with who made it, before → after, and the reason; the latest can be undone |
| Kill switches | **Stop** button (per experiment) and `EXPERIMENTS_DISABLED=true` (all) |

Who is bucketed: the **email hash** for pipeline experiments (stable across devices), the
**visitor hash** (a random id kept in the browser) before an email is known and for the email gate.

## The experiments

Control is always the current production behaviour and takes no parameters.

### `extraction_model` — a different LLM for extraction
- **Hypothesis:** a different model raises completion or quality without raising latency or cost.
- **Treatment:** the model id you enter (it must be callable with your Zhipu key). Only the
  *extraction* call uses it; per-place highlight calls keep the default model.
- **Primary metric:** completion rate (success + degraded) of attempted live runs, cache hits excluded.
- **Guardrails:** p95 latency, `NO_PLACES_FOUND` share, `LLM_*` failures, thumbs-up rate, places kept at export.

### `vision_sampling` — fewer video frames
- **Hypothesis:** sampling less densely cuts vision latency and cost without losing places.
- **Treatment:** seconds between frames (control 2) and max frames (control 20); suggested 4 and 10.
- **Applies only to runs that used the vision fallback**, so analysis filters to `used_vision`.
- **Primary metric:** places extracted per run plus completion rate. **Guardrails:** p95 latency, estimated cost per run.

### `email_gate` — ask for the email after the result
- **Hypothesis:** showing value first raises activation, and the drop in email capture is small
  enough to be worth it.
- **Control:** email required before generating (today). **Treatment:** the landing page asks only for
  the link; the list is shown; the email is asked for at export (the user can't export without it).
- Treatment visitors run as **anonymous**: a smaller daily quota (`DAILY_RUNS_PER_ANON`, default 3), plus
  the per-IP limit and the global budget. If they later give an email, the email path takes over.
- The server only accepts an email-less request from a visitor it has itself placed in treatment.
- **Primary metrics live in GA4** (below), because activation and email capture happen in the browser.

## Reading results: `/admin/experiments`

For each experiment: allocation controls, per-arm results (runs, completion, clean rate, p50/p95,
places, 👍 rate, places kept), the significance test, the sample size you would need, and warnings.

- **Window:** while running, only runs since the **last allocation change** count (a change resets the
  comparison). Once stopped, the last 14 days show.
- **Significance:** a two-proportion z-test on completion rate with a 95 % confidence interval. "No
  significant difference" is *not* evidence the arms are equal: read the interval.
- **Sample-ratio check (SRM):** if the observed split differs from the configured one (χ² > 10.83) the
  assignment may be broken; don't trust the results.
- **Guardrail warnings** appear when treatment completes significantly less often, or its p95 is more
  than 25 % higher (with at least 30 runs per arm). They are decision support, not automatic rollback.
- The same numbers can be pulled in SQL: `supabase/queries/experiments.sql` (queries 1–4).

### How much data is "enough"

Runs needed **per arm** to detect an **improvement** in completion rate of a given size
(two-sided, α 0.05, power 0.8; computed by `requiredSampleSize` in `lib/experiments/analysis.ts`):

| Baseline | +10 pts | +5 pts | +2.5 pts |
|----------|--------:|-------:|---------:|
| 70 % | 294 | 1,251 | 5,144 |
| 80 % | 199 | 906 | 3,826 |
| 90 % | not possible (would exceed 100 %) | 435 | 2,005 |

Detecting a **drop** of the same size needs somewhat more (80 % → 75 % needs about 1,094 per arm
instead of 906), which matters because guardrails are about catching drops.

At prototype traffic most experiments will **not** reach these numbers. Then use the experiment as a
**canary**: ramp slowly and watch the guardrails, rather than waiting for proof. Halving the effect
you want to detect roughly quadruples the data you need.

## Rollout playbook

Write this down *before* turning an experiment on (copy into the PR or a note):

```
Experiment:        <key>                      Owner: <name>
Hypothesis:        <one sentence>
Primary metric:    <metric + direction>       Minimum effect worth shipping: <points>
Guardrails:        <metric: stop if worse than X>
Planned sample:    <runs per arm>  ≈ <days at current traffic>
Stop conditions:   <e.g. completion −5 pts vs control with ≥ 30 runs/arm, SRM flagged, p95 +25 %>
Decision:          ship / iterate / drop, decided at <date or sample size> — not earlier
```

| Step | Share | Hold at least | Move on only if |
|------|------:|---------------|-----------------|
| 0. Dry run | 0 % | — | Hypothesis, metrics and stop conditions written; admin page loads; you know where **Stop** is |
| 1. Canary | 1–5 % | 1–2 days | No SRM, no guardrail warning, no new error codes in `/admin/runs` |
| 2. Early ramp | 10 % | 3–7 days | Same, and the first results look sane |
| 3. Mid ramp | 25–50 % | one full week | Covers weekday and weekend behaviour; guardrails still clean |
| 4. Decide | 50 % | until the planned sample | Compare against the pre-written decision rule |
| 5. Ship | 100 % | — | Make the treatment the default **in code**, then remove the experiment |

**Rollback:** press *Stop experiment* (everyone back to control within about 10 seconds), press **Undo**
on the last change under *Recent changes*, or set `EXPERIMENTS_DISABLED=true` and redeploy.

**Who and how:** an operator can set up to 50 %; above that needs an owner, who must type the experiment's name
in full. Every change needs a reason (stopping doesn't), and is shown on a *Review* screen first.

Pitfalls to avoid: don't stop at the first "significant" reading (peeking inflates false positives);
don't change the allocation mid-test and compare across the change; don't read many metrics and pick
the winner; watch for novelty effects in the first days; remember cached results (served without the
pipeline) are excluded from pipeline experiments, so exposure there is lower than the allocation.

## Email gate: how to analyse it (GA4)

Every browser event carries `exp_email_gate` = `control` | `treatment`, and `experiment_exposure`
fires once per session when the visitor first sees their arm.

Register `exp_email_gate`, `position`, `feedback_type`, `rating` as event-scoped custom dimensions
(GA4 → Admin → Custom definitions), then in *Explore → Funnel exploration*, compare the arms.

| Metric | Definition (per arm) |
|--------|----------------------|
| Exposed visitors | users with `experiment_exposure` |
| Activation | users with `generation_succeeded` ÷ exposed |
| Email capture | users with `email_submitted` ÷ exposed (control: `position = before_result`; treatment: `position = at_export`) |
| **Leads per 100 visitors** | the headline: activation × capture-at-export for treatment; capture-before for control |
| Exports per 100 visitors | users with `export_completed` ÷ exposed |
| Gate friction (treatment) | `email_gate_dismissed` ÷ `email_gate_shown` |

Decide on **leads per 100 visitors and exports per 100 visitors together**: treatment can win on
activation yet lose leads, and you want the net. Cost matters too: treatment sends more runs per lead,
so check estimated cost per lead (query 5 in `metrics.sql`) and refusals from the anonymous quota
(`experiments.sql` query 4). Leads also record where they were captured (`leads.source` =
`gate_before` | `gate_after` in Firestore).

## Feedback loop: from users to the backlog

```
capture ─► store ─► triage ─► backlog (RICE) ─► build ─► ship ─► close the loop
```

**Capture** (all anonymous; visitors are a random id, never an email):

| Channel | What it gives you |
|---------|-------------------|
| 👍 / 👎 on a list, with reasons | List-level satisfaction and *why* it fell short |
| "Wrong place?" on a place | Labelled extraction mistakes (a ready-made evaluation set) |
| "Suggest an improvement" | Free-text requirements: the discovery channel |
| Export outcome (automatic) | **Places kept ÷ places extracted**: extraction quality without asking |

Demo/sample data never collects feedback, so it can't pollute these numbers.

**Triage** (`/admin/feedback`): set each item's *status* (new → triaged → actioned / dismissed), a short
*theme* tag, and link it to a backlog item. Weekly, 30 minutes; target: nothing sits in *new* for more
than 7 days. Look at the reason breakdowns first, then read the free text.

**Prioritise** (`/admin/backlog`): RICE = (Reach × Impact × Confidence) ÷ Effort.
Reach is users per month affected (use feedback counts and run volumes); Impact 3 / 2 / 1 / 0.5 / 0.25;
Confidence 100 % only with data, 80 % some evidence, 50 % a guess; Effort in person-weeks including
design, QA and rollout. The count of linked feedback items is your evidence: an item with no feedback
behind it should carry low confidence. Review the top of the list with engineering and support monthly.

**Close the loop:** mark items *shipped*, and check the metric that motivated them moved (thumbs-up
rate, places kept, report volume for that reason). Queries are in `experiments.sql` (5–7).

Health metrics for the process itself: share of feedback triaged within 7 days, share linked to a
backlog item, and median time from first report to *shipped*.

## Privacy

- Visitor id: random UUID in the browser's localStorage, sent only to our server, stored as an HMAC hash.
  It is not put in analytics and not tied to an email.
- Feedback tables hold no emails or names. Free text can still contain personal data despite the form
  warning, so **clear comments after 90 days** (statement at the bottom of `experiments.sql`) and keep
  them visible only to admins.
- Feedback and experiments are rate-limited per IP (hash only).

## Setup checklist

1. Apply `supabase/migrations/20261203000000_experiments_feedback.sql` (after the earlier two).
2. Optional env vars (see `.env.local.example`): `EXPERIMENTS_DISABLED`, `DAILY_RUNS_PER_ANON`, `HOURLY_FEEDBACK_PER_IP`.
3. Register the GA4 custom dimensions listed above.
4. Open `/admin/experiments`: settings are created in Firestore (`config/experiments`) on the first save.

## Known gaps

- No automatic rollback, no multi-arm tests, no variance reduction (e.g. CUPED).
- Exposure for the email gate is logged in the browser (GA4), so ad blockers undercount it equally in
  both arms but the numbers won't match server counts.
- Anonymous visitors can rotate their id; their cost is bounded only by the per-IP limit and the global
  daily budget. Watch refusals while the email gate is running.
- `vision_sampling` can only be judged on runs that needed vision, which may be a minority.
- Nothing here has been run against real Firestore, Supabase or GA; behaviour was verified with
  in-memory fakes, a stubbed network, and a local browser.
