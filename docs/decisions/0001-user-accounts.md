# 0001 — Build user accounts?

**Status:** Gated (not built) · **Owner:** _you_ · **Reviewed:** monthly · **Live gate:** `/admin/decisions`

## Context

Today PortalGo has **no accounts**. Identity is an email address collected up front (or, in the
email-after-result experiment, at export) with no password and no verification, plus data kept in
the browser. A finished list is saved server-side for 30 days and opens from an unguessable link, so
it can already be shared and reopened on another device. Limits are enforced per hashed email, per
hashed IP and globally.

What accounts would add: lists and history that follow a person across devices indefinitely, a way
to give known users higher limits, and the identity a paid plan would need (see
[0002](0002-payments-and-pricing.md)).

What accounts would cost: sign-in and session code; recovery when people lose access; **personal
data we then must protect, retain, export and delete**; a bigger breach surface; support load; and
friction that lowers the number of people who reach their first list.

What we don't know: whether anyone returns, whether anyone needs their lists on another device, and
whether anyone is asking for this. Those are the three things the gate measures.

## Options

| Option | What it is | Verdict |
|--------|-----------|---------|
| **A. Keep today's model** | Email as a soft identity, link-based sharing, 30-day server copy | **Chosen for now** |
| B. Passwordless "magic link" | Verify an email by link; no passwords stored; lists attach to the verified email | Preferred design **if** the gate passes |
| C. Social login | "Continue with Google" | Possible later; adds a third-party dependency and no clear gain over B |
| D. Username + password | Classic accounts | Rejected: highest risk and support cost for the least gain |
| E. Longer-lived links only | Raise the list retention from 30 days | Cheap stopgap if portability complaints appear before the gate passes |

## Decision

**Do not build accounts yet.** Revisit when **all three** gates are met. Each measures a different
thing, so one noisy signal can't trigger a build.

| Gate | Measures | Threshold | Minimum sample | Why this number |
|------|----------|-----------|----------------|-----------------|
| Repeat use | Habit: share of active users (email or browser) with 2+ completed lists in 28 days | ≥ 20 % | 50 active users | Accounts only pay off for people who return; one-off use needs no login |
| Remote opens | Need to be portable: lists opened in a browser that didn't create them, per 100 completed lists | ≥ 10 per 100 | 30 completed lists | This is the cleanest observable proxy for "my list should follow me"; it also counts shared links |
| Stated demand | Users ask for it: feedback you triaged under the theme `accounts` (90 days) | ≥ 5 items | none | People tell you what annoys them; a handful of unprompted asks is a real signal |

These are **proposals**, set before looking at data (see the gate rules in the README). Known limits:
a person using two devices counts as two users, which *understates* repeat use; remote opens include
other people opening a shared link, which is a separate but related reason to want accounts; the
stated-demand gate depends on you actually tagging feedback.

## If the gate passes

Smallest useful version, estimated at a few person-weeks including privacy review and QA (refine
before committing):

1. **Passwordless email link** (Firebase Auth email link or Supabase Auth): no passwords, no profile.
2. **"Claim my lists"**: attach existing lists to a verified email. Anonymous use still works; accounts
   are optional.
3. A simple **history page**. Nothing else: no profile, no social, no teams.
4. **Quotas by account** (per-user limit applies to the account; the IP limit and global budget stay).
5. **Data duties from day one:** a delete-my-account path, a retention policy, and an updated privacy
   notice. Store only the email and list ids.

## Risks

| Risk | Containment |
|------|-------------|
| Fewer people reach their first list because of sign-in friction | Keep anonymous use; make accounts opt-in; measure activation before/after (the experiments framework applies) |
| Account takeover through the email link | Short expiry, single use, rate-limit sends, notify on new device |
| Personal-data liability (breach, deletion requests, regional privacy law) | Minimise what is stored; delete path; retention limits; privacy review before launch |
| Vendor lock-in on the auth provider | Keep our own user id; store the provider id as a column; avoid provider-specific features |
| Quota evasion by creating many accounts | Verified emails, the IP limit and the global daily budget remain the backstops |

## What would change our mind

- **Toward building sooner:** support requests to "recover my list" that links don't solve; a partner
  or a paid plan that requires identity; a measured drop in repeat use that traces to lost lists.
- **Toward never building:** repeat use stays below the gate for months while lists are shared a lot
  (then links are the product and retention isn't); or option E (longer-lived links) removes the pain.

## Review log

| Date | Numbers (repeat use · remote opens · accounts feedback) | Decision | Next step |
|------|---------------------------------------------------------|----------|-----------|
| _initial_ | Not measured yet: instruments added in Phase 4 | Stay gated | Collect data; first review one month after launch |
