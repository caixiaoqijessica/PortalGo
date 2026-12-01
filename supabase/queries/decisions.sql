-- Evidence for the two gated decisions: user accounts and payments (docs/decisions/).
-- Run in the Supabase SQL editor. Requires migrations 20261201000000 .. 20261204000000.
--
-- These mirror the gates in /admin/decisions so you can reproduce and audit the numbers.
-- Thresholds live in lib/decisions/gates.ts; agree them BEFORE looking at results.
-- One signal is NOT in SQL: lists opened in a browser that didn't create them are counted in
-- Firestore (collection metric_counters, metric list_remote_open); see /admin/decisions.

-- 1) ACCOUNTS — do people come back? (gate: >= 20 % of >= 50 active users, 28 days)
--    "User" = hashed email, or hashed browser id before an email is known.
with per_subject as (
  select coalesce(subject_hash, email_hash) as subject, count(*) as lists
  from public.generation_runs
  where mode = 'live'
    and status in ('success', 'degraded')
    and coalesce(subject_hash, email_hash) is not null
    and created_at >= now() - interval '28 days'
  group by 1
)
select
  count(*)                                                     as active_users,
  count(*) filter (where lists >= 2)                           as repeat_users,
  round(100.0 * count(*) filter (where lists >= 2) / nullif(count(*), 0), 1) as repeat_pct,
  round(avg(lists), 2)                                         as lists_per_user
from per_subject;

-- 1b) Retention by first-seen week: of users first seen in a week, how many returned in a later week?
with firsts as (
  select coalesce(subject_hash, email_hash) as subject, min(created_at) as first_seen
  from public.generation_runs
  where mode = 'live' and status in ('success', 'degraded') and coalesce(subject_hash, email_hash) is not null
  group by 1
)
select
  date_trunc('week', f.first_seen)::date                       as cohort_week,
  count(*)                                                     as users,
  count(*) filter (where exists (
    select 1 from public.generation_runs r
    where coalesce(r.subject_hash, r.email_hash) = f.subject
      and r.mode = 'live' and r.status in ('success', 'degraded')
      and r.created_at >= f.first_seen + interval '1 day'))     as came_back,
  round(100.0 * count(*) filter (where exists (
    select 1 from public.generation_runs r
    where coalesce(r.subject_hash, r.email_hash) = f.subject
      and r.mode = 'live' and r.status in ('success', 'degraded')
      and r.created_at >= f.first_seen + interval '1 day')) / count(*), 1) as came_back_pct
from firsts f
where f.first_seen >= now() - interval '12 weeks'
group by 1
order by 1 desc;

-- 1c) Stated demand for accounts: feedback you triaged under the "accounts" theme (gate: >= 5, 90 days)
select count(*) as accounts_feedback_items
from public.feedback_events
where theme = 'accounts' and created_at >= now() - interval '90 days';


-- 2) PAYMENTS — product-market fit (Sean Ellis test).
--    Gate: >= 40 % "very disappointed" among >= 40 responses; people who no longer use it are excluded.
select
  count(*)                                                                   as responses,
  count(*) filter (where answer = 'very')                                    as very_disappointed,
  round(100.0 * count(*) filter (where answer = 'very') / nullif(count(*), 0), 1) as very_pct
from public.feedback_events
where type = 'pmf' and answer in ('very', 'somewhat', 'not')
  and created_at >= now() - interval '90 days';

-- 2b) The same, split by how much the person has used the product. First-time users can't really
--     say how much they'd miss it: weight the "few"/"many" rows more.
select
  experience,
  count(*)                                                                   as responses,
  round(100.0 * count(*) filter (where answer = 'very') / nullif(count(*), 0), 1) as very_pct
from public.feedback_events
where type = 'pmf' and answer in ('very', 'somewhat', 'not')
  and created_at >= now() - interval '90 days'
group by experience
order by case experience when 'first' then 1 when 'few' then 2 else 3 end;


