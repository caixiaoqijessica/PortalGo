-- PortalGo product & reliability metrics.
-- Run in the Supabase SQL editor. All queries exclude demo/mock runs (mode = 'live').
-- Adjust the interval in each query as needed.
--
-- Status meanings:
--   success   finished with a result and no fallback
--   degraded  finished with a result, but a fallback fired
--   failed    no result
--   rejected  a guardrail refused the request (quota, rate limit, capacity, kill switch);
--             NOT a reliability failure, so reliability queries exclude it.
-- Requires migrations 20261201000000 and 20261202000000.

-- 1) Completion and clean-success rate by platform (last 7 days, attempted runs only)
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
  and status <> 'rejected'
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

-- 2b) End-to-end latency of runs that produced a result (cache hits excluded: they are ~instant)
select
  count(*)                                                                          as runs,
  round((percentile_cont(0.5)  within group (order by total_ms))::numeric)          as p50_ms,
  round((percentile_cont(0.95) within group (order by total_ms))::numeric)          as p95_ms
from public.generation_runs
where mode = 'live'
  and status in ('success', 'degraded')
  and not cache_hit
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


-- 4) Degradation: which fallbacks fire, and how often (share of attempted live runs)
--    e.g. GEOCODE_DENIED = Google geocoding rejected us and we fell back to Nominatim.
with live_runs as (
  select * from public.generation_runs
  where mode = 'live' and status <> 'rejected' and created_at >= now() - interval '7 days'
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
  and status in ('success', 'degraded')
  and not cache_hit
  and created_at >= now() - interval '7 days';


-- 5) Cost per completed run (needs unit prices in api_cost_rates; defaults are 0)
--    Numerator includes spend on failed runs, so waste is visible. Cache hits count as
--    completed runs that cost ~nothing, which is exactly the saving the cache provides.
select
  date_trunc('day', created_at)::date                                       as day,
  count(*) filter (where status in ('success', 'degraded'))                 as completed_runs,
  round(sum(est_cost_usd), 4)                                               as total_cost_usd,
  round(sum(est_cost_usd) / nullif(count(*) filter (where status in ('success', 'degraded')), 0), 5) as cost_per_completed_run_usd
from public.generation_run_costs
where mode = 'live'
  and status <> 'rejected'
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
  and r.status in ('success', 'degraded')
  and not r.cache_hit
  and r.created_at >= now() - interval '14 days'
group by r.used_vision;


-- 6) Repeat usage: subjects (hashed email, or hashed visitor id before an email is known)
--    with 2+ completed runs in 14 days. Rows from before migration 20261203000000 have no
--    subject_hash, so fall back to email_hash.
with per_user as (
  select coalesce(subject_hash, email_hash) as email_hash, count(*) as runs
  from public.generation_runs
  where mode = 'live'
    and status in ('success', 'degraded')
    and coalesce(subject_hash, email_hash) is not null
    and created_at >= now() - interval '14 days'
  group by 1
)
select
  count(*)                                                       as users,
  count(*) filter (where runs >= 2)                              as repeat_users,
  round(100.0 * count(*) filter (where runs >= 2) / nullif(count(*), 0), 1) as repeat_pct,
  round(avg(runs), 2)                                            as avg_runs_per_user
from per_user;


-- 7) Compare releases (canary check): outcome by app_version (attempted runs only)
select
  coalesce(app_version, 'local') as app_version,
  count(*)                                                                                as runs,
  round(100.0 * count(*) filter (where status = 'failed') / count(*), 1)                  as failed_pct,
  round((percentile_cont(0.95) within group (order by total_ms))::numeric)                as p95_ms
from public.generation_runs
where mode = 'live'
  and status <> 'rejected'
  and created_at >= now() - interval '14 days'
group by 1
order by max(created_at) desc;


-- 8) Guardrails: what is being refused, per day (tune limits from this)
select
  date_trunc('day', created_at)::date as day,
  error_code,
  count(*)                            as refused,
  count(distinct email_hash)          as distinct_users
from public.generation_runs
where status = 'rejected'
  and created_at >= now() - interval '14 days'
group by 1, 2
order by 1 desc, refused desc;

-- 8b) Daily budget burn: runs that did real work (not cache hits, not refused) per day.
--     Compare with DAILY_RUN_BUDGET; sustained > 80 % means raise it or find out why.
select
  date_trunc('day', created_at)::date as day,
  count(*) filter (where status in ('success', 'degraded', 'failed') and not cache_hit) as paid_runs
from public.generation_runs
where mode = 'live'
  and created_at >= now() - interval '14 days'
group by 1
order by 1 desc;


-- 9) Result cache: hit rate and what it saved (needs prices in api_cost_rates)
with live_runs as (
  select r.*, c.est_cost_usd
  from public.generation_runs r
  join public.generation_run_costs c using (id)
  where r.mode = 'live' and r.status in ('success', 'degraded')
    and r.created_at >= now() - interval '14 days'
)
select
  count(*)                                                       as completed_runs,
  count(*) filter (where cache_hit)                              as cache_hits,
  round(100.0 * count(*) filter (where cache_hit) / nullif(count(*), 0), 1) as cache_hit_pct,
  -- Each hit avoided one pipeline run costing roughly the average uncached run.
  round(count(*) filter (where cache_hit)
        * coalesce(avg(est_cost_usd) filter (where not cache_hit), 0), 4)   as est_saved_usd
from live_runs;


-- Retention: run this on a schedule (e.g. monthly) to keep only 90 days of rows.
-- delete from public.generation_runs where created_at < now() - interval '90 days';
