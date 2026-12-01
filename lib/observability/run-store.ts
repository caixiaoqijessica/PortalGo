/** Server-only. Persists run records and reads them back for the admin console. */
import { getSupabaseAdmin } from "../supabase/admin";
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

export type RunQuery = {
  sinceDays: number;
  status?: RunRecord["status"];
  stage?: string;
  platform?: string;
  mode?: "live" | "mock";
  limit?: number;
};

/** Most recent runs matching the filters (never selects email_hash). */
export async function listRuns(
  query: RunQuery
): Promise<{ rows: RunRow[]; error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rows: [], error: "Supabase is not configured." };

  const since = new Date(
    Date.now() - query.sinceDays * 24 * 60 * 60 * 1000
  ).toISOString();

  let q = supabase
    .from("generation_runs")
    .select(
      "id,created_at,finished_at,status,mode,goal,platform,video_url,failure_stage,error_code,error_message,total_ms,stage_ms,content_richness,used_vision,cache_hit,itinerary_id,experiments,places_extracted,places_geocoded,places_enriched,api_calls,issues,app_version"
    )
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(query.limit ?? 500);

  if (query.status) q = q.eq("status", query.status);
  if (query.stage) q = q.eq("failure_stage", query.stage);
  if (query.platform) q = q.eq("platform", query.platform);
  if (query.mode) q = q.eq("mode", query.mode);

  const { data, error } = await q;
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as RunRow[] };
}
