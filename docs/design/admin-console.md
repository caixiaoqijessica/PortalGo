# Admin console: design and requirements

The console at `/admin` is where an operator watches the product, changes how it behaves and turns feedback
into work. This document says who it is for, what it must do, how it keeps people from breaking production
by accident, and what to build next. It is a design document: wireframes are ASCII because the pages are
simple tables and forms, and a Figma file would add no information. Where something is proposed rather than
built, it says so.

Related: [observability](../observability.md#admin-console) · [experiments](../experiments.md) ·
[rollout runbook](../delivery/rollout-runbook.md) · [architecture](../architecture.md)

## Users and what they need

| Who | Job to be done | Uses most |
| --- | --- | --- |
| **Operator** (on call) | "Something is wrong: find out what, stop the harm, undo it" | Runs & controls |
| **Product owner** | "Is this working, which version is better, what should we build?" | Experiments, Feedback, Backlog, Decision gates, Unit economics |
| **Support / triage** | "Read what users told us, sort it, link it to work" | Feedback |
| **Engineer** | Reads a failed run's issue chain to find the root cause | Runs |

Today there is one sign-in (a shared admin token), so all four are the same person. The design below works for
one person and still holds when there are four.

## Requirements

| # | Requirement | Why | Status |
| --- | --- | --- | --- |
| R1 | See whether the product is healthy in under 10 seconds | An operator under stress reads, doesn't hunt | Built: summary cards and a status banner ("All clear", the active alerts, or "Can't confirm all clear") |
| R2 | Stop generation in one action, and know it worked | Cost runaway and wrong data are time-sensitive | Built (audited pause, confirmation) |
| R3 | Find out *why* a run failed without a debugger | Support and root cause | Built (status, failed stage, issue chain per run) |
| R4 | Change an experiment's allocation safely and reversibly | Rollouts are the riskiest routine change | Built (validated, audited, hard stop, confirm above 50 %) |
| R5 | Never let a mistake in the console cause an outage | The tool that fixes incidents must not cause them | Partly (see below) |
| R6 | Know who changed what and when | Accountability and post-incident review | Partly: the audit log records what changed (from → to), when, and an optional note, but not *who*, because everyone shares one sign-in |
| R7 | Turn feedback into prioritised work | Close the loop with users | Built (triage, RICE backlog) |
| R8 | Make decisions from evidence, with the gate visible | Stops building accounts or payments on a hunch | Built (decision gates, unit economics) |
| R9 | Different people can do different things | Least privilege | **Not built** (one token) |
| R10 | Be told about a problem instead of having to look | Operators can't watch a page | Built, needs setup: a scheduled check posts to a chat webhook (start, reminder, resolved). The webhook and the scheduler are manual steps (`docs/observability.md`) |

## Information architecture

Today: a flat tab bar of six pages. Proposed grouping by the question each page answers, so a new operator
can learn it in a minute:

```
Operate                      Learn                       Decide
  Runs & controls (home)       Experiments                 Decision gates
                               Feedback  →  Backlog        Unit economics
```

The home page should be Operate, because incidents are the case where speed matters. Changes to behaviour
(pause, ramp) live next to the evidence that justifies them: pause is on the runs page beside the failure
rate; the ramp is beside the arm-by-arm results.

## Wireframe 1: Runs and controls (built)

```
┌ PortalGo admin ─ Runs & controls │ Experiments │ Feedback │ Backlog │ Decision gates │ Economics ┐
│                                                                                                  │
│  ┌ Controls ──────────────────────────────────────────────────────────────────────────────────┐  │
│  │ Generation running                                             [ Pause generation ]       │   │
│  │ Runs started today (UTC): 142 / 300      · results cached 168 h · set via environment      │  │
│  └────────────────────────────────────────────────────────────────────────────────────────────┘  │
│  STATUS BANNER:  ✔ All clear   or   [!] Completion rate is low: 71 % of 14 live runs (< 80 %)    │
│                                                                                                  │
│  Find by ref [______]  Window [24 h ▾]  Attempted 118  Completion 86 %  p95 94 s  Refused 4      │
│                                                                                                  │
│  Top failures              Fallbacks used            Stage latency (p50 / p95)                   │
│  NO_PLACES_FOUND   9       GEOCODE → Nominatim 12   caption 2s/6s  vision 14s/40s  extract 6s/15s│
│  LLM_REQUEST_FAILED 3                                                                            │
│                                                                                                  │
│  Runs  [status ▾] [stage ▾] [platform ▾] [live/demo ▾]                                           │
│  Time (UTC)   Video            Platform   Status     Failed stage   Places   Total               │
│  14:02        tiktok.com/…     tiktok     success    —              6        29 s                │
│  13:58        youtu.be/…       youtube    degraded   enrich         4        41 s    ▸ issues    │
│                                                                                                  │
│  Recent changes:  14:10 generation paused → resumed 14:12 · 09:00 daily budget 300 (env)         │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

*Numbers in the wireframes are illustrative.*

**Pausing** is deliberately one click plus a confirmation, because pausing takes the product offline for
everyone. **Resuming** needs no confirmation, because the safe direction should be the easy one.

## Wireframe 2: Changing an experiment (built, with a proposed preview step)

```
 Experiment  email_gate            Status: RUNNING        [ Stop experiment ]
 ───────────────────────────────────────────────────────────────────────────────────────────
  Allocation   [ 10 ] %   ← slider/number, validated 0-100
  Arms         control 90 %   after_result 10 %
  Primary      completion rate   control 84 % (n=210)  after_result 86 % (n=24)   ⚠ SRM: none
  Guardrail    p95 latency       control 92 s          after_result 95 s

  [ Review change ]        ── proposed: opens a diff, nothing is saved yet ──
 ┌ Review ────────────────────────────────────────────────────────────────────────────────┐
 │ email_gate allocation   10 % → 60 %                                                     │
 │ Effect: about 50 % more visitors will see "after result" (users now: ~25/day → ~150/day)│
 │ ⚠ Above 50 % sends most users to an arm that isn't proven. Planned sample: 400 runs/arm │
 │   (24 so far).                                                                          │
 │ Reason (required): [______________________________________]                            │
 │ Type the experiment name to confirm: [____________]                                     │
 │                                      [ Cancel ]  [ Apply change ]                       │
 └─────────────────────────────────────────────────────────────────────────────────────────┘
```

Today the change applies from the form, with a checkbox confirmation above 50 %. The preview adds the two
things people get wrong under pressure: seeing the *effect* of the number they typed, and a written reason.
(The results block above is simplified: the real page shows runs, completed, clean, p50 / p95, average places
and the "was it accurate" rate for each arm.)

## How it prevents misoperation

The principle: **make the safe action easy, the dangerous action deliberate, and every action traceable.**

| Control | Where it applies | Status |
| --- | --- | --- |
| **Confirmation for high-blast-radius actions** | Pausing generation; any allocation above 50 % | Built |
| **Validation on write and on read** | Experiment config is validated when saved *and* when loaded, so a bad value can't take effect | Built |
| **Hard floor the console can't override** | `GENERATION_ENABLED=false` in the environment beats the console flag | Built |
| **Safe direction is easy** | Resume and Stop-experiment need no confirmation | Built |
| **Audit trail** | Every change records what, from → to, when and an optional note; shown as "Recent changes" | Built, but with no "who" (one shared identity) |
| **Ramps only add users** | Raising an allocation never moves existing users between arms | Built |
| **Server-side decisions** | The experiment arm is verified on the server; the browser can't choose | Built |
| **A required reason on every change** | An optional note is stored today; make it mandatory and show it in "Recent changes" | Proposed |
| **Preview the effect before applying** | Wireframe 2 | Proposed |
| **Changes that expire** | "Pause for 30 minutes", "budget +100 until midnight" revert themselves, so a forgotten emergency change can't become permanent | Proposed |
| **Undo the last change** | One click to restore the previous value, itself audited | Proposed |
| **Two-person approval** | Only for the two actions that can cost real money: raising the daily budget more than 2x, and ramping above 50 % | Proposed, for teams |
| **Login rate limit and lockout** | 5 wrong tokens from one network in 15 minutes locks that network out *without checking the token*; one network can't lock out another; fails open (logged) if the counter store is down | Built, for the sign-in form (Bearer endpoints aren't limited) |

### Permissions (proposed)

Three roles, so the person reading a dashboard can't change production:

| Action | Viewer | Operator | Owner |
| --- | :-: | :-: | :-: |
| View runs, experiments, feedback, economics | ✔ | ✔ | ✔ |
| Triage feedback, edit backlog | | ✔ | ✔ |
| Pause / resume generation | | ✔ | ✔ |
| Change experiment allocation ≤ 50 % | | ✔ | ✔ |
| Allocation > 50 %, change budget or quotas | | | ✔ |
| Manage who has which role | | | ✔ |

Implementation sketch: replace the shared token with per-person sign-in (SSO if the host organisation has it),
store the role in the session, check it in each server action, and add the person to the audit record (it has
no "who" today). The environment-variable kill switch stays as a break-glass control outside the role system.

## Success metrics

How we'd know the console is doing its job. The first two can be read from the data we already have; the rest
need small additions, marked.

| Metric | Why it matters | Source |
| --- | --- | --- |
| Time from alert to pause or rollback | The point of the whole console | Audit log timestamp vs. the time of the alert message (alert messages now exist once the check is scheduled). |
| Console-caused incidents (a change that made things worse) | The tool must not be the hazard | Audit log + post-incident review |
| Feedback queue age (oldest untriaged item) | Are we listening? | SQL below |
| Share of feedback that reached the backlog | Is feedback turning into work? | SQL below |
| Time to triage an item | Responsiveness | *Needs a `triaged_at` column on `feedback_events`* |
| Experiments with a written decision at the planned sample | Are we deciding, or drifting? | Review log in `docs/experiments.md` |

```sql
-- Untriaged feedback: how many, and how long has the oldest been waiting?
select count(*)                                                    as untriaged,
       min(created_at)                                             as oldest_untriaged,
       round(extract(epoch from now() - min(created_at)) / 3600)   as oldest_hours
from public.feedback_events
where status = 'new' and type <> 'export_outcome';

-- Of the feedback we have received in the last 90 days, how much led to a backlog item?
select round(100.0 * count(*) filter (where backlog_id is not null)
             / nullif(count(*), 0), 1)                             as pct_linked_to_backlog,
       count(*)                                                    as items
from public.feedback_events
where type <> 'export_outcome' and created_at > now() - interval '90 days';
```

## Next, in order

Done since this document was first written: the **status banner** (R1), **alert routing** (R10), the
**sign-in lockout**, and a **run reference** on every user-facing error, found with *Find by reference* on the
runs page. What remains, ordered by how much risk each removes per unit of work:

1. **A required reason on every change** and the **review step** for allocations (R5).
2. **Expiring changes and undo** (R5).
3. **Roles and per-person sign-in** (R9), when there is more than one person.
4. **Rate limits on Bearer-authenticated endpoints** (deep health, alert check, debug), which the form's
   lockout doesn't cover.

Ordered by how much risk each removes per unit of work, not by how interesting it is to build.
