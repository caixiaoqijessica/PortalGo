# Golden-set evaluation

PortalGo's core promise is "give us a video, get back the places it mentions". The step that does this
(`lib/extract-places.ts`) asks an LLM for place names, then filters out anything it can't back up from the
video's own text. Unit tests can't tell you whether that is *good*, and a model or prompt change can make it
worse without breaking a single test. This folder is how we measure it.

## What it measures

Each case in `cases/` is a small, **synthetic** source text (caption, hashtags, on-screen text) plus the places
a careful human would extract from it. The run scores the names PortalGo returns against that list:

| Metric | Meaning |
| --- | --- |
| **Precision** | Of the places we show, how many are right. Low = users get wrong places. |
| **Recall** | Of the places in the video, how many we found. Low = users miss places. |
| **Hallucination rate** | Places returned that are not in the expected list (1 − precision). The one that costs trust. |
| **Exact-match rate** | Share of cases where the whole answer was right. |

Precision/recall are micro-averaged (summed over all places), so a 12-place list counts for more than a 1-place
list. Error cases ("no caption → must fail with `INSUFFICIENT_SOURCE_TEXT`") pass or fail on the error code.

## Two ways to run it

```bash
npm run eval                      # OFFLINE: replay recorded model answers. Free, deterministic, runs in CI.
ZHIPU_API_KEY=... npm run eval -- --live            # LIVE: ask the real model the same questions. Costs money.
ZHIPU_API_KEY=... npm run eval -- --live --record   # ...and save its answers into the case files
npm run eval -- --case paris-typographic-apostrophe # one case
npm run eval -- --json                              # machine-readable
```

* **Offline** tests everything *after* the model: JSON parsing, the hallucination filter, de-duplication,
  the confidence cut-off and error handling. The model's answer is recorded in the case file and the network is
  blocked, so the result only changes when our code changes. This is the CI gate (`npm test` runs it through
  `tests/evals/golden.test.js`).
* **Live** tests the model itself. Use it before switching model, version or prompt: run it on the current
  setup, change one thing, run it again, compare. It is never run in CI (cost, rate limits, non-determinism).

Exit code is `0` inside the thresholds, `1` if a threshold is missed or a case fails unexpectedly.

## Thresholds

`thresholds.json` has one block per mode. Offline is **zero tolerance** (it is deterministic, so any drop is a
regression). Live starts at conservative numbers for a noisy model; after the first live run, record the
baseline and tighten them to just below it so future drops are caught.

## Known limitations

A case with `"knownLimitation": "..."` is a documented weakness: it is run and reported but doesn't count against
the gate. They keep the weak spots visible instead of hiding them:

| Case | Weakness |
| --- | --- |
| `city-returned-as-place` | The city name appears in the source, so "Tokyo" passes as a place. |
| `creator-handle-as-place` | A creator handle in the text passes the "is it in the source" check. |
| `real-quote-launders-invented-name` | A real sentence quoted as evidence lets an invented name through. |
| `long-list-twelve-with-uncertain` | True places the model rates under 70 % are dropped (precision over recall, by design). |

`tests/evals/golden.test.js` fails when a limitation starts passing, which forces whoever fixed it to delete the
flag and move the case into the gate. The list can't go stale.

## Adding a case

1. Write the source text the way a platform would give it to us (see an existing case), and the expected places.
2. Add `modelOutput` (what the model returned, as an object) or `modelOutputRaw` (a string, for malformed output).
   For a real case, run with `--live --record` once and review what it recorded.
3. `npm run eval -- --case <id>`; if the failure shows a genuine weakness, either fix the code or set
   `knownLimitation` with a one-line reason. Never edit `expected` to make a case pass.

Use synthetic text only. Do not paste real users' captions or scraped content into the repo.

## What it found the first time it ran

Three of the 21 cases failed on day one, from two real bugs that every earlier test had missed:

1. **Typographic apostrophes.** `normalizeForMatch` tried to unify `’` and `'`, but the character class
   contained the same straight quote twice, so it did nothing. A caption with `L’Ami Jean` (what an iPhone
   keyboard types) never matched the model's `L'Ami Jean` and a real place was silently dropped.
2. **No evidence = no check.** `evidenceOk = !place.evidence || …` meant a place with no quote was never
   challenged, so an invented place with a missing `evidence` field walked straight through the hallucination
   filter, which is its only job.

Both are fixed in `lib/extract-places.ts`, and the cases (plus two inline regression tests) stay as guards.
