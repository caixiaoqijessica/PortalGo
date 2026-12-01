# Changelog

All notable changes to PortalGo. Format follows [Keep a Changelog](https://keepachangelog.com/);
the project doesn't use version numbers yet, so entries are grouped by delivery phase (see `docs/delivery/`).

## [Unreleased]

### Added
- Continuous integration: lint, typecheck, tests, golden-set eval and production build on every pull request
  (`.github/workflows/ci.yml`).
- In-repo automated tests (240+) using Node's built-in runner, with in-memory fakes for Firestore and Supabase.
  No new dependencies. Run with `npm test`.
- Golden-set accuracy evaluation of place extraction (21 synthetic cases, precision / recall / hallucination
  rate, offline replay and live modes). Run with `npm run eval`. See `evals/README.md`.
- Pull-request and issue templates, Dependabot, delivery process and rollout runbook (`docs/delivery/`),
  architecture note (`docs/architecture.md`), user guide (`docs/user-guide.md`), admin console design
  (`docs/design/admin-console.md`).

### Fixed
- **Hallucination filter let places through when the model gave no evidence.** A place with an empty
  `evidence` field skipped the check entirely, so an invented place could be returned. It now has to appear in
  the source text like any other.
- **Real places were dropped when the caption used typographic apostrophes.** `L’Ami Jean` (iPhone keyboards)
  did not match the model's `L'Ami Jean`. Quotes are now unified before matching.
- Lint is clean with `--max-warnings 0` (a state-in-effect warning and an unused parameter).

### Changed
- Requires Node 22 or newer (`.nvmrc`, `engines`).

## Phase 4: Decisions and research

### Added
- Decision gates for accounts and payments, with thresholds evaluated from measured data.
- Unit-economics model (cost per run from measured API usage, break-even price).
- PMF and price-interest survey (one server-assigned price per visitor), waitlist, remote-open counter.

## Phase 3: Experiments and feedback

### Added
- Experiment framework: sticky deterministic bucketing, ramps that only add users, audited config, sample
  ratio mismatch check, significance test and sample-size calculator.
- Email-gate A/B test (the arm is verified on the server, never trusted from the browser).
- Feedback loop: ratings, "wrong place" reports, suggestions, export outcomes; triage queue and RICE backlog.

## Phase 2: Guardrails

### Added
- Kill switch (environment variable and audited console flag).
- Per-user, per-visitor and per-IP daily quotas with fail-closed Firestore transactions and refunds; global daily
  budget.
- Result cache keyed on the canonical video URL, and share links.
- Timeouts and bounded retries on every outbound call; soft run deadline; stop calling a denied Google API for the
  rest of a run.

## Phase 1: Observability

### Added
- Per-run tracker: stage timings, API call counters, structured log line and a `generation_runs` table.
- Error taxonomy (fatal / reject / degrading / info) and run statuses (success, degraded, failed, rejected).
- Health check, token-protected admin console, metric SQL (`supabase/queries/`).

## Phase 0: Starting point

### Added
- MVP: paste a TikTok, Instagram Reel or YouTube Short link, get the places in it, enrich them with Google data,
  export to Google Maps; email lead capture; Google Analytics.
