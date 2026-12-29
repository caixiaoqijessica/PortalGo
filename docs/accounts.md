# User accounts

Optional sign-in for PortalGo. Anonymous use and the email gate keep working exactly as before; an
account adds lists that follow a person across devices, a history page, a data download and
account deletion. Design record: [decision 0001](decisions/0001-user-accounts.md).

**It ships switched off.** Nothing about accounts is reachable until `NEXT_PUBLIC_ACCOUNTS_ENABLED=true`
*and* the Firebase credentials exist. Turning the flag off again hides every account route (they answer
404) and ignores any session cookie that is still out there.

## What people can do

| | |
|---|---|
| **Sign in with** | Google · Apple · an emailed link (no password) · email and password (with email verification and password reset) |
| **Saved lists** | A list made while signed in is saved automatically. Lists already in the browser can be added after signing in ("Add to my account?" on `/account`) |
| **My lists** (`/account`) | Open, share or remove a list; see whether the profile is on; download all data as JSON; sign out of all devices; delete the account |
| **Public profile** (`/u/{handle}`) | Off until the person turns it on, in **Profile** (`/account/profile`): a handle, a display name, a one-line bio and the shared lists they pick. Anyone with the link can open it; nothing lists or indexes it. See [Profiles](#profiles) |
| **Share a list** | **Share** on a list (or on My lists) makes a link, `/s/{shareId}`, that works until the owner stops sharing it. Optionally it shows the owner's display name ("Shared by Sam"). See [Sharing](#sharing) |
| **Day plans** | A plan made with **Plan my days** is kept with the list once the list is in the account, and opens on the person's other devices. A share link can show it. See [Sharing](#sharing) |
| **Save a shared list** | Whoever opens a share link can keep it: signed in, with **Save to my account** (a copy labelled "Shared with you"); otherwise it stays in their browser and is offered to their account when they sign in |
| **Quota** | A verified account uses the same per-email daily counter as a typed email, so signing in does not double anyone's allowance. The IP limit and the global budget still apply |
| **Email gate** | Signed-in people (verified email) skip it, and are in neither arm of the email-gate experiment |

Passkeys and multi-factor sign-in are not part of v1.

## How it works

1. The browser signs in with the Firebase web SDK (loaded only when someone opens `/signin`; **in-memory
   persistence**, so no long-lived provider token sits in the browser).
2. It sends the fresh ID token to `POST /api/auth/session`. The server verifies it, requires that the person
   *actually signed in within the last 5 minutes* (a stolen token must not buy a 7-day session), and sets a
   Firebase **session cookie**: `pg_session`, httpOnly, `Secure` in production, `SameSite=Lax`, 7 days
   (`AUTH_SESSION_DAYS`, max 14). `Lax`, not `Strict`: `Strict` would drop the cookie on the first click from an
   emailed or shared link and show the person as signed out.
3. `pg_signed_in=1` is a plain companion cookie with no secret in it. It only lets the page skip the
   `/api/auth/me` call when nobody is signed in, so the landing page stays statically rendered.
4. Server code learns who is asking only through `getSession()` (`lib/auth/session.ts`). Routes that reveal or
   change account data go through `guardAccount()` (`lib/auth/guard.ts`), which verifies the session **against
   the provider** (so "sign out of all devices" and a deleted account take effect on the next request), requires a
   same-origin request for anything that changes state, and requires a verified email for anything that stores or
   reveals personal data.

The provider sits behind one interface, `lib/auth/server.ts`. Demo mode and the tests use an in-memory twin
(`lib/auth/memory-auth.ts`), the same pattern as Firestore.

### Data

Firestore, server access only:

| Document | Holds |
|---|---|
| `users/{uid}` | verified email, sign-in methods, created / last sign-in, optional `displayName`, optional `profile` (`handle`, `bio`, `public`), and an index of saved lists (title, destination, count, date, and `shareId` / `showName` / `showPlan` / `onProfile` while shared, `hasPlan` when a day plan is stored, `from: "shared"` for a copy saved from someone's link; max 100) |
| `saved_lists/{uid}_{listId}` | a private **copy** of one saved list. `extractionDebug` (raw caption text) is not kept. `plan` is the list's day plan (JSON: options, place ids per day, day names, `updatedAt`), if there is one; the newest one sent wins (`lib/accounts/plans.ts`) |
| `shares/{shareId}` | a share link: `ownerUid`, `listId`, `showName`, `showPlan`, `createdAt`. **No content**: it points at the owner's copy |
| `handles/{handle}` | a claimed profile handle: `uid`, `createdAt`. Binding only while that account's `profile.handle` names it |

Trips (decision 0003) live in Supabase Postgres instead, keyed by the same uid, server access only (row-level
security on, no policies): `trips`, `trip_members`, `trip_sources`, `trip_places`, `place_ratings`,
`trip_itineraries`, `trip_invites`. Schema and comments: `supabase/migrations/20261223000000_trips.sql` and
`20261229000000_trip_invites.sql`; access rules:
`lib/trips/store.ts`. No emails or names are stored there. The API (`/api/trips/**`) is off unless
`NEXT_PUBLIC_TRIPS_ENABLED` is on, and needs the same verified sign-in as saved lists; the pages
are `/trips`, `/trips/{id}` and `/join/{token}`.

**Trips with friends.** The owner can turn on one invite link per trip. Anyone signed in who opens it can join as an
editor (add videos, vote), up to 20 people. Only the owner sees the link; turning it off is permanent for that
link, and removing a person turns it off too, so they can't come back with it. Members see each other's display
names and votes, never a uid or email: the browser gets a key per person that differs between trips
(`lib/trips/view.ts`).

A copy, not a pointer to the public share document: the share copy expires after 30 days and is visible to
anyone with the link, so deleting an account must never touch it, and holding someone's link must give no way to
take their list. Every lookup is keyed by the uid in the verified session, never by anything the browser sends.

A verified account also writes a `leads` document (`source: "account"`), so lead counts and generation counts stay
consistent with email sign-ups. Account creation is counted in `metric_counters` (`account_created`,
`lists_claimed`, `account_deleted`, and for sharing `list_shared`, `share_stopped`, `shared_list_opened`,
`shared_list_saved`); those carry no identity. The run log still holds only a one-way email hash.

### Sharing

Every finished list already has its own link, `/places/{listId}`, which works on other devices for 30 days
(the server's copy in `itineraries/{id}`). Anyone who made the list has it, and nobody can turn it off. A **share
link** is different:

- **Its own random id** (`/s/{shareId}`, 16 random bytes, base64url), never the list id. The same list id can be in
  several accounts (a cached result, or someone's saved copy), and a link must belong to one owner, whose name it may
  show. Stopping and sharing again makes a new id, so an old link never comes back.
- **Lasts until the owner stops it**, removes the list, or deletes the account; each of these ends it at once. The page
  renders per request (`connection()`), so nothing serves a stale copy.
- **Points at the owner's private copy** and opens only while the owner's list index still names it. The link record
  is deleted *first* when stopping, removing a list or deleting an account, so a half-finished attempt leaves a dead
  pointer, never a live link; repeating finishes the job.
- **Shows a name only by choice.** `sharedBy` is the owner's *current* display name, and only if they turned "Show my
  name" on for that link. Changing or clearing the name changes every link at once. Names are checked on the server:
  1–40 characters, no email address or web link, nothing invisible, and not "PortalGo".
- **Shows the day plan only by choice**, because a plan says when someone is away. "Include my day plan and its dates"
  is ticked for a new link when there is a plan, and off for links made before plans could be shared or made from the
  profile page. While it is on, the link shows the owner's current plan, and saving the list copies it.
- **Never reveals who the owner is** beyond that name: no uid, no email. Every "no" (never existed, stopped, list
  removed, account deleted) shows the same page, so a stranger can't tell which links were real. A store outage shows
  "try again", not "not found".
- **`noindex`.** Share pages ask search engines not to index or follow them; they are "anyone with the link", not
  public listings. A pasted link previews the list's title and place count.
- **Saving someone's list** copies it from the owner's copy, through the link (`POST /api/account/lists` with
  `shareIds`), so it works however old the list is. The browser's word is never taken for the content. The copy is
  the saver's: the owner stopping later doesn't take it away. A visitor's browser remembers which link a list came
  from, so signing in later can still add it after 30 days.

Without an account (or with accounts off), **Share** offers the list's own `/places/` link and says until when it
works.

### Profiles

A public profile is a page a person can send: `/u/{handle}` shows their display name, a one-line bio, the month
they joined, and the lists they chose to show, each linking to its share link. The code is `lib/accounts/profiles.ts`
(store), `lib/accounts/profile-rules.ts` (handle and bio rules, shared with the browser), `app/u/[handle]` (the
page) and `app/account/profile` (the owner's settings).

- **Off until turned on**, and only with a handle. Turning it off keeps the handle, so turning it on again gives the
  same link. Every "no" (off, unknown handle, renamed, account deleted) shows the same page, so a stranger can't tell
  who has an account.
- **Handles** are 3–30 lowercase letters, digits and single hyphens, starting with a letter. Words that read as
  PortalGo, one of its pages or its staff (`admin`, `support`, `signin`, anything with "portalgo"…) are reserved.
  A handle is claimed in `handles/{handle}` inside the same transaction that sets it, so two accounts can't hold
  one. **Renaming frees the old handle at once**: old links stop working and someone else may take it; the settings
  page says so before saving. A claim counts only while its account's `profile.handle` names it (the share-link rule),
  so a leftover record never blocks anyone and never opens a profile.
- **Bio**: optional, one line, up to 160 characters, no email address or web link, nothing invisible. The name uses
  the display-name rules. Both are re-checked when read and always rendered as plain text.
- **Lists**: only lists that are shared by link *and* picked (`onProfile`), up to 30, and only while their share
  record exists. Showing an unshared list shares it first (counted as `list_shared`); taking it off keeps the link.
  Stopping a share or removing the list takes it off the profile. The profile reads titles and counts from the
  owner's list index, never the lists' content.
- **Never reveals** the uid or email. `noindex` like share pages: the person chose to show it, not to be found.
  Rendered per request, so turning it off or taking a list off works at once.
- **Owner view**: on their own profile, signed-in owners see **Edit profile**; the page learns this in the browser
  by comparing handles, so the server-rendered page never knows who owns it.

### Privacy rules the code enforces

- Account data exists only for a **verified** email. An unverified password sign-up gets a session but no stored
  record, no lead, and cannot save lists. Deleting such an account never touches the email lead, which belongs to
  whoever really owns that address.
- Every wrong-credentials failure shows the same sentence, and "email already in use" does not confirm that an
  account exists.
- **Delete my account** removes, in this order: the profile handle; the person's trips (the ones they own, with
  everything in them; their membership and ratings in other people's trips, and their uid on what they added
  there); share links, saved lists, the account record (with the display name and profile), the email lead, then
  the sign-in identity (which ends every session on every device). Until the trips migration is applied, there are no
  trips to delete and that step is skipped; any other trips failure stops the deletion so it can be retried. Copies other people already saved from a share link are theirs and stay. If the last step fails the
  person is still signed in and simply retries. Usage counters are keyed by a one-way hash and expire after 48
  hours, so deleting a lead does not reset anyone's daily quota.
- Plain sign-out only clears *this browser's* cookies. **Sign out of all devices** (and account deletion) cancels
  every session.

## Setup (once, by the project owner)

These are in the Firebase and Apple consoles, so they cannot be done from the code.

1. **Firebase project.** Reuse the one that already holds Firestore. Add a **Web app** (Project settings → Your
   apps) and copy `apiKey`, `authDomain`, `projectId`, `appId` into `NEXT_PUBLIC_FIREBASE_*`. Set
   `NEXT_PUBLIC_ACCOUNTS_ENABLED=true`.
2. **Authentication → Sign-in method:** enable *Email/Password* (and its *Email link* option), *Google*, *Apple*.
3. **Apple** needs an Apple Developer Program membership (paid), a Services ID, a key, and the return URL
   Firebase shows you. The button is hidden unless `NEXT_PUBLIC_SIGN_IN_METHODS` lists `apple`, so skip Apple if
   you don't want that cost yet.
4. **Authentication → Settings:**
   - *Authorized domains*: your production domain (and a stable staging domain). **Wildcards are not allowed**,
     so Google and Apple sign-in will not work on per-pull-request Vercel preview URLs. Email methods do.
   - *User account linking*: keep **one account per email address** (the default), so Google and password sign-in
     with the same verified email become one account.
   - *Email enumeration protection*: **on**.
   - *Password policy*: set a minimum; the app asks for at least 8 characters. Some policy options may need the
     Identity Platform upgrade.
5. **Email templates** (Authentication → Templates): set the sender name and wording for verification, password
   reset and sign-in link emails.
6. **Email/password from the command line** instead of step 2: `firebase deploy --only auth` (`firebase.json`).
7. **Deploy the rules** that close Firestore to browsers: `firebase deploy --only firestore:rules` (file:
   `firestore.rules`). The web config is public, so this is what makes client-side access impossible.
8. **Node 22** on the machines that build and test (see `.nvmrc`).

### Safari and Firefox

These browsers block the third-party storage Firebase's helper pages use when they live on
`<project>.firebaseapp.com`. Firebase's documented fix is to serve `/__/auth/*` from your own domain:

1. Set `FIREBASE_AUTH_PROXY=true` at **build time** (this adds the rewrites in `next.config.ts`).
2. Set `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` to your own domain (for example `portal.example.com`).
3. Add `https://<your-domain>/__/auth/handler` as an authorized redirect URI in the Google and Apple consoles.

The rewrite is **opt-in and was not exercised against a real Firebase project** in development. Test sign-in
in Safari before relying on it.

### If you add security headers later

- `Cross-Origin-Opener-Policy: same-origin-allow-popups`, or popup sign-in breaks.
- Allow the Google, Apple and Firebase auth hosts in the Content-Security-Policy.

## Local development and testing

- **No Firebase needed:** `npm run demo` turns accounts on with "Continue as demo user" (in-memory sign-in, in-memory
  data, everything labelled as sample data). It also works for showing the feature.
- **Firebase Auth Emulator:** `firebase emulators:start --only auth` (config in `firebase.json`), then set
  `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` and run `npm run dev`. Ignored by production builds. The
  server side still needs real Firestore credentials or demo mode.
- **Automated tests** run against in-memory fakes of Firebase Auth and Firestore (`tests/helpers/fake-auth.js`) and
  cover the session exchange, revocation, the origin check, per-user data isolation, saved lists, the generate
  route with accounts, and deletion. The browser-side Firebase calls (Google, Apple, email link, password) are the
  one part with no automated test: try each once on staging.

## Environment variables

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_ACCOUNTS_ENABLED` | `true` switches accounts on (default off) |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_APP_ID` | The Firebase web app config. Public by design |
| `NEXT_PUBLIC_SIGN_IN_METHODS` | What the sign-in page offers, comma-separated: `google`, `apple`, `email_link`, `password` (default all but Apple). List only what is enabled in Firebase |
| `AUTH_SESSION_DAYS` | Sign-in lifetime, 1–14 (default 7) |
| `AUTH_EXCHANGES_PER_IP_HOUR` | Sign-in attempts per network per UTC hour (default 30; failed attempts count) |
| `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` | Local testing only; ignored in production builds |
| `FIREBASE_AUTH_PROXY` | Build-time, optional; see above |
| `NEXT_PUBLIC_TRIPS_ENABLED` | `true` switches trips on; `preview` does too, but the site doesn't link to `/trips` (default off; needs accounts on and the Supabase service key) |
| `TRIPS_WRITES_PER_HOUR` | Trips started plus batches of videos added, per account per UTC hour (default 60; fails closed) |

## Operating it

- **Is it healthy?** `account_created`, `lists_claimed` and `account_deleted` are daily counters in
  `metric_counters`. A save that fails after generation is the degrading code `LIST_SAVE_FAILED` in the run log
  (the list is still delivered); a full account is *not* counted as a fault. Sharing: `list_shared` (new links),
  `share_stopped`, `shared_list_opened` (each open of a share page) and `shared_list_saved`.
- **Sign-in endpoint rate limit:** the counters fail **open** (a Firestore outage must not lock everyone out; every
  token is still fully verified).
- **Turning it off in an incident:** set `NEXT_PUBLIC_ACCOUNTS_ENABLED=false` and redeploy. Anonymous use is
  unaffected. People's data stays in place. Share links answer "this link isn't working" while accounts are off and
  work again when they are back on.
- **A person asks for their data or deletion:** they can do both themselves from `/account`. If they cannot sign in,
  delete the Firebase user in the console, the `shares/*` documents whose `ownerUid` is theirs, the `users/{uid}`
  document, its `saved_lists/{uid}_*` documents, and the matching `leads` document. In Supabase, run:
  `delete from trips where owner_uid = '<uid>'; delete from trip_members where uid = '<uid>';` then set `added_by`,
  `suggested_by` and `created_by` to null where they equal the uid in `trip_sources`, `trip_places` and
  `trip_itineraries`. The data export (`GET /api/account/export`) includes every trip the person is a member of.
- **A share link is being abused** (for example spam under an offensive name): delete its `shares/{shareId}`
  document. The link stops working at once; the owner can share again with a new link.
