-- PortalGo product & reliability metrics.
-- Run in the Supabase SQL editor. All queries exclude demo/mock runs (mode = 'live').
-- Adjust the interval in each query as needed.

-- 1) Completion and clean-success rate by platform (last 7 days)
--    completion = finished with a result (success or degraded); clean = no fallback used.
select
  platform,
  count(*)                                                        as runs,
  count(*) filter (where status = 'success')                      as success,
  count(*) filter (where status = 'degraded')                     as degraded,
  count(*) filter (where status = 'failed')                       as failed,
  round(100.0 * count(*) filter (where status in ('success', 'degraded')) / count(*), 1) as completion_pct,
  round(100.0 * count(*) filter (where status = 'success') / count(*), 1)                as clean_success_pct
from public.generation_runs
where mode = 'live'
  and created_at >= now() - interval '7 days'
group by platform
order by runs desc;


-- 2) Latency: p50 / p95 per pipeline stage (self time, last 7 days)
select
  s.key                                                                        as stage,
  count(*)                                                                     as samples,
  round((percentile_cont(0.5)  within group (order by s.value::numeric))::numeric) as p50_ms,
  round((percentile_cont(0.95) within group (order by s.value::numeric))::numeric) as p95_ms
from public.generation_runs r
cross join lateral jsonb_each_text(r.stage_ms) s
where r.mode = 'live'
  and r.created_at >= now() - interval '7 days'
group by s.key
order by p95_ms desc;

-- 2b) End-to-end latency of runs that completed
select
  count(*)                                                                          as runs,
  round((percentile_cont(0.5)  within group (order by total_ms))::numeric)          as p50_ms,
  round((percentile_cont(0.95) within group (order by total_ms))::numeric)          as p95_ms
from public.generation_runs
where mode = 'live'
  and status <> 'failed'
  and created_at >= now() - interval '7 days';


-- 3) Top failure reasons (which stage, which error code)
select
  failure_stage,
  error_code,
  count(*)                                                     as failed_runs,
  round(100.0 * count(*) / sum(count(*)) over (), 1)           as pct_of_failures,
  max(created_at)                                              as last_seen
from public.generation_runs
where mode = 'live'
  and status = 'failed'
  and created_at >= now() - interval '7 days'
group by failure_stage, error_code
order by failed_runs desc;


-- 4) Degradation: which fallbacks fire, and how often (share of all live runs)
--    e.g. GEOCODE_DENIED = Google geocoding rejected us and we fell back to Nominatim.
with live_runs as (
  select * from public.generation_runs
  where mode = 'live' and created_at >= now() - interval '7 days'
)
select
  i ->> 'stage'                                                         as stage,
  i ->> 'code'                                                          as code,
  count(distinct r.id)                                                  as runs_affected,
  round(100.0 * count(distinct r.id) / (select count(*) from live_runs), 1) as pct_of_runs
from live_runs r
cross join lateral jsonb_array_elements(r.issues) i
group by 1, 2
order by runs_affected desc;

-- 4b) Geocode coverage and provider mix
select
  sum(places_extracted)                                              as places_extracted,
  sum(places_geocoded)                                               as places_geocoded,
  round(100.0 * sum(places_geocoded) / nullif(sum(places_extracted), 0), 1) as geocoded_pct,
  sum((api_calls ->> 'google_geocode')::int)                         as google_geocode_calls,
  sum((api_calls ->> 'nominatim')::int)                              as nominatim_calls
from public.generation_runs
where mode = 'live'
  and status <> 'failed'
  and created_at >= now() - interval '7 days';


-- 5) Cost per completed run (needs unit prices in api_cost_rates; defaults are 0)
--    Numerator includes spend on failed runs, so waste is visible.
select
  date_trunc('day', created_at)::date                                       as day,
  count(*) filter (where status <> 'failed')                                as completed_runs,
  round(sum(est_cost_usd), 4)                                               as total_cost_usd,
  round(sum(est_cost_usd) / nullif(count(*) filter (where status <> 'failed'), 0), 5) as cost_per_completed_run_usd
from public.generation_run_costs
where mode = 'live'
  and created_at >= now() - interval '14 days'
group by 1
order by 1 desc;

-- 5b) Does the vision fallback drive cost and latency? (hypothesis H3)
select
  r.used_vision,
  count(*)                                                                   as runs,
  round((percentile_cont(0.5)  within group (order by r.total_ms))::numeric) as p50_ms,
  round((percentile_cont(0.95) within group (order by r.total_ms))::numeric) as p95_ms,
  round(avg(c.est_cost_usd), 5)                                              as avg_cost_usd
from public.generation_runs r
join public.generation_run_costs c using (id)
where r.mode = 'live'
  and r.status <> 'failed'
  and r.created_at >= now() - interval '14 days'
group by r.used_vision;


-- 6) Repeat usage: users (hashed email) with 2+ completed runs in 14 days
with per_user as (
  select email_hash, count(*) as runs
  from public.generation_runs
  where mode = 'live'
    and status <> 'failed'
    and email_hash is not null
    and created_at >= now() - interval '14 days'
  group by email_hash
)
select
  count(*)                                                       as users,
  count(*) filter (where runs >= 2)                              as repeat_users,
  round(100.0 * count(*) filter (where runs >= 2) / nullif(count(*), 0), 1) as repeat_pct,
  round(avg(runs), 2)                                            as avg_runs_per_user
from per_user;


-- 7) Compare releases (canary check): outcome by app_version
select
  coalesce(app_version, 'local') as app_version,
  count(*)                                                                                as runs,
  round(100.0 * count(*) filter (where status = 'failed') / count(*), 1)                  as failed_pct,
  round((percentile_cont(0.95) within group (order by total_ms))::numeric)                as p95_ms
from public.generation_runs
where mode = 'live'
  and created_at >= now() - interval '14 days'
group by 1
order by max(created_at) desc;


-- Retention: run this on a schedule (e.g. monthly) to keep only 90 days of rows.
-- delete from public.generation_runs where created_at < now() - interval '90 days';
