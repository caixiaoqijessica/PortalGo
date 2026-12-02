# Rollout runbook

How PortalGo goes from "works on my machine" to public without finding out about problems from angry users.
Three stages, each with an entry checklist, what to watch, exit criteria and rollback triggers.

Feature-level rollouts (a new model, a different flow) use the experiment ramp in
[`../experiments.md`](../experiments.md#rollout-playbook). This runbook is for the **product launch** itself
and for any change too big to ship straight to everyone.

Related: [process](process.md) · [observability and runbook](../observability.md) · [user guide](../user-guide.md)

## How exposure is controlled

Be precise about the levers, because they are not the usual ones:

- **There is no invite list or login wall.** The site is public by URL. "10 friends" means *sharing the link
  with 10 people*, and exposure grows by widening where the link is posted.
- **The cost and abuse ceiling is the guardrails**, which are real: a daily run budget, per-email, per-visitor and
  per-IP quotas, a kill switch, and a result cache ([details](../observability.md#guardrails)). Defaults today:
  300 runs/day total, 10 per email, 3 per anonymous visitor, 30 per IP per hour.
- **Feature exposure** (which model, which flow) is controlled per experiment, with a hard stop.

So each stage below sets `DAILY_RUN_BUDGET` to match the audience. That caps the worst day at a known cost.

## Stages at a glance

| | 0. Internal | 1. Friends (about 10) | 2. Public |
| --- | --- | --- | --- |
| Audience | Builders and 2-3 teammates | ~10 people who agreed to be guinea pigs | Anyone with the link |
| Link shared with | Nobody | Direct messages only | Posts, communities |
| `DAILY_RUN_BUDGET` | 50 | 100 | 300, then raised in steps |
| Minimum time | 2 days | 5-7 days (one weekend) | Ramped over 2+ weeks |
| Question we're answering | Does it work, is it safe? | Is it useful, where does it break on real videos? | Does it hold up, does demand justify more? |

## Go / no-go checklist (before every stage)

- [ ] `npm run ci` green on the commit being released; golden-set eval within thresholds
- [ ] `/api/health` is `ok`, not `degraded` (degraded means demo data is being served)
- [ ] Kill switch tested: pause, see `GENERATION_PAUSED` for a visitor, resume
- [ ] Uptime monitor on `/api/health` exists and alerts somewhere you will see it
- [ ] Alert check is scheduled and `ALERT_WEBHOOK_URL` has been tested: you have seen one message arrive
      ([setup](../observability.md#alerts-from-thresholds-to-a-message))
- [ ] Budget and quotas set for this stage; spend alert set in Google Cloud and the AI provider
- [ ] [User guide](../user-guide.md) is current and linked from the page; feedback buttons work
- [ ] You know the rollback for *this* release (below) and who is on call this week
- [ ] A migration, if any, was applied first and is additive

## Stage 0: internal

**Do:** run 30+ real videos across TikTok, Instagram and YouTube, including bad ones (no caption, private,
non-English, a very long list). Use the preview deployment first, then production with the link unshared.
Try to break the guardrails: exhaust a quota, trip the budget, pause and resume. Make an alert fire on
purpose (lower `DAILY_RUN_BUDGET` in a preview) and check the message arrives and the banner agrees.

**Watch** (`/admin/runs`, last 24 h): completion rate, top failure codes, p95 latency, cost per completed run
against the [unit-economics model](../unit-economics.md).

**Exit when:** completion ≥ 80 % on the videos you'd expect to work; every failure maps to a known error code
with a sensible user message; no guardrail surprises; cost per run within 2x of the model's estimate.

## Stage 1: friends (about 10)

**Do:** send each person the link, the one-paragraph [user guide](../user-guide.md), and one ask: "use it on
videos *you* actually save, and tell me when it's wrong". Offer a way to reach you directly. Ask for the
"Was this list accurate?" answer and the **Wrong place?** button first, because those are the cheapest signal to give.

**Watch:** same dashboard, plus `/admin/feedback` daily. Read every wrong-place report; that is the labelled data
the golden set is missing. Turn recurring ones into golden-set cases (`evals/README.md`).

**Exit when** (all of):
- ≥ 30 live runs from real users, completion ≥ 80 %
- "Yes" on ≥ 60 % of rated runs (the *Was this list accurate?* question), and no wrong-place pattern we don't understand
- No guardrail refusals for legitimate users (`CAPACITY_REACHED` and `DAILY_QUOTA_EXCEEDED` mean limits are
  wrong, not that users are bad)
- At least a handful of "I'd use this again" signals (repeat runs, or the survey's PMF question)

## Stage 2: public

**Do:** ramp the audience, not the code. Announce in the smallest place first, hold a day, widen. Raise
`DAILY_RUN_BUDGET` one notch at a time (for example 300 → 600 → 1000) only after a day below 50 % burn.
Keep the [decision-gate review](../decisions/README.md) running monthly: public traffic is what finally
gives accounts and payments real numbers.

**Watch:** the alert thresholds in [observability](../observability.md#suggested-alert-thresholds-starting-points-tune-after-a-week-of-data),
daily budget burn, refusals per day, and the cache hit rate (a popular video should cost once).

**Review points:** day 1, day 3, day 7 after each widening. Write three lines each time: what we saw, what we
changed, what we'll watch next.

## Rollback

Pick the **smallest** action that stops the harm. Reverting is always allowed and never needs a debate.

| Symptom | Trigger | Action | Time |
| --- | --- | --- | --- |
| Bad deploy: errors up right after a release | Completion < 80 % (≥ 10 runs, 1 h), or a new error code in `/admin/runs` | Vercel → Deployments → promote the previous deployment, then revert the PR | Minutes |
| Cost spike | Budget burn > 80 % before mid-day, or an unexplained cost per run | Pause generation in `/admin/runs` → Controls (reason required; a timed pause resumes by itself); lower `DAILY_RUN_BUDGET` | Seconds |
| Wrong places shown (trust problem) | Wrong-place reports clustering on one platform or video type | Revert if from a deploy; if from the model, set the `extraction_model` experiment back to control | Minutes |
| Abuse or runaway client | One IP or visitor hitting limits repeatedly | Lower `HOURLY_RUNS_PER_IP`; keep the kill switch ready | Minutes |
| A dependency is down (Google, AI provider) | Health check `degraded` or failures on one stage | Nothing to roll back: the [degradation ladder](../observability.md#reliability-timeouts-retries-and-the-degradation-ladder) keeps serving; pause only if results become wrong | n/a |
| Bad experiment arm | SRM flagged, or guardrail metric worse than the stop condition | *Stop experiment* in `/admin/experiments`: everyone back to control in ~10 s | Seconds |

The **kill switch has two layers on purpose**: the console flag (audited with who and why, instant, operators and
owners; can be timed, and can be undone) and the
`GENERATION_ENABLED` environment variable (needs a redeploy, and the console cannot override it). The second
exists so that a person on the console can never turn back on something the owner deliberately turned off.

After any rollback: write down what triggered it, what the user saw, and what check would have caught it
earlier. If the answer is a test or a golden-set case, add it before re-releasing.

## Communication

| Audience | What | Where |
| --- | --- | --- |
| Friends | A direct message at start, a thank-you with what changed from their feedback | Direct |
| Public | Short note of what's new and known issues | `CHANGELOG.md`; the page itself if it affects use |
| During an incident | One line: what's wrong, what users should do, when to check again | Status note on the page or the channel where the link was shared |

## Support

Four ways in, in the order most people will use them, all of which end up in the same triage queue:

1. **In the product:** the *Was this list accurate?* buttons, **Wrong place?** on any place's photo, and
   **Suggest an improvement**, all on the result page. Reviewed in `/admin/feedback`, prioritised in `/admin/backlog`.
2. **GitHub issues** using the bug and feature templates (for people comfortable with GitHub).
3. **Direct message or email** to the person who sent the invite (stage 1).
4. **Self-service:** the [user guide](../user-guide.md), including a table of every error message and what to do.

When someone reports an error, ask for the **reference** at the end of the message (for example
`Reference: 1a2b3c4d`) and paste it into `/admin/runs` → *Find by reference*. That opens the exact run and its
issue chain, so nobody has to describe what they did.

Service levels while it is a side project: acknowledge within 2 working days; a "wrong place" report is
read within the week. Do not promise more than this.

**Open decision:** a dedicated support address or channel (a shared inbox, or a community chat) hasn't been
chosen. Choose it before stage 2, and put it in the user guide and the issue template.

## Known gaps (be upfront about these)

- Alert delivery works but needs setup: a webhook and a scheduler for `/api/alerts/check`. Until that's done
  only the banner on `/admin/runs` alerts, and someone has to look at it.
- The alert check judges rates over the last hour and needs at least 10 runs to do so. In stage 1 (about ten
  people) traffic will be below that, so rely on the banner, the health, budget and config alerts, and on
  reading `/admin/runs` yourself.
- No invite list or per-user allow-list: stage 1 relies on the link staying private.
- Cost thresholds are starting points, not derived from usage; tune them from `generation_runs` after a week.
