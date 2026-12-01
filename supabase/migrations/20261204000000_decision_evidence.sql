-- Phase 4 (decision gates): store survey answers alongside other feedback.
--
--  * type 'pmf'            "How would you feel if you could no longer use PortalGo?"
--                          answer in (very, somewhat, not, no_longer_use)
--  * type 'price_interest' "Would you pay $X a month for a paid plan?" asked at ONE price per
--                          visitor; answer in (yes, maybe, no), price in price_point_usd
--  * experience            how many lists the browser had completed: first / few / many
--
-- Apply AFTER 20261203000000_experiments_feedback.sql. Until it is applied, survey answers are
-- rejected by the database (the API answers 503 and nothing is stored). Same access model as the
-- rest of feedback: row-level security on, no policies, service-role key only.

alter table public.feedback_events
  drop constraint if exists feedback_events_type_check;

alter table public.feedback_events
  add constraint feedback_events_type_check
  check (type in ('rating', 'wrong_place', 'suggestion', 'export_outcome', 'pmf', 'price_interest'));

alter table public.feedback_events
  add column if not exists answer          text,
  add column if not exists experience      text,
  add column if not exists price_point_usd numeric(6, 2);

alter table public.feedback_events
  drop constraint if exists feedback_events_answer_check,
  drop constraint if exists feedback_events_experience_check,
  drop constraint if exists feedback_events_price_check;

alter table public.feedback_events
  add constraint feedback_events_answer_check
    check (answer is null or answer in ('very', 'somewhat', 'not', 'no_longer_use', 'yes', 'maybe', 'no')),
  add constraint feedback_events_experience_check
    check (experience is null or experience in ('first', 'few', 'many')),
  add constraint feedback_events_price_check
    check (price_point_usd is null or (price_point_usd >= 0.5 and price_point_usd <= 500));

-- A price answer must name its price; a survey answer must have an answer; other feedback
-- must have neither. coalesce(..., false) matters: a CHECK passes when its result is NULL, so
-- without it a row with a NULL answer would slip through the `in (...)` comparisons.
alter table public.feedback_events
  drop constraint if exists feedback_events_survey_shape_check;
alter table public.feedback_events
  add constraint feedback_events_survey_shape_check
  check (
    (type = 'price_interest'
       and coalesce(answer in ('yes', 'maybe', 'no'), false)
       and price_point_usd is not null)
    or (type = 'pmf'
       and coalesce(answer in ('very', 'somewhat', 'not', 'no_longer_use'), false))
    or (type not in ('pmf', 'price_interest') and answer is null and price_point_usd is null)
  );

create index if not exists feedback_events_survey_idx
  on public.feedback_events (type, created_at desc)
  where type in ('pmf', 'price_interest');

-- Serverless compute time as a cost line. The run log now adds api_calls.compute_seconds (the
-- run's duration in seconds) when each run finishes; price it per second from your host's
-- price sheet. Default 0 means "unknown", exactly like the other rates.
insert into public.api_cost_rates (metric, usd_per_call, note) values
  ('compute_seconds', 0, 'Serverless compute per second of run time — set from your host''s price sheet (memory-time rate)')
on conflict (metric) do nothing;
