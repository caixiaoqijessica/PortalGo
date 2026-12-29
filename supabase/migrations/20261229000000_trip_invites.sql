-- Trip invites (decision 0003, phase 2): one link per trip that lets a signed-in person join it.
--
-- One row per trip at most, so "turn the link off" is one delete and a new link never revives an old
-- one. The token is 16 random bytes (base64url); whoever holds it can join as an editor, so only the
-- trip's owner is ever shown it (lib/trips/store.ts).
--
-- Same access model as the other trip tables: row-level security on, no policies, server only.
-- Deleting the trip deletes its link. Apply after 20261223000000_trips.sql.
create table if not exists public.trip_invites (
  trip_id    uuid primary key references public.trips (id) on delete cascade,
  token      text not null unique check (token ~ '^[A-Za-z0-9_-]{22}$'),
  created_at timestamptz not null default now()
);

alter table public.trip_invites enable row level security;
