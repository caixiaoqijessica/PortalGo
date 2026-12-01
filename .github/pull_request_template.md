## What and why

<!-- One or two sentences. What problem does this solve for a user or for us? Link the issue. -->

Closes #

## How it was tested

- [ ] `npm run ci` passes locally (lint, typecheck, tests, build)
- [ ] Tried it in the Vercel preview deployment (link in the PR checks)
- [ ] If it changes extraction (prompt, model, filter): `npm run eval` is still within thresholds, and I added or updated a golden-set case

## Risk and rollout

- **Blast radius** (who is affected if this is wrong):
- **How to roll back** (revert the PR, flip a flag, turn the kill switch off):
- [ ] Behind a flag / experiment, or small enough to ship to everyone
- [ ] New or changed environment variables are in `.env.local.example` and set in Vercel
- [ ] New database tables/columns have a migration in `supabase/migrations/`

## Metrics

<!-- Which number should move, and where do we look? Name the metric and the query/dashboard. -->

## Docs

- [ ] User-facing change: `docs/user-guide.md` updated
- [ ] Notable change: added a line to `CHANGELOG.md` under *Unreleased*