-- 3) PAYMENTS — price interest by price point (each visitor saw ONE price; gate: >= 10 % "yes" at the
--    target price with >= 30 answers). The Wilson lower bound is a cautious estimate of the true
--    yes-rate: with few answers it is much lower than the raw percentage.
with t as (
  select
    price_point_usd,
    count(*)                                  as n,
    count(*) filter (where answer = 'yes')    as yes,
    count(*) filter (where answer = 'maybe')  as maybe,
    count(*) filter (where answer = 'no')     as no
  from public.feedback_events
  where type = 'price_interest' and created_at >= now() - interval '90 days'
  group by 1
)
select
  price_point_usd, n, yes, maybe, no,
  round(100.0 * yes / n, 1) as yes_pct,
  round(100.0 * (
      (yes::numeric / n + 1.96 ^ 2 / (2 * n)
       - 1.96 * sqrt((yes::numeric / n) * (1 - yes::numeric / n) / n + 1.96 ^ 2 / (4 * n ^ 2)))
      / (1 + 1.96 ^ 2 / n)
  ), 1) as yes_pct_wilson_low
from t
order by price_point_usd;


-- 4) PAYMENTS — unit economics inputs (needs unit prices in api_cost_rates; defaults are 0 = unknown)
--    Cost per paid run and per DELIVERED list, and how much spend is wasted on failed runs.
with paid as (
  select c.est_cost_usd, c.status
  from public.generation_run_costs c
  join public.generation_runs r using (id)
  where r.mode = 'live' and r.status <> 'rejected' and not r.cache_hit
    and r.created_at >= now() - interval '28 days'
)
select
  count(*)                                                                    as paid_runs,
  round(sum(est_cost_usd), 4)                                                 as total_spend_usd,
  round(avg(est_cost_usd), 5)                                                 as avg_cost_per_paid_run,
  round(sum(est_cost_usd) / nullif(count(*) filter (where status in ('success', 'degraded')), 0), 5)
                                                                              as avg_cost_per_delivered_list,
  round(100.0 * sum(est_cost_usd) filter (where status = 'failed') / nullif(sum(est_cost_usd), 0), 1)
                                                                              as waste_pct
from paid;

-- 4b) Who costs the money? A few heavy users usually drive most of the spend, so look at the
--     distribution per user, not just the average. (Free-tier limits and paid-plan caps depend on this.)
with per_user as (
  select coalesce(r.subject_hash, r.email_hash) as subject, sum(c.est_cost_usd) as cost, count(*) as runs
  from public.generation_run_costs c
  join public.generation_runs r using (id)
  where r.mode = 'live' and r.status <> 'rejected' and not r.cache_hit
    and coalesce(r.subject_hash, r.email_hash) is not null
    and r.created_at >= now() - interval '28 days'
  group by 1
)
select
  count(*)                                                               as users,
  round(avg(cost), 5)                                                    as mean_cost,
  round((percentile_cont(0.5)  within group (order by cost))::numeric, 5) as p50_cost,
  round((percentile_cont(0.9)  within group (order by cost))::numeric, 5) as p90_cost,
  round((percentile_cont(0.99) within group (order by cost))::numeric, 5) as p99_cost,
  round(100.0 * sum(cost) filter (where cost >= (select percentile_cont(0.9) within group (order by cost) from per_user))
        / nullif(sum(cost), 0), 1)                                       as top10pct_users_share_of_spend
from per_user;

-- 4c) Serverless compute vs API spend: if compute dominates, shortening runs (e.g. frame sampling)
--     is the lever, not cheaper models.
select
  round(sum((api_calls ->> 'compute_seconds')::numeric), 0)              as compute_seconds_total,
  round(avg((api_calls ->> 'compute_seconds')::numeric) filter (where used_vision), 1)     as avg_seconds_with_vision,
  round(avg((api_calls ->> 'compute_seconds')::numeric) filter (where not used_vision), 1) as avg_seconds_without_vision
from public.generation_runs
where mode = 'live' and status <> 'rejected' and not cache_hit
  and created_at >= now() - interval '28 days';


-- 5) PAYMENTS — waitlist signups live in Firestore (leads.proWaitlist = true), not in SQL; the count
--    is shown on /admin/decisions.
