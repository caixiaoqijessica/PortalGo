-- Run log for the generation pipeline: one row per /api/generate run.
-- Written by the server with the service-role key; nothing else may read or write it.
--
-- Privacy: email is stored only as an HMAC hash (see RUN_LOG_HASH_SALT). video_url is the
-- public link the user submitted. See docs/observability.md for the retention policy.

create table if not exists public.generation_runs (
  id               uuid primary key,
  created_at       timestamptz not null,
  finished_at      timestamptz not null,
  status           text not null check (status in ('success', 'degraded', 'failed')),
  mode             text not null check (mode in ('live', 'mock')),
  goal             text not null,
  platform         text not null,
  email_hash       text,
  video_url        text,
  failure_stage    text,
  error_code       text,
  error_message    text,
  total_ms         integer not null,
  stage_ms         jsonb not null default '{}'::jsonb,
  content_richness text,
  used_vision      boolean not null default false,
  places_extracted integer,
  places_geocoded  integer,
  places_enriched  integer,
  api_calls        jsonb not null default '{}'::jsonb,
  issues           jsonb not null default '[]'::jsonb,
  app_version      text
);

create index if not exists generation_runs_created_at_idx
  on public.generation_runs (created_at desc);
create index if not exists generation_runs_status_created_at_idx
  on public.generation_runs (status, created_at desc);
create index if not exists generation_runs_error_code_idx
  on public.generation_runs (error_code)
  where error_code is not null;
create index if not exists generation_runs_email_hash_idx
  on public.generation_runs (email_hash)
  where email_hash is not null;

-- Unit prices per counted API call. Defaults are 0 on purpose: fill them in from the
-- providers' CURRENT price sheets (and re-check when pricing changes) before quoting any cost.
create table if not exists public.api_cost_rates (
  metric       text primary key,
  usd_per_call numeric(12, 6) not null default 0,
  note         text
);

insert into public.api_cost_rates (metric, usd_per_call, note) values
  ('zhipu_chat',     0, 'Zhipu GLM chat completion — set from price sheet'),
  ('zhipu_vision',   0, 'Zhipu GLM vision request — set from price sheet'),
  ('vision_frames',  0, 'Frames sent to the vision model (informational unless priced per image)'),
  ('google_geocode', 0, 'Google Geocoding API request — set from price sheet'),
  ('google_places',  0, 'Google Places API (New) Text Search with the requested field mask — set from price sheet'),
  ('nominatim',      0, 'OpenStreetMap Nominatim (free, rate limited)')
on conflict (metric) do nothing;

-- Estimated cost per run = sum(call count x unit price).
-- security_invoker makes the view obey the caller's RLS (no accidental public read).
create or replace view public.generation_run_costs
with (security_invoker = true) as
select
  r.id,
  r.created_at,
  r.status,
  r.mode,
  r.platform,
  r.used_vision,
  coalesce(sum(kv.value::numeric * coalesce(c.usd_per_call, 0)), 0) as est_cost_usd
from public.generation_runs r
left join lateral jsonb_each_text(r.api_calls) kv on true
left join public.api_cost_rates c on c.metric = kv.key
group by r.id;

-- Lock everything down: RLS on with no policies = no access for anon/authenticated.
-- The service-role key used by the server bypasses RLS.
alter table public.generation_runs enable row level security;
alter table public.api_cost_rates  enable row level security;

revoke all on public.generation_runs      from anon, authenticated;
revoke all on public.api_cost_rates       from anon, authenticated;
revoke all on public.generation_run_costs from anon, authenticated;
