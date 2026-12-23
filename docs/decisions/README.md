# Decision records

Short records for choices that are expensive to reverse. Each says what we decided, why, what we
considered, and, for decisions we are deliberately **not** making yet, exactly what evidence would
change that.

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-user-accounts.md) | Build user accounts? | **Accepted**: built behind `NEXT_PUBLIC_ACCOUNTS_ENABLED` by owner override; the evidence gates stay as instruments |
| [0002](0002-payments-and-pricing.md) | Build payments / a paid plan? | **Gated**: not built; build only if the evidence gate passes |
| [0003](0003-trips-platform.md) | From one video to whole trips (solo, then groups, expenses, community) | **Accepted**: phase 0 under way |

Statuses: **Proposed** (under discussion) · **Accepted** (decided, being done) · **Gated** (decided
*not to build yet*; the gate says when to revisit) · **Superseded** (replaced by a later record).

## Why gate instead of "just build it"

Accounts and payments are the two features that are easy to start and hard to undo: they bring
personal data, security duties, support load, tax and refunds, and they change what the product is.
Building them before there is evidence people want them is the classic way a small product loses
months. So we decided the evidence first, and built the **instruments** (survey, price test,
waitlist, remote-open counter, cost model) before the features.

The gates are live in the admin console at **`/admin/decisions`**; unit economics at
`/admin/economics`; the same numbers as SQL in `supabase/queries/decisions.sql`.

## Rules for the gates

1. **Agree thresholds before looking.** They are constants (`THRESHOLDS` in `lib/decisions/gates.ts`)
   with a rationale in each record. If one must change, change it in a commit that says why and note
   it in the record's review log. Never quietly move a threshold after seeing the data.
2. **A gate needs its threshold *and* its sample size.** Below the minimum sample the status is
   "collecting data", never "met".
3. **All gates, not any.** Each gate measures something different (habit, need, stated demand,
   action, economics). One noisy signal must not be enough.
4. **Passing means "look seriously", not "build".** It triggers a deliberate decision, the next
   evidence step, and a small pilot, never a full build.
5. **Stated interest is discounted.** Survey answers overstate real behaviour, so payments also need
   an action signal (waitlist) and numbers that still work after a haircut.

## Monthly gate review (30 minutes)

1. Open `/admin/decisions`. Note each gate's value and sample size.
2. Compare to the **unchanged** thresholds. Don't re-argue them in the meeting.
3. Decide for each record: *stay gated* (collect more), *start discovery* (talk to users, next
   evidence rung), or *start the pilot*.
4. Add a row to that record's **Review log** with the date, the numbers and the decision, and what
   you will do before the next review. If nothing changed, say so: a boring log is a healthy gate.

## Template

```
# NNNN — Title
Status:  Proposed | Accepted | Gated | Superseded      Owner:  <name>      Reviewed: monthly

## Context        What problem, what we know, what we don't
## Options        At least three, including "do nothing"; why each was or wasn't chosen
## Decision       What we decided (for Gated: the gate, with thresholds and why each)
## If the gate passes   The smallest thing we would build first
## Risks          And how we'd contain them
## What would change our mind   In both directions
## Review log     Date | Numbers | Decision | Next step
```
