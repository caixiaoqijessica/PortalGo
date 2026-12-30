# Changelog

All notable changes to PortalGo. Format follows [Keep a Changelog](https://keepachangelog.com/);
the project doesn't use version numbers yet, so entries are grouped by delivery phase (see `docs/delivery/`).

## [Unreleased]

### Added
- **YouTube descriptions and Instagram captions.** YouTube videos are read from the watch page (title, channel,
  description, chapters) instead of the title alone, and videos up to 3 minutes without a list also have their
  on-screen text read (`lib/youtube-content.ts`). Instagram captions are read through yt-dlp, because Instagram's own
  public answer needs a Meta app. New code `VIDEO_UNREADABLE`: when a site shows us nothing, the message says so, and
  no AI call is made.
- **Tidying up a trip.** Owners and editors can remove a wrong place or a video (with the places only it mentions),
  and save the places shown to Google Maps. Routes: `DELETE /api/trips/:id/places/:placeId` and
  `DELETE /api/trips/:id/sources/:sourceId`.
- **Privacy page** (`/privacy`), a "nothing here" page, an error page and `robots.txt`.
- **Trips page** (decision 0003; off by default). `/trips` lists and starts trips; `/trips/{id}` adds videos, shows
  all their places in one list and on a map, and takes a want, maybe or skip from each person. The owner can invite
  friends with a link (`/join/{token}`, one per trip, up to 20 people), turn it off and remove people. Members see
  names and votes, never emails. New table `trip_invites` (`supabase/migrations/20261229000000_trip_invites.sql`),
  routes under `/api/trips/:id/invite`, `/api/trips/:id/members/:key` and `/api/trips/join`.
  `NEXT_PUBLIC_TRIPS_ENABLED=preview` turns trips on without linking to them. The demo has two sample trips.
- **Day plans in accounts and on share links.** A plan is kept with a list that is in an account and opens on the
  person's other devices; the newest version wins. A share link can show it ("Include my day plan and its dates");
  existing links don't until the owner turns it on. Visitors can change a shared plan for themselves, and saving the
  list copies it. Plans are in the account export and are deleted with the list or the account.
- **Plan my days.** A button on every places list splits the selected places into 1 to 7 days (`lib/day-planner.ts`):
  neighbours share a day, places are visited when open, meals land at lunch and dinner, and what doesn't fit is listed
  instead of crammed in. Stops can be reordered, moved or taken out, and each day opens as a route in Google Maps. The
  plan is made in the browser and kept there. `POST /api/plan-notes` then asks the AI for a name and a tip per day; it
  only sees names from the saved list, is limited to 20 requests an hour per IP and 500 a day in total, and stops with
  the generation kill switch. Travel times are estimates from distance.
- **Choose the sign-in methods** (`NEXT_PUBLIC_SIGN_IN_METHODS`), so the page offers only what is enabled in Firebase.
  Apple, which needs a paid developer membership, is off by default.
- **Example link on the home page.** The link box starts with a real public video (five Paris restaurants). Clicking
  the box selects it, so pasting replaces it.
- **Price ranges.** A place shows Google's price range ("¥1,000–2,000") when there is one, instead of "$$" or a dash.
- **Other AI services.** `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL` point extraction at any OpenAI-compatible service
  instead of Zhipu (`lib/ai-provider.ts`). `AI_VISION_MODEL` picks the model that reads on-screen text.
- **Background runner for trip imports** (decision 0003, phase 0; off with the rest of trips). Adding videos to a trip
  now starts a Vercel Workflow run (`workflows/import-trip-videos.ts`) that processes each video as its own durable
  step (`lib/trips/import.ts`) and merges its places into the trip. At most 3 videos at once per person and 2 per
  platform. Each video checks the kill switch (a pause waits, up to 2 hours), the result cache, a monthly allowance
  per account (`TRIP_VIDEOS_PER_MONTH`, default 60, a placeholder until the cost per video is known) and the shared
  daily budget. Failures that aren't the video's fault are refunded and retried after 1 and 5 minutes; the rest are
  recorded on the video. Adding a failed link again retries it, as does one stuck for a day (`retried` in the
  answer). Runs are logged with goal `trip_import` and no subject, so a batch doesn't look like repeat use. New code
  `TRIP_ALLOWANCE_REACHED`. Not yet tried on Vercel with real videos. New dependency: `workflow`.
- **Trips API** (decision 0003, phase 1 begins; off by default: `NEXT_PUBLIC_TRIPS_ENABLED`, which also needs
  accounts on and the Supabase service key). `GET`/`POST /api/trips` list and start trips; `GET`/`PATCH`/`DELETE
  /api/trips/:id` open, change and delete one; `POST /api/trips/:id/sources` adds a batch of up to 30 video links
  (queued: nothing processes them until the background runner exists); `PUT
  /api/trips/:id/places/:placeId/rating` sets or clears the caller's want / maybe / skip. Every route needs a
  verified, signed-in person, and writes must come from PortalGo itself; the store decides who sees and changes
  what, and strangers get the same 404 as for a trip that doesn't exist. Bodies are size-capped (413), starting
  trips and adding videos share an hourly brake per account (`TRIPS_WRITES_PER_HOUR`, default 60; refused if it
  can't be checked), and database failures answer 503 with no detail. Counters: `trip_created`,
  `trip_videos_added`. No page uses the API yet.
- **Merging places across a trip's videos** (`lib/trips/merge.ts`). The same Google place id means the same place;
  without one, places within 150 m with matching names are merged (or, when one has no coordinates, exactly equal
  names). When in doubt places stay apart. What the trip already has wins; gaps are filled from the new video;
  saving a video again changes nothing. `savePlacesFromSource` in the store is what the runner will call for each
  finished video: it is safe when two videos of a trip finish together (each change applies only if the place is
  unchanged since it was read, and the unique key settles who adds a new place; the loser plans again).
- **Google's place id is kept** on each place (`PlaceDetails.googlePlaceId`), from the Places lookup that already
  asked for it. Results cached before this change don't have it and age out with the cache; merging falls back to
  name and distance for them.
- **Trip data model** (decision 0003, phase 0; no page uses it yet). A migration,
  `supabase/migrations/20261223000000_trips.sql`, adds `trips`, `trip_members` (owner / editor / viewer, one owner per
  trip), `trip_sources` (one row per video link, unique per trip by video identity, with import status),
  `trip_places`, `place_ratings` (want / maybe / skip; foreign keys tie each rating to a place on the same trip and
  to a member) and `trip_itineraries` (versioned). Row-level security on with no policies; keyed by the Firebase uid.
  `lib/trips/store.ts` is the access control: only members see a trip (strangers get the same "not found" as for a
  missing trip), owners and editors change it, viewers only look, only owners delete. It creates, lists, opens,
  updates and deletes trips, adds batches of up to 30 links (each video once per trip, 200 per trip, safe when two
  batches race) and sets ratings; `lib/trips/rules.ts` holds the limits and input checks. Account export includes
  trips; account deletion deletes owned trips, memberships and ratings and clears the uid elsewhere, and tolerates
  the migration not being applied yet. The in-memory Postgres stand-in (`lib/demo/memory-supabase.ts`) now enforces
  composite and unique keys (including partial ones), foreign keys, `on delete cascade`, uuid columns, `upsert`
  with `onConflict` / `ignoreDuplicates`, and all-or-nothing requests. Tests: 44 new; each safeguard was checked by
  breaking it.
- **Decision record 0003, "From one video to whole trips"**: the trips roadmap (solo planner, then groups,
  expenses and community), the options turned down, risks, and what would change our mind. The product brief gains
  the trips direction, the next north star ("trips planned") and gates for video file upload and partner
  bookings; the architecture doc plans bulk import on the queue-and-worker design (Vercel Workflow recommended,
  not built).
- **Public profiles** (needs accounts on). A person can turn on a page at `/u/{handle}` that shows their display name,
  a one-line bio, the month they joined and the shared lists they pick (up to 30), each opening its share link. Off
  by default; managed on a new **Profile** page (`/account/profile`, also in the account menu), which now also holds
  the display name (moved from My lists, which shows a profile summary instead). Handles are 3–30 lowercase
  letters, digits and hyphens, with PortalGo-like and page names reserved; they are claimed in `handles/{handle}`
  in the same transaction that sets them, and renaming frees the old one. Bios are one line, up to 160 characters,
  with no email or link. Showing an unshared list shares it; stopping a share or removing the list takes it off the
  profile. Profiles never show the uid or email, are `noindex`, render per request, and show one "not available"
  page for every missing case. Export and account deletion cover the profile and handle. New routes
  `PATCH /api/account/profile` and `PUT /api/account/lists/:id/profile`; `GET /api/account` returns `profile`. The
  in-memory Firestore gains `delete` in transactions. New counters `profile_published`, `profile_opened` and GA4
  events `profile_viewed`, `profile_saved`, `profile_list_toggled`, `profile_link_copied` (no names or handles).
  Design and privacy rules: `docs/accounts.md` → Profiles. Tests: 40 new (profile store and rules, profile
  routes, client calls).
- **Share a list by link, and save lists others share** (needs accounts on). **Share** on a list, or on My lists,
  makes a link, `/s/{shareId}`, that anyone with it can open, and that works until the owner stops sharing, removes the
  list or deletes the account; each ends it at once. The link has its own random id, points at the owner's private
  copy without holding content, and renders per request; share pages are `noindex` and preview the title and place
  count. An optional display name (checked: 1–40 characters, no email or link, not "PortalGo") appears as
  "Shared by …" only on links where the owner turns it on. Whoever opens a link can save a copy to their account
  ("Shared with you"), or keep it in the browser and add it after signing in, even after the list's own 30 days.
  Without an account, Share offers the list's own 30-day link and its end date. Export and account deletion cover
  share links and the name. The list page's UI moved into `components/places/PlacesView.tsx` so both pages use it;
  the unused `components/ExportButtons.tsx` is gone. New counters `list_shared`, `share_stopped`,
  `shared_list_opened`, `shared_list_saved` and GA4 events `share_opened`, `share_link_created`,
  `share_link_copied`, `share_name_toggled`, `share_stopped`, `shared_list_saved` (no ids or names). Design and
  privacy rules: `docs/accounts.md` → Sharing. Tests: 42 new (share store, display-name rules, link previews, the
  share and name routes, saving through a link).
- **Optional user accounts** (off by default: `NEXT_PUBLIC_ACCOUNTS_ENABLED`). Sign in with Google, Apple, an
  emailed link or email and password (verification and password reset included), through Firebase Authentication.
  The browser signs in with the Firebase SDK (loaded only on `/signin`, in-memory persistence) and trades a
  fresh token for an httpOnly session cookie; the server requires a sign-in from the last 5 minutes, checks the
  session against the provider on every account route, and requires a same-origin request for anything that
  changes state. Anonymous use and the email gate are unchanged.
  - **Saved lists:** a list made while signed in is saved to the account automatically (a private copy, raw caption
    text stripped, up to 100). Lists already in the browser can be added after signing in. `/account` shows,
    opens and removes lists.
  - **Quota and the gate:** a verified account uses the same per-email daily counter as a typed email and skips the
    email gate, and is in neither arm of the email-gate experiment. The server ignores any email the page sends
    for a signed-in person.
  - **Data duties:** download everything as JSON, sign out of all devices, and delete the account (lists, record,
    email lead, then the sign-in identity; safe to retry). An unverified address can never delete someone else's lead.
  - **Demo:** `npm run demo` has "Continue as demo user" on an in-memory sign-in, so the feature can be shown with
    no Firebase project.
  - New: `firestore.rules` (browsers get no direct Firestore access; **deploy it**), `firebase.json` (rules and the
    Auth Emulator), an opt-in `/__/auth/*` rewrite for Safari/Firefox (`FIREBASE_AUTH_PROXY`, not exercised against a
    real project), the `LIST_SAVE_FAILED` degrading code, and GA4 events `sign_in_started|succeeded|failed`, `sign_out`,
    `list_saved`, `lists_claimed`, `account_exported`, `account_deleted` (no emails or ids). Setup, the privacy rules
    and the Firebase/Apple console steps are in `docs/accounts.md`; decision 0001 now records the owner override.
  - Tests: the account helpers, the session exchange, `/me`, sign-out and revocation, the guard, the account
    routes (including that one person can never read or delete another's list), the generate route with signed-in
    people, the demo sign-in, and the browser-side helpers, all against in-memory fakes. The real Google / Apple /
    email-link / password calls in the browser were **not** exercised against a Firebase project here.
- **Demo mode: run everything with no accounts.** `npm run demo` starts the real app and the admin console on
  in-memory stores seeded with about two weeks of synthetic history (healthy product, two running experiments,
  partly triaged feedback, a survey, decision gates that say "not yet"). The console has a button to replay a
  geocoding outage so the alert banner can be shown live. It refuses to turn on if real Firebase or Supabase
  credentials exist, the launcher blanks every real credential for its own process, and a banner on every page
  says the data is synthetic. See `docs/demo.md`.
- The in-memory Firestore is also what the test suite now runs on, so the demo's engine is exercised by every
  route test. 57 more tests (467 in total), including a sweep that starts the demo at hundreds of different
  clock times to prove its story doesn't depend on when you launch it.
- **Named admin users with roles.** `ADMIN_USERS="alice:owner:<token>,bob:operator:<token>,carol:viewer:<token>"`.
  Viewers read, operators pause / triage / ramp experiments up to 50 %, owners can do everything including
  above 50 %. Sessions are signed per user and the role is looked up on every request, so demotion takes effect
  at once and removing a user signs them out. `ADMIN_TOKEN` still works, as the owner `admin`.
- **Safer changes in the console.** A reason is required to pause and to start or change an experiment
  (optional to resume or stop). Experiment changes are two steps: *Review change* shows what it will do in plain
  words, then *Apply change*. Above 50 % the owner role and the experiment's name, typed in full, are required.
- **Timed pauses.** Pause for 15 minutes, 1, 4 or 24 hours; it resumes by itself. The environment kill switch
  can never be expired from the console.
- **Undo.** The latest change to the kill switch or to an experiment can be reversed in one click, if nothing
  changed it since; an undo can't be undone; it is itself audited and needs the same role as the change.
- **A fuller audit trail.** Every change records who made it, why, and the state before and after.
- 83 more tests (410 in total): users and permissions, the review text, undo rules, expiry, and the real
  server actions driven as an owner, operator and viewer.
- **Run reference on every error.** Failed and refused runs show `(Reference: 1a2b3c4d)`, the front of the
  run's id. Every pipeline stream also starts with a `started` line carrying it, so a dropped connection
  still has one. `/admin/runs` has *Find by reference* and a *Ref* column. No migration needed.
- **Alerting.** The thresholds from `docs/observability.md` are now evaluated by code. A status banner on
  `/admin/runs` shows what is wrong right now; `GET`/`POST /api/alerts/check` (admin token or `CRON_SECRET`)
  posts to an https chat webhook when an alert starts, as a 6-hour reminder, and when it clears. It never
  reports "all clear" for data it couldn't read, retries undelivered messages, and doesn't repeat itself.
  Needs a webhook and a scheduler (manual setup, documented).
- **Admin sign-in lockout.** 5 wrong tokens from one network in 15 minutes locks that network out without
  checking the token. Fails open (logged) if Firestore is down. Only a hash of the IP is stored.
- 84 more tests (327 in total), including the real alert route, the real login action, and the generate
  route's references.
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
- **Exporting to Google Maps.** "Open each place" opened every place but the first twice. Links now open the place's own
  page instead of an unnamed pin. A refused copy says so, and the file keeps names in any alphabet.
- **Google sign-in with pop-ups blocked** sent people to a page that brought them back not signed in. They now get told
  to allow pop-ups. The full-page flow is used only where Firebase's sign-in pages are on the site's own domain.
- Dialogs take the keyboard focus, close with Escape and give the focus back. Visitors no longer see a note for
  developers under the map. Trip cards fit on phones.
- **Opening hours were Monday's, shown for the whole week.** A museum closed on Mondays read "Closed", with all seven
  days listed. The hours are now those of most open days, with different days and closed days named
  (`lib/place-facts.ts`).
- **Wrong places for day trips.** "Nami Island" in a Seoul video matched an office in Seoul, and "DMZ" a travel agency.
  Google's answers are now checked by name and type, and a poor match is searched for again without the city
  (`lib/place-match.ts`; at most one extra search per place). Closed-down places say so instead of showing no hours.
- **Translated place names.** "Museu da Guerra das Coreias" matched Korea's National Museum. The AI now also gives the
  usual English name when a creator translated it; lookups use that, and the list keeps the creator's wording.
- **Long titles** are no longer cut through the middle of an emoji (`lib/truncate-text.ts`).
- **Long lists timed out.** The AI call gets up to 90 s instead of 45 s, within the run's time limit. Captions with a
  numbered or day-by-day list in one paragraph no longer trigger the slow reading of on-screen text.
- **Visit lengths** cover many more kinds of place, use Google's main type for the place, and read "About 1h 30m",
  since they are PortalGo's estimates. Whole cities no longer show three empty boxes.
- **Videos that recommend cities.** On-screen city names were skipped on purpose, and shop signs in the background were
  taken instead. Frames now also cover the whole video, not only its first 40 seconds.
- **On-screen text on Vercel.** Video downloads failed because the default `yt-dlp` needs Python (set `YOUTUBE_DL_FILENAME`
  to `yt-dlp_linux` there; every Vercel build now fetches the current one, see `scripts/vercel-build.js`), and the AI service refused more than 4 images at once. Frames now go in groups of
  `AI_VISION_MAX_IMAGES`, and a group that fails no longer loses what the others showed.
- **Places outside Japan pinned in the middle of Japan.** Every location search ended in ", Japan", and a city or country
  was accepted as the position of a venue in it. The search no longer guesses a country, an area-only answer counts as
  no match, and the position now comes from the same Google Places entry as the rating and photo. Saved results from
  before this are not reused.
- **Crash on Vercel.** `/api/generate`, trips and account routes answered 500: `firebase-admin/auth` loads `jwks-rsa`, which
  `require`s `jose` 6, an ES module, and Vercel's function runtime refuses that. `jose` is pinned to 5 for `jwks-rsa`
  (`overrides` in `package.json`), and a test loads the server packages under the same restriction.
- Two videos of a trip saving the same place in the same millisecond could lose one of the updates, and several videos
  finishing together could give up saving. Each change now gets a strictly later timestamp, with short random waits.
- Videos processed at the same moment on one server could share a temporary folder and delete each other's files.
- **Google keys on a hosted site.** Geocoding used the browser key, which is normally restricted to the site's
  address, and Google refuses such keys from a server, so every lookup fell back to OpenStreetMap. It now uses the
  server key (`GOOGLE_PLACES_API_KEY`) first. Photo links, which visitors' browsers load and lists store, carried
  the server key; they now carry only the browser key, and a place gets no photo link rather than one with the
  server key. The README describes the two keys.
- **The server accepted any video link, not just TikTok, Instagram and YouTube.** The allow-list only ran in
  the browser, so a direct call to `/api/generate` could make the server fetch an arbitrary URL (and start
  yt-dlp on it), and "is this TikTok?" was a substring test, so `http://127.0.0.1/?tiktok.com` counted.
  Now: `/api/generate` and `/api/debug/extract` answer 400 to anything off the list before any work or quota;
  platform detection reads the host, not the whole string; links with credentials, explicit ports,
  backslashes or whitespace are refused (parsers disagree about their host); the normalised URL, not the raw
  string, is what is fetched; TikTok short links are followed one hop at a time and a redirect off the list is
  refused before it is requested (`lib/video-fetch.ts`); and the yt-dlp wrapper re-checks as a last guard.
  `normalizeVideoUrl` also no longer mistakes `httpfoo.com` for a URL that already has a scheme.
  21 more tests (488 in total), each shown to fail when its protection is removed. **Note:** a TikTok
  redirect to a host outside `tiktok.com`/`instagram.com`/`youtube.com`/`youtu.be` now degrades the run
  (`VIDEO_PAGE_UNREACHABLE`) instead of being followed; watch for it in `/admin/runs` after deploying.
- **Hallucination filter let places through when the model gave no evidence.** A place with an empty
  `evidence` field skipped the check entirely, so an invented place could be returned. It now has to appear in
  the source text like any other.
- **Real places were dropped when the caption used typographic apostrophes.** `L’Ami Jean` (iPhone keyboards)
  did not match the model's `L'Ami Jean`. Quotes are now unified before matching.
- Lint is clean with `--max-warnings 0` (a state-in-effect warning and an unused parameter).

### Changed
- Requires Node 22 or newer (`.nvmrc`, `engines`).
- **Everyone signs in again once:** the admin session cookie now carries a user name and is signed with that
  user's token. The confirmation checkbox above 50 % is replaced by typing the experiment's name.
- Bearer tokens follow roles: any user's token works for the deep health check; the alert check and the debug
  endpoint need an operator or owner.
- The client-IP and health-status logic now live in one place each (`lib/guardrails/client-ip.ts`,
  `lib/observability/health-status.ts`) instead of being copied into three routes.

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
