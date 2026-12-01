/** Aggregates feedback rows for the admin triage page. Pure; no I/O. */
import type { FeedbackRow } from "./store";

export type CountRow = { key: string; count: number };

export type FeedbackSummary = {
  total: number;
  byType: Record<string, number>;
  newCount: number;
  thumbsUp: number;
  thumbsDown: number;
  /** Share of ratings that were thumbs-up, 0–100, or null with no ratings. */
  thumbsUpPct: number | null;
  /** Why users rated a list down, most common first. */
  topRatingReasons: CountRow[];
  /** Why users reported a place as wrong, most common first. */
  topWrongPlaceReasons: CountRow[];
  /** Mean share of extracted places kept at export (0–100), our extraction-quality proxy. */
  keptPct: number | null;
  keptSamples: number;
};

function top(counts: Map<string, number>, limit = 6): CountRow[] {
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);
}

export function summarizeFeedback(
  rows: Pick<
    FeedbackRow,
    "type" | "rating" | "reasons" | "reason" | "kept_count" | "total_count" | "status"
  >[]
): FeedbackSummary {
  const byType: Record<string, number> = {};
  const ratingReasons = new Map<string, number>();
  const wrongReasons = new Map<string, number>();
  let up = 0;
  let down = 0;
  const kept: number[] = [];

  for (const r of rows) {
    byType[r.type] = (byType[r.type] ?? 0) + 1;

    if (r.type === "rating") {
      if (r.rating === "up") up++;
      if (r.rating === "down") {
        down++;
        for (const reason of r.reasons ?? []) {
          ratingReasons.set(reason, (ratingReasons.get(reason) ?? 0) + 1);
        }
      }
    }
    if (r.type === "wrong_place" && r.reason) {
      wrongReasons.set(r.reason, (wrongReasons.get(r.reason) ?? 0) + 1);
    }
    if (
      r.type === "export_outcome" &&
      r.total_count != null &&
      r.total_count > 0 &&
      r.kept_count != null
    ) {
      kept.push(r.kept_count / r.total_count);
    }
  }

  return {
    total: rows.length,
    byType,
    newCount: rows.filter((r) => r.status === "new").length,
    thumbsUp: up,
    thumbsDown: down,
    thumbsUpPct: up + down === 0 ? null : Math.round((1000 * up) / (up + down)) / 10,
    topRatingReasons: top(ratingReasons),
    topWrongPlaceReasons: top(wrongReasons),
    keptPct:
      kept.length === 0
        ? null
        : Math.round((1000 * kept.reduce((a, b) => a + b, 0)) / kept.length) / 10,
    keptSamples: kept.length,
  };
}
