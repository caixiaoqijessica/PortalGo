-- Experiment analysis, feedback triage and RICE ranking.
-- Run in the Supabase SQL editor. Requires migrations 20261201000000 .. 20261203000000.
--
-- To analyse a different experiment, change 'extraction_model' in the first CTE of queries 1-3
-- to 'vision_sampling' or 'email_gate'. Notes on which runs to include:
--   * extraction_model / vision_sampling: only runs that did real work (exclude cache hits);
--     vision_sampling additionally needs `used_vision`.
--   * email_gate: cache hits stay in (a served result is a served result). Its primary metrics
--     (activation, email capture) live in GA4 segmented by exp_email_gate; see docs/experiments.md.
-- Only the arms of experiments that were RUNNING are recorded, so a run without an entry for the
-- experiment simply predates it. After changing an allocation, set `since` to the change time:
-- the comparison should not mix allocations.

-- 1) Arm comparison: completion rate, latency, with a two-proportion z-score
--    |z| >= 1.96  ~  significant at the 5 % level (two-sided).
with params as (
  select 'extraction_model'::text as exp, now() - interval '14 days' as since
),
runs as (
  select r.*, r.experiments -> p.exp ->> 'variant' as variant
  from public.generation_runs r
  cross join params p
  where r.mode = 'live'
    and r.created_at >= p.since
    and r.status <> 'rejected'
    and not r.cache_hit
    and r.experiments ? p.exp
    -- and r.used_vision            -- uncomment for vision_sampling
),
arms as (
  select
    variant,
    count(*)                                                       as n,
    count(*) filter (where status in ('success', 'degraded'))      as completed,
    count(*) filter (where status = 'success')                     as clean,
    round((percentile_cont(0.5)  within group (order by total_ms)
           filter (where status in ('success', 'degraded')))::numeric) as p50_ms,
    round((percentile_cont(0.95) within group (order by total_ms)
           filter (where status in ('success', 'degraded')))::numeric) as p95_ms,
    round(avg(places_extracted) filter (where status in ('success', 'degraded')), 2) as avg_places
  from runs
  group by variant
)
select
  c.n                                                              as n_control,
  t.n                                                              as n_treatment,
  round(100.0 * c.completed / c.n, 1)                              as control_completion_pct,
  round(100.0 * t.completed / t.n, 1)                              as treatment_completion_pct,
  round(100.0 * (t.completed::numeric / t.n - c.completed::numeric / c.n), 2) as diff_points,
  round((
    (t.completed::numeric / t.n - c.completed::numeric / c.n)
    / nullif(sqrt(
        ((c.completed + t.completed)::numeric / (c.n + t.n))
      * (1 - (c.completed + t.completed)::numeric / (c.n + t.n))
      * (1.0 / c.n + 1.0 / t.n)), 0)
  )::numeric, 2)                                                   as z_score,
  c.p50_ms as control_p50_ms, t.p50_ms as treatment_p50_ms,
  c.p95_ms as control_p95_ms, t.p95_ms as treatment_p95_ms,
  c.avg_places as control_avg_places, t.avg_places as treatment_avg_places
from arms c
join arms t on c.variant = 'control' and t.variant = 'treatment';


-- 2) Sample-ratio check: did each arm get the traffic share that was configured?
--    chi2 > 10.83 (p < 0.001) means the split is wrong: stop trusting the results and look for a bug.
--    Set expected_treatment_share to the configured share (0.10 for 10 %).
with params as (
  select 'extraction_model'::text as exp, 0.10::numeric as expected_treatment_share,
         now() - interval '14 days' as since
),
counts as (
  select
    count(*) filter (where r.experiments -> p.exp ->> 'variant' = 'control')   as n_control,
    count(*) filter (where r.experiments -> p.exp ->> 'variant' = 'treatment') as n_treatment
  from public.generation_runs r
  cross join params p
  where r.mode = 'live' and r.status <> 'rejected' and not r.cache_hit
    and r.created_at >= p.since and r.experiments ? p.exp
)
select
  n_control, n_treatment,
  round(n_treatment::numeric / nullif(n_control + n_treatment, 0), 4) as observed_treatment_share,
  p.expected_treatment_share,
  round((
      power(n_treatment - (n_control + n_treatment) * p.expected_treatment_share, 2)
        / ((n_control + n_treatment) * p.expected_treatment_share)
    + power(n_control - (n_control + n_treatment) * (1 - p.expected_treatment_share), 2)
        / ((n_control + n_treatment) * (1 - p.expected_treatment_share))
  )::numeric, 2) as chi2
from counts cross join params p;


