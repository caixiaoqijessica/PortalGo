-- Phase 2 (guardrails): two additions to the run log.
--
--  1. status 'rejected': a guardrail refused the request before any work was done (daily quota,
--     per-IP rate limit, global capacity, kill switch). Kept separate from 'failed' so refusals
--     never count against reliability.
--  2. cache_hit: the result was served from the URL cache (no pipeline work, no paid API calls).
--
-- Apply AFTER 20261201000000_generation_runs.sql. Until it is applied, inserts that carry
-- cache_hit or status 'rejected' are rejected by the database (and only logged by the app).

alter table public.generation_runs
  drop constraint if exists generation_runs_status_check;

alter table public.generation_runs
  add constraint generation_runs_status_check
  check (status in ('success', 'degraded', 'failed', 'rejected'));

alter table public.generation_runs
  add column if not exists cache_hit boolean not null default false;

create index if not exists generation_runs_cache_hit_idx
  on public.generation_runs (created_at desc)
  where cache_hit;
