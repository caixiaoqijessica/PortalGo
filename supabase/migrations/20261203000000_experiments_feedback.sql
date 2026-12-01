-- Phase 3 (experiments and feedback).
--
--  1. generation_runs: which experiment arms a run was in, which saved list it produced (so
--     feedback can be joined to the run), and an id for whoever started it (email hash, or a
--     visitor hash before an email is known).
--  2. backlog_items: the RICE-scored product backlog.
--  3. feedback_events: thumbs, "wrong place" reports, suggestions and export outcomes.
--
-- Apply AFTER 20261202000000_run_guardrails.sql. Until it is applied, run-log inserts that carry
-- the new columns are rejected by the database (and only logged by the app).
-- Same access model as the run log: row-level security on, no policies; only the server's
-- service-role key can read or write.

-- 1) Run log ------------------------------------------------------------------------------
alter table public.generation_runs
  add column if not exists subject_hash text,
  add column if not exists itinerary_id uuid,
  add column if not exists experiments  jsonb not null default '{}'::jsonb;

create index if not exists generation_runs_itinerary_id_idx
  on public.generation_runs (itinerary_id)
  where itinerary_id is not null;
create index if not exists generation_runs_experiments_idx
  on public.generation_runs using gin (experiments);
create index if not exists generation_runs_subject_hash_idx
  on public.generation_runs (subject_hash)
  where subject_hash is not null;

-- 2) Backlog ------------------------------------------------------------------------------
create table if not exists public.backlog_items (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  title       text not null check (char_length(title) between 3 and 120),
  theme       text,
  description text,
  -- RICE inputs. reach = users affected per month; effort = person-weeks.
  reach       integer       not null check (reach between 0 and 1000000),
  impact      numeric(4, 2) not null check (impact in (0.25, 0.5, 1, 2, 3)),
  confidence  numeric(3, 2) not null check (confidence in (0.5, 0.8, 1)),
  effort      numeric(5, 1) not null check (effort > 0 and effort <= 520),
  rice_score  numeric generated always as (round(reach * impact * confidence / effort, 2)) stored,
  status      text not null default 'idea'
              check (status in ('idea', 'planned', 'in_progress', 'shipped', 'wont_do')),
  notes       text
);

create index if not exists backlog_items_rice_idx on public.backlog_items (rice_score desc);

-- 3) Feedback -----------------------------------------------------------------------------
create table if not exists public.feedback_events (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  type         text not null
               check (type in ('rating', 'wrong_place', 'suggestion', 'export_outcome')),
  itinerary_id uuid,
  -- HMAC of the browser-local visitor id; there are no emails or names in this table.
  visitor_hash text not null,
  rating       text check (rating in ('up', 'down')),
  reasons      text[] not null default '{}',
  place_name   text,
  reason       text,
  -- Free text can contain personal data despite the form's warning: delete it after 90 days
  -- (statement at the bottom of supabase/queries/experiments.sql).
  comment      text check (comment is null or char_length(comment) <= 500),
  kept_count   integer check (kept_count >= 0),
  total_count  integer check (total_count > 0),
  method       text check (method in ('kml', 'copy', 'tabs')),
  -- Triage workflow
  status       text not null default 'new'
               check (status in ('new', 'triaged', 'actioned', 'dismissed')),
  theme        text,
  backlog_id   uuid references public.backlog_items (id) on delete set null,
  check (kept_count is null or total_count is null or kept_count <= total_count)
);

create index if not exists feedback_events_created_idx on public.feedback_events (created_at desc);
create index if not exists feedback_events_itinerary_idx on public.feedback_events (itinerary_id);
create index if not exists feedback_events_type_idx on public.feedback_events (type, created_at desc);
create index if not exists feedback_events_new_idx on public.feedback_events (created_at desc) where status = 'new';
create index if not exists feedback_events_backlog_idx on public.feedback_events (backlog_id);

-- Lock both tables down: RLS on with no policies = no access for anon/authenticated.
alter table public.backlog_items   enable row level security;
alter table public.feedback_events enable row level security;

revoke all on public.backlog_items   from anon, authenticated;
revoke all on public.feedback_events from anon, authenticated;
