# How we ship

One page on how a change goes from an idea to production, what stops a bad change on the way, and how we
know the process itself is working. It is written for a team, and notes where a solo maintainer does less.

Related: [rollout runbook](rollout-runbook.md) · [observability](../observability.md) ·
[experiments and canary](../experiments.md) · [decision gates](../decisions/README.md) ·
[architecture](../architecture.md)

## The flow

```
Backlog (RICE)  →  Sprint plan  →  Branch + PR  →  CI  →  Preview deploy  →  Review  →  Merge  →  Production  →  Verify
   /admin/backlog      goal + metric   template        3 jobs   per-PR URL      1 approval   squash    Vercel (main)   health + runs
```

1. **Pick work from the backlog, not from the loudest voice.** `/admin/backlog` ranks items by RICE
   (reach × impact × confidence ÷ effort) and links each to the feedback that raised it.
2. **Plan a one-week sprint around one goal tied to a metric** ("raise completion rate from X to Y",
   "cut p95 latency under 120 s"), not a list of tickets. Pull in only what the team can finish; leave
   ~20 % for bugs and review.
3. **Branch, then open a pull request early.** Branches are `feat/…`, `fix/…`, `docs/…`. The PR template asks
   for the same things a launch review would: what and why, how it was tested, blast radius, rollback,
   which metric moves.
4. **CI runs automatically** (below). A red check blocks the merge.
5. **Try the Vercel preview.** Every PR gets its own URL; click through the change there, not only in tests.
6. **Review.** One approval for a team. A solo maintainer still opens a PR, reads their own diff in the PR
   view, and waits for CI: the value is the gate, not the second pair of eyes.
7. **Squash-merge to `main`.** Vercel deploys `main` to production.
8. **Verify** in the first ten minutes: `/api/health` is `ok`, `/admin/runs` shows new runs succeeding on the
   new `app_version`, no new error codes. If not, roll back first and investigate second
   ([runbook](rollout-runbook.md#rollback)).

## What CI checks

Defined in [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml). Same commands you run locally with
`npm run ci`.

| Job | What it catches |
| --- | --- |
| **Lint and typecheck** | Style and type errors; zero warnings allowed, so the warning count can't creep up. |
| **Tests and golden-set eval** | Logic regressions across the pipeline, guardrails, experiments and admin actions (in-memory fakes, no secrets, no network), plus an **accuracy regression** on 21 recorded cases ([`evals/`](../../evals/README.md)). |
| **Production build** | Anything that type-checks but doesn't build (bad imports, server/client boundary mistakes). |

Design choices worth knowing:

- **No secrets in CI.** Tests use fakes and the eval replays recorded model answers, so a fork's PR can't leak
  anything and a run costs nothing.
- **Accuracy is a gate, not a dashboard.** Offline replay is deterministic, so any drop in precision or recall
  fails the build. A change that makes extraction worse can't merge by accident.
- **The live model eval is a manual step** (`npm run eval -- --live`) because it costs money and is noisy. Run it
  before changing model, version or prompt, and paste before/after numbers in the PR.
- **Known weaknesses are tracked, not hidden.** Cases flagged `knownLimitation` are reported but don't gate; the
  suite fails if one starts passing, so the list stays honest.

## Branch protection (one-time setup in GitHub)

Settings → Branches → add a rule for `main`. This can't be checked from the repository, so confirm it is set:

- [ ] Require a pull request before merging (1 approval for a team; 0 is acceptable solo)
- [ ] Require status checks to pass: **Lint and typecheck**, **Tests and golden-set eval**, **Production build**
- [ ] Require branches to be up to date before merging
- [ ] Block force pushes and deletion of `main`
- [ ] Do not allow bypassing the rules (this includes admins; use revert, not a bypass)

## Environments

| Environment | Where | Data and keys |
| --- | --- | --- |
| Local | `npm run dev` | `.env.local`. Without `ZHIPU_API_KEY` the app serves demo data. |
| Preview | Vercel, one per PR | **Recommended:** separate test Firebase/Supabase projects and a Places key with a small quota, and `DAILY_RUN_BUDGET` set low (for example 20), so a preview can never spend real money or write test rows into production data. |
| Production | Vercel, `main` | Real keys. Budget and per-user quotas are the cost ceiling ([guardrails](../observability.md#guardrails)). |

Database changes ship as numbered files in `supabase/migrations/` and are applied before the code that needs
them. Make migrations additive (new column or table) so the old code keeps working during a rollback.

## Definition of ready and done

**Ready** (a ticket can enter a sprint):
- The problem and the user are stated, with evidence (a feedback item, a metric, a gate).
- The metric that should move, and how we'll read it, is named.
- It fits in a sprint, or it is split.
- Dependencies (keys, accounts, a decision) are available.

**Done** (a ticket can be closed):
- Merged with CI green; tests added for new logic; golden-set case added if extraction changed.
- Rolled out per the [runbook](rollout-runbook.md) (flag, ramp or straight to everyone, as the risk warrants).
- Docs updated: [user guide](../user-guide.md) for anything users see, `CHANGELOG.md` for anything notable,
  `.env.local.example` for new config.
- Verified in production by the named metric or a health check, not just "deployed".

## Rituals (kept small)

| When | What | Output |
| --- | --- | --- |
| Monday, 30 min | **Sprint planning**: review last week's metrics, pick the goal, pull from the RICE backlog | Goal, 3-6 tickets |
| Daily, async | Written update in the PR or issue, not a meeting | Blockers surfaced early |
| Friday, 30 min | **Review and retro**: show the shipped change *with its metric*; one thing to start, stop, continue | Retro actions into the backlog |
| Monthly, 30 min | **Decision-gate review** ([decisions](../decisions/README.md)): do accounts or payments clear their thresholds yet? | Dated entry in the review log |

## Is the process working?

Four delivery measures (the DORA set), read from GitHub and the run log. Look at the trend, not the number,
and don't turn them into targets for individuals.

| Measure | How to read it | A healthy direction |
| --- | --- | --- |
| Lead time for a change | PR opened → deployed to production | Hours to a couple of days |
| Deploy frequency | Merges to `main` per week | Several, in small pieces |
| Change failure rate | Share of deploys followed by a rollback, hotfix or kill-switch use within 24 h | Under ~15 % |
| Time to restore | Problem noticed → fixed or rolled back | Minutes, because rollback is a button |

Add one product-side measure per sprint (its goal metric). A team that ships often but never moves the metric
is busy, not effective.

## What is automated and what is manual

| Automated | Manual (needs an account or a decision) |
| --- | --- |
| CI on every PR and push to `main` | Branch-protection rule in GitHub |
| Dependabot PRs weekly (majors of Next.js excluded on purpose) | Vercel project, env vars, preview settings |
| Preview deployment per PR (once Vercel is connected) | Uptime monitor on `/api/health` ([steps](../observability.md#uptime-monitor-manual-step-needs-an-account)) |
| Kill switch, quotas, audit log, status banner and alert evaluation in the product | Scheduling the alert check, creating the chat webhook, and issuing each person's admin token (the check, thresholds and roles exist) |
