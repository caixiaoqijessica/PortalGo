# Demo mode: run PortalGo with no accounts

You can show the whole product, including the admin console, on your own computer with no Firebase,
Supabase, AI or Google account, no keys and no cost.

```bash
nvm use          # Node 22 or newer
npm install
npm run demo     # builds (about 30 s), then serves http://localhost:3000
```

Open <http://localhost:3000> for the product and <http://localhost:3000/admin/runs> for the console. The
sign-in page lists the three demo accounts, so there is nothing to remember. `PORT=4000 npm run demo` uses
another port; `npm run demo -- --no-build` skips the build when nothing has changed. Stop with Ctrl+C.
Everything resets when the server restarts.

The demo also has a **Sign in → Continue as demo user** button, so the optional accounts (saved lists, My
lists, download and delete) can be shown with no Firebase project. The demo user, its lists and its sign-in
live in memory like everything else here; in demo mode the sample lists can be saved, which a real site never
does. See [accounts.md](accounts.md).

A purple banner on every page says **Demo mode: every number, user and video here is synthetic**. It is
there on purpose, so no one watching a screen-share can mistake the demo for real traffic.

## What it is, precisely

**Real:** all of the application code. The guardrails, the error handling, the alert rules, the experiment
statistics, the decision gates, the roles, the audit log and undo are the same code that runs in production.
The two in-memory databases are real implementations of the same interfaces the app uses, and the 400+ tests
run against them too.

**Synthetic:** every user, video, venue, count and price. The "extraction" is the built-in sample list
(Tokyo, Kyoto, Paris, Bali), not an AI reading a video; a pasted link gets a labelled sample list instead of
an error. About two weeks of history is generated each time the server starts, shaped like a small product:
a weekly rhythm, ~90 % completion, some failures, repeat visitors, two running experiments, partly triaged
feedback and a survey. Prices are labelled illustrative.

**Not exercised:** real AI extraction, real Google geocoding and Places (no photos or ratings), real
Firestore and Supabase, yt-dlp and ffmpeg, Vercel. Say so if asked.

## Ten-minute walkthrough

| Min | Where | Do | What it shows |
|---|---|---|---|
| 0:00 | `/` | Type any email, press **Try Demo** | The product: a list and map from a link, **Wrong place?** on each photo, the export bar. Feedback works in demo mode so you can show it. |
| 2:00 | `/admin/runs` | Sign in as the **owner** | "All clear" banner, the controls, who changed what and why, with **Undo** on the latest changes. |
| 3:00 | `/admin/runs` | Press **Replay an incident** | The banner turns into a warning that names `GEOCODE_DENIED` in 14 runs. This is the failure the project started with. Open the table: every failed or degraded run has a **Ref**. |
| 4:30 | `/admin/runs` | **Pause generation**: a reason, a length (try 15 minutes), tick the box. Then **Undo** it. | The dangerous action is deliberate and traceable; the safe one is easy. The log says who, why, before and after. |
| 5:30 | `/admin/experiments` | Type 60 in a share and press **Review change** | A plain-words preview before anything is saved. Above 50 % it wants an owner and the experiment's name typed in full. |
| 6:30 | sign out, sign in as the **viewer** | Open the same pages | Read-only: no forms. The server refuses the actions anyway. |
| 7:30 | `/admin/feedback`, `/admin/backlog` | Triage an item, link it to a backlog item | Feedback becomes a RICE-ranked backlog. |
| 8:30 | `/admin/decisions`, `/admin/economics` | Read the verdicts | "Not yet" for accounts; one payments signal met. The thresholds were fixed before the data existed. |
| 9:30 | `/admin/runs` | **Reset the demo data** | Back to the start, ready for the next run-through. |

## How it works

Demo mode swaps the two data stores. `lib/firebase-admin.ts` and `lib/supabase/admin.ts` return in-memory
versions when demo mode is on:

| File | What it is |
|---|---|
| `lib/demo/mode.ts` | The switch, its safety rule, and the demo accounts |
| `lib/demo/memory-firestore.ts` | The Firestore slice the app uses. Also what the test suite runs on |
| `lib/demo/memory-supabase.ts` | A small query engine: filters, order, limit, count, insert, upsert, update, delete, and the database-generated RICE score |
| `lib/demo/seed.ts` | The synthetic data, a pure function of the clock and a seed |
| `lib/demo/store.ts` | Creates and seeds the stores once per server process |
| `scripts/demo.js` | The launcher |

**The story doesn't depend on when you start it.** Early on, the demo opened on an alert about one time in
five and the product-fit number swung either side of its threshold, because they came from random draws. The
numbers that carry the story are now set by construction (a guaranteed-healthy last hour, exact survey
counts, a fixed pattern for returning visitors), and tests start the demo at hundreds of different times to
prove it.

## Safety rules

- It must be asked for (`DEMO_MODE=true`), and `npm run demo` does that for you.
- It **refuses to turn on if real Firebase or Supabase credentials are present**, so it can never shadow a
  real deployment. `GET /api/demo/status` says why if you asked and it declined.
- The launcher **blanks every real credential** for its own process (Firebase, Supabase, AI, Google,
  analytics, admin, alerts), even if they are in your `.env.local`, so a demo can't write to a real database,
  spend credits or send analytics events.
- The demo accounts and the demo tools exist only in demo mode.
- Don't deploy it as a shared demo site. On a serverless host each instance would have its own memory, so the
  data would differ between requests.

## Troubleshooting

- **The map is blank:** the tiles come from OpenStreetMap, so they need internet. Everything else works
  offline once built.
- **The build fails fetching fonts:** the build downloads Google Fonts, so it needs internet. Run it again.
- **"Port in use":** `PORT=4000 npm run demo`.
- **It says Node 22 is needed:** `nvm use` (there is an `.nvmrc`).
- **A change doesn't show:** you used `--no-build`. Drop the flag.
