/** Server-only. Persists run records and reads them back for the admin console. */
import { getSupabaseAdmin } from "../supabase/admin";
import { runIdRange } from "./run-ref";
import type { RunRecord } from "./run-tracker";

/** Fields safe to emit in plain logs: no email hash, no video URL. */
function toLogLine(record: RunRecord) {
  return {
    event: "generation_run",
    run_id: record.id,
    status: record.status,
    mode: record.mode,
    platform: record.platform,
    goal: record.goal,
    failure_stage: record.failure_stage,
    error_code: record.error_code,
    error_message: record.error_message,
    total_ms: record.total_ms,
    stage_ms: record.stage_ms,
    places_extracted: record.places_extracted,
    places_geocoded: record.places_geocoded,
    used_vision: record.used_vision,
    cache_hit: record.cache_hit,
    experiments: record.experiments,
    api_calls: record.api_calls,
    issues: record.issues.map((i) => `${i.stage}:${i.code}x${i.count}`),
    app_version: record.app_version,
  };
}

/**
 * Emit a structured log line (always) and insert into `generation_runs` (when Supabase is
 * configured). Never throws: observability must not break the user's request.
 */
export async function persistRun(record: RunRecord): Promise<void> {
  console.log(JSON.stringify(toLogLine(record)));

  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return;

    const { error } = await supabase.from("generation_runs").insert(record);
    if (error) {
      console.error(
        JSON.stringify({
          event: "generation_run_persist_failed",
          run_id: record.id,
          supabase_code: error.code,
          message: error.message,
        })
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "generation_run_persist_failed",
        run_id: record.id,
        message: err instanceof Error ? err.message : String(err),
      })
    );
  }
}

/** Rows as the console sees them: pseudonymous subject ids are never selected. */
export type RunRow = Omit<RunRecord, "email_hash" | "subject_hash">;

export type ActivityDbRow = {
  subject_hash: string | null;
  status: RunRecord["status"];
  mode: RunRecord["mode"];
  cache_hit: boolean;
  api_calls: Record<string, number> | null;
};

/** Cap on rows read for aggregate decisions. Hitting it means the numbers cover only the newest runs. */
export const ACTIVITY_ROW_LIMIT = 5000;

/**
 * Per-run facts for decision-making (repeat use, cost per run). Includes the pseudonymous subject
 * id, so it must only ever be aggregated, never displayed.
 */
export async function listActivityRows(
  sinceDays: number
): Promise<{ rows: ActivityDbRow[]; error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rows: [], error: "Supabase is not configured." };

  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("generation_runs")
    .select("subject_hash,status,mode,cache_hit,api_calls")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(ACTIVITY_ROW_LIMIT);
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as ActivityDbRow[] };
}

/** Unit price per counted API call, as entered in `api_cost_rates` (all 0 until you fill them in). */
export async function listCostRates(): Promise<{
  rates: Record<string, number>;
  error?: string;
}> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rates: {}, error: "Supabase is not configured." };

  const { data, error } = await supabase
    .from("api_cost_rates")
    .select("metric,usd_per_call");
  if (error) return { rates: {}, error: error.message };

  const rates: Record<string, number> = {};
  for (const row of data ?? []) rates[row.metric] = Number(row.usd_per_call);
  return { rates };
}

export type RunQuery = {
  sinceDays: number;
  /** When set, overrides sinceDays with a finer window (used by the alert check). */
  sinceMinutes?: number;
  status?: RunRecord["status"];
  stage?: string;
  platform?: string;
  mode?: "live" | "mock";
  /** Run reference a user quoted (see run-ref.ts). When set it is the only filter that applies. */
  ref?: string;
  limit?: number;
};

/** Most recent runs matching the filters (never selects email_hash). */
export async function listRuns(
  query: RunQuery
): Promise<{ rows: RunRow[]; error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rows: [], error: "Supabase is not configured." };

  const windowMs = query.sinceMinutes
    ? query.sinceMinutes * 60 * 1000
    : query.sinceDays * 24 * 60 * 60 * 1000;
  const since = new Date(Date.now() - windowMs).toISOString();

  let q = supabase
    .from("generation_runs")
    .select(
      "id,created_at,finished_at,status,mode,goal,platform,video_url,failure_stage,error_code,error_message,total_ms,stage_ms,content_richness,used_vision,cache_hit,itinerary_id,experiments,places_extracted,places_geocoded,places_enriched,api_calls,issues,app_version"
    )
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(query.limit ?? 500);

  if (query.ref) {
    // A reference is a UUID prefix: match it as a range over the primary key.
    const { min, max } = runIdRange(query.ref);
    q = q.gte("id", min).lte("id", max);
  } else {
    if (query.status) q = q.eq("status", query.status);
    if (query.stage) q = q.eq("failure_stage", query.stage);
    if (query.platform) q = q.eq("platform", query.platform);
    if (query.mode) q = q.eq("mode", query.mode);
  }

  const { data, error } = await q;
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as RunRow[] };
}
