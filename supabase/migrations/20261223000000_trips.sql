-- Trips (decision 0003, phase 0): a trip collects many video links, merges the places they mention,
-- lets its members rate each place, and keeps the itineraries planned from those ratings.
--
-- Built for groups from day one: a solo trip is a trip with one member, its owner.
--
--  1. trips             one row per trip
--  2. trip_members      who can open a trip, and what they may do (owner / editor / viewer)
--  3. trip_sources      one row per video link added to a trip, with its import status
--  4. trip_places       the places found, merged across videos
--  5. place_ratings     each member's want / maybe / skip for a place
--  6. trip_itineraries  every itinerary generated for a trip, newest version last
--
-- People are identified by their Firebase uid (the account system lives in Firestore). There are no
-- emails or names in these tables.
--
-- Same access model as the run log: row-level security on, no policies, so only the server's
-- service-role key can read or write. The server checks membership and role on every request
-- (lib/trips/store.ts); nothing here is reachable from the browser.
--
-- Deleting a trip deletes everything under it (on delete cascade). Removing a member deletes their
-- ratings. Deleting an account deletes the trips it owns and its memberships elsewhere, and clears
-- its uid from what it added to other people's trips (deleteAccountTrips, called from
-- lib/accounts/store.ts).
--
-- Independent of the earlier migrations; apply in any order after them.

-- 1) Trips --------------------------------------------------------------------------------
create table if not exists public.trips (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  owner_uid   text not null check (char_length(owner_uid) between 1 and 128),
  name        text not null check (char_length(name) between 1 and 80),
  destination text check (char_length(destination) <= 80),
  -- Optional first day; the trip runs for day_count days from it. Either can be unknown while
  -- the trip is still an idea.
  start_date  date,
  day_count   smallint check (day_count between 1 and 30),
  pace        text not null default 'normal' check (pace in ('relaxed', 'normal', 'packed')),
  status      text not null default 'planning' check (status in ('planning', 'archived')),
  -- The trip summary (highlights, neighbourhoods). Rebuilt when the sources change.
  summary     jsonb
);

create index if not exists trips_owner_uid_idx on public.trips (owner_uid);

-- 2) Members ------------------------------------------------------------------------------
create table if not exists public.trip_members (
  trip_id   uuid not null references public.trips (id) on delete cascade,
  uid       text not null check (char_length(uid) between 1 and 128),
  role      text not null check (role in ('owner', 'editor', 'viewer')),
  joined_at timestamptz not null default now(),
  primary key (trip_id, uid)
);

-- "My trips" is a lookup by uid.
create index if not exists trip_members_uid_idx on public.trip_members (uid);
-- Exactly one owner per trip, enforced by the database rather than trusted to the app.
create unique index if not exists trip_members_one_owner_idx
  on public.trip_members (trip_id)
  where role = 'owner';

-- 3) Sources (video links) ----------------------------------------------------------------
create table if not exists public.trip_sources (
  id           uuid primary key default gen_random_uuid(),
  trip_id      uuid not null references public.trips (id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- Who added it (a member's uid); null once that account is deleted.
  added_by     text,
  -- The fetch-safe link (lib/url-utils.ts safeVideoUrl) and the video's identity
  -- (lib/cache/url-key.ts canonicalizeVideoUrl). The same video pasted twice is one source.
  url          text not null check (char_length(url) <= 2048),
  video_key    text not null check (char_length(video_key) <= 2048),
  platform     text not null check (platform in ('tiktok', 'instagram', 'youtube')),
  status       text not null default 'queued'
               check (status in ('queued', 'processing', 'done', 'failed')),
  error_code   text,
  -- The generation_runs row that processed it, when there is one.
  run_id       uuid,
  places_found integer check (places_found >= 0),
  attempts     smallint not null default 0 check (attempts >= 0),
  unique (trip_id, video_key)
);

create index if not exists trip_sources_trip_id_idx on public.trip_sources (trip_id, created_at);
-- The worker looks for work by status.
create index if not exists trip_sources_status_idx
  on public.trip_sources (status, updated_at)
  where status in ('queued', 'processing');

-- 4) Places -------------------------------------------------------------------------------
create table if not exists public.trip_places (
  id              uuid primary key default gen_random_uuid(),
  trip_id         uuid not null references public.trips (id) on delete cascade,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  -- Places are merged by Google place id when there is one. Nulls never collide, so places
  -- without an id are merged by the app (name and distance) instead.
  google_place_id text,
  name            text not null check (char_length(name) between 1 and 200),
  lat             double precision check (lat between -90 and 90),
  lng             double precision check (lng between -180 and 180),
  -- PlaceDetails (lib/types.ts): category, hours, rating, photo, why visit.
  details         jsonb not null default '{}'::jsonb,
  -- The sources that mention it ("seen in 3 videos").
  source_ids      uuid[] not null default '{}',
  -- Who suggested it, when a member added it by hand (phase 2); null once that account is deleted.
  suggested_by    text,
  unique (trip_id, google_place_id),
  -- Lets ratings prove their place belongs to the same trip (see place_ratings).
  unique (trip_id, id)
);

-- 5) Ratings ------------------------------------------------------------------------------
create table if not exists public.place_ratings (
  trip_id    uuid not null,
  place_id   uuid not null,
  uid        text not null,
  rating     text not null check (rating in ('want', 'maybe', 'skip')),
  updated_at timestamptz not null default now(),
  primary key (place_id, uid),
  -- The place must belong to this trip, and the person must be a member of it. Removing the place
  -- or the member removes the rating.
  foreign key (trip_id, place_id) references public.trip_places (trip_id, id) on delete cascade,
  foreign key (trip_id, uid) references public.trip_members (trip_id, uid) on delete cascade
);

create index if not exists place_ratings_trip_id_idx on public.place_ratings (trip_id);

-- 6) Itineraries --------------------------------------------------------------------------
create table if not exists public.trip_itineraries (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.trips (id) on delete cascade,
  version    integer not null check (version >= 1),
  created_at timestamptz not null default now(),
  -- Who generated it; null once that account is deleted.
  created_by text,
  -- What the planner was asked for: days, pace, base, must-include places.
  params     jsonb not null default '{}'::jsonb,
  -- DayPlan[] with times (lib/types.ts).
  days       jsonb not null default '[]'::jsonb,
  -- Places and days that regenerating must keep.
  locked     jsonb not null default '[]'::jsonb,
  unique (trip_id, version)
);

-- Server only ------------------------------------------------------------------------------
alter table public.trips            enable row level security;
alter table public.trip_members     enable row level security;
alter table public.trip_sources     enable row level security;
alter table public.trip_places      enable row level security;
alter table public.place_ratings    enable row level security;
alter table public.trip_itineraries enable row level security;