-- 3) Quality by arm: thumbs-up rate and share of places kept at export
--    (joined through the saved list id; only runs that saved a list have feedback)
with params as (
  select 'extraction_model'::text as exp, now() - interval '14 days' as since
),
runs as (
  select r.itinerary_id, r.experiments -> p.exp ->> 'variant' as variant
  from public.generation_runs r
  cross join params p
  where r.mode = 'live' and r.status in ('success', 'degraded') and not r.cache_hit
    and r.itinerary_id is not null and r.created_at >= p.since and r.experiments ? p.exp
)
select
  runs.variant,
  count(distinct runs.itinerary_id)                                                   as lists,
  count(*) filter (where f.type = 'rating' and f.rating = 'up')                       as thumbs_up,
  count(*) filter (where f.type = 'rating' and f.rating = 'down')                     as thumbs_down,
  round(100.0 * count(*) filter (where f.type = 'rating' and f.rating = 'up')
        / nullif(count(*) filter (where f.type = 'rating'), 0), 1)                    as thumbs_up_pct,
  count(*) filter (where f.type = 'wrong_place')                                      as wrong_place_reports,
  count(*) filter (where f.type = 'export_outcome')                                   as exports,
  round(100.0 * avg(f.kept_count::numeric / f.total_count)
        filter (where f.type = 'export_outcome'), 1)                                  as avg_kept_pct
from runs
left join public.feedback_events f on f.itinerary_id = runs.itinerary_id
group by runs.variant
order by runs.variant;


-- 4) Email gate: what the run log can say (the rest is in GA4, by exp_email_gate).
--    Anonymous runs only exist in the treatment arm. 'refused' counts quota refusals.
select
  r.experiments -> 'email_gate' ->> 'variant'                              as arm,
  count(*)                                                                 as requests,
  count(*) filter (where status in ('success', 'degraded'))                as results_served,
  count(*) filter (where status = 'rejected')                              as refused,
  count(distinct subject_hash)                                             as distinct_subjects,
  count(*) filter (where email_hash is null)                               as anonymous_requests
from public.generation_runs r
where r.mode = 'live'
  and r.created_at >= now() - interval '14 days'
  and r.experiments ? 'email_gate'
group by 1
order by 1;


-- 5) Feedback: what are people telling us?
select
  date_trunc('day', created_at)::date                                      as day,
  count(*) filter (where type = 'rating' and rating = 'up')                as thumbs_up,
  count(*) filter (where type = 'rating' and rating = 'down')              as thumbs_down,
  count(*) filter (where type = 'wrong_place')                             as wrong_place_reports,
  count(*) filter (where type = 'suggestion')                              as suggestions
from public.feedback_events
where created_at >= now() - interval '30 days'
group by 1
order by 1 desc;

-- 5b) Why lists were rated down
select reason, count(*) as ratings
from public.feedback_events f
cross join lateral unnest(f.reasons) as reason
where f.type = 'rating' and f.rating = 'down' and f.created_at >= now() - interval '30 days'
group by reason
order by ratings desc;

-- 5c) Wrong-place reports by reason, with the places reported most often
select reason, count(*) as reports, count(distinct place_name) as distinct_places
from public.feedback_events
where type = 'wrong_place' and created_at >= now() - interval '30 days'
group by reason
order by reports desc;

select place_name, count(*) as reports
from public.feedback_events
where type = 'wrong_place' and created_at >= now() - interval '30 days'
group by place_name
having count(*) > 1
order by reports desc
limit 20;

-- 5d) Share of extracted places kept at export, by platform: extraction quality proxy
select
  r.platform,
  count(*)                                                                as exports,
  round(100.0 * avg(f.kept_count::numeric / f.total_count), 1)            as avg_kept_pct
from public.feedback_events f
join public.generation_runs r on r.itinerary_id = f.itinerary_id
where f.type = 'export_outcome' and f.created_at >= now() - interval '30 days'
group by r.platform
order by exports desc;


-- 6) Triage queue health
select status, count(*) as items, min(created_at) as oldest
from public.feedback_events
where type <> 'export_outcome'
group by status
order by case status when 'new' then 1 when 'triaged' then 2 when 'actioned' then 3 else 4 end;

-- 6b) Themes by volume among items not yet actioned (what to put in the backlog next)
select coalesce(theme, '(untagged)') as theme, count(*) as items,
       count(*) filter (where backlog_id is null) as not_in_backlog
from public.feedback_events
where type <> 'export_outcome' and status in ('new', 'triaged')
group by 1
order by items desc;


-- 7) RICE-ranked backlog with the feedback behind each item
select
  b.rice_score, b.title, b.status, b.theme,
  b.reach, b.impact, b.confidence, b.effort,
  count(f.id) as linked_feedback
from public.backlog_items b
left join public.feedback_events f on f.backlog_id = b.id
where b.status not in ('shipped', 'wont_do')
group by b.id
order by b.rice_score desc;


-- Retention: free text may contain personal data. Run monthly.
-- update public.feedback_events set comment = null
--   where comment is not null and created_at < now() - interval '90 days';
