/** Pure helpers that summarise run rows for the admin console. No I/O, easy to test. */
import type { StageId } from "./record";

export type RunLike = {
  status: "success" | "degraded" | "failed" | "rejected";
  total_ms: number;
  failure_stage: string | null;
  error_code: string | null;
  cache_hit?: boolean;
  stage_ms: Partial<Record<StageId, number>>;
  issues: { stage: string; code: string; count: number }[];
};

/** Linear-interpolated percentile (same method as SQL percentile_cont). p in [0, 1]. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

export type CountRow = { key: string; count: number };

function topCounts(counts: Map<string, number>, limit: number): CountRow[] {
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);
}

export type RunSummary = {
  /** All rows, including requests a guardrail refused. */
  total: number;
  success: number;
  degraded: number;
  failed: number;
  /** Refused by a guardrail (quota, rate limit, capacity, kill switch). Not a reliability failure. */
  rejected: number;
  /** Runs that were actually attempted: total minus rejected. Rates use this denominator. */
  attempted: number;
  /** Finished with a result (success or degraded), % of attempted runs. */
  completionPct: number | null;
  /** Finished with no fallback used, % of attempted runs. */
  cleanPct: number | null;
  /** Served from the result cache, % of attempted runs. */
  cacheHitPct: number | null;
  /** End-to-end latency of runs that produced a result. */
  p50Ms: number | null;
  p95Ms: number | null;
  topFailures: CountRow[];
  topRejections: CountRow[];
  topIssues: CountRow[];
  stageLatency: { stage: string; samples: number; p50Ms: number; p95Ms: number }[];
};

function pct(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((1000 * part) / whole) / 10;
}

export function summarizeRuns(rows: RunLike[]): RunSummary {
  const total = rows.length;
  const success = rows.filter((r) => r.status === "success").length;
  const degraded = rows.filter((r) => r.status === "degraded").length;
  const failed = rows.filter((r) => r.status === "failed").length;
  const rejected = rows.filter((r) => r.status === "rejected").length;
  const attempted = total - rejected;
  const cacheHits = rows.filter(
    (r) => r.cache_hit && r.status !== "rejected"
  ).length;

  const completedTotals = rows
    .filter((r) => r.status === "success" || r.status === "degraded")
    .map((r) => r.total_ms);

  const failureCounts = new Map<string, number>();
  const rejectionCounts = new Map<string, number>();
  const issueCounts = new Map<string, number>();
  const perStage = new Map<string, number[]>();

  for (const row of rows) {
    if (row.status === "failed") {
      const key = `${row.failure_stage ?? "?"} · ${row.error_code ?? "UNKNOWN"}`;
      failureCounts.set(key, (failureCounts.get(key) ?? 0) + 1);
    }
    if (row.status === "rejected") {
      const key = row.error_code ?? "UNKNOWN";
      rejectionCounts.set(key, (rejectionCounts.get(key) ?? 0) + 1);
    }
    for (const issue of row.issues ?? []) {
      const key = `${issue.stage} · ${issue.code}`;
      // Count runs affected, not repeat occurrences within a run.
      issueCounts.set(key, (issueCounts.get(key) ?? 0) + 1);
    }
    for (const [stage, ms] of Object.entries(row.stage_ms ?? {})) {
      if (typeof ms !== "number") continue;
      const list = perStage.get(stage) ?? [];
      list.push(ms);
      perStage.set(stage, list);
    }
  }

  const stageLatency = [...perStage.entries()]
    .map(([stage, values]) => ({
      stage,
      samples: values.length,
      p50Ms: Math.round(percentile(values, 0.5) ?? 0),
      p95Ms: Math.round(percentile(values, 0.95) ?? 0),
    }))
    .sort((a, b) => b.p95Ms - a.p95Ms);

  const p50 = percentile(completedTotals, 0.5);
  const p95 = percentile(completedTotals, 0.95);

  return {
    total,
    success,
    degraded,
    failed,
    rejected,
    attempted,
    completionPct: pct(success + degraded, attempted),
    cleanPct: pct(success, attempted),
    cacheHitPct: pct(cacheHits, attempted),
    p50Ms: p50 == null ? null : Math.round(p50),
    p95Ms: p95 == null ? null : Math.round(p95),
    topFailures: topCounts(failureCounts, 5),
    topRejections: topCounts(rejectionCounts, 5),
    topIssues: topCounts(issueCounts, 8),
    stageLatency,
  };
}
