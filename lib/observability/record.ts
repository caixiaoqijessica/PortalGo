/**
 * Client-safe recording helpers.
 *
 * Shared lib code (some of it also bundled for the browser) calls these to report issues,
 * count paid API calls and time stages. They are no-ops unless a server-side run is active,
 * so no `node:*` import is needed here. The active run is found through a well-known global
 * that `run-tracker.ts` (server only) registers.
 */
import type { GenerationStepId } from "../generation-progress";
import type { ErrorCode } from "./error-codes";

export type StageId = GenerationStepId;

/** Paid / quota-limited external calls we count per run (priced in SQL, see api_cost_rates). */
export type ApiMetric =
  | "zhipu_chat"
  | "zhipu_vision"
  | "vision_frames"
  | "google_geocode"
  | "google_places"
  | "nominatim"
  /** Seconds of serverless compute the run took (added when the run finishes, not counted per call). */
  | "compute_seconds";

/** Facts about the run that are not issues or timings. */
export type RunAttributes = Partial<{
  mode: "live" | "mock";
  platform: string;
  content_richness: string;
  used_vision: boolean;
  cache_hit: boolean;
  /** Id of the saved list this run produced (joins feedback to the run). */
  itinerary_id: string;
  places_extracted: number;
  places_geocoded: number;
  places_enriched: number;
}>;

export interface RunSink {
  addIssue(issue: { stage: StageId; code: ErrorCode; message?: string }): void;
  addApiCall(metric: ApiMetric, n?: number): void;
  addStageMs(stage: StageId, ms: number): void;
  setAttributes(attrs: RunAttributes): void;
  /** Per-run switches, e.g. "stop using Google geocoding after it was denied". */
  isFlagged(name: string): boolean;
  setFlag(name: string): void;
  /** Milliseconds left before the run's soft deadline (can be negative). */
  timeRemainingMs(): number;
  /** This run's arm of a running experiment, if any. */
  experiment(
    key: string
  ): { variant: string; params: Record<string, string | number> } | undefined;
}

export const RUN_STORAGE_KEY = Symbol.for("portalgo.run-storage");

type RunStorage = { getStore(): RunSink | undefined };

export function currentRun(): RunSink | undefined {
  const storage = (globalThis as Record<symbol, unknown>)[RUN_STORAGE_KEY] as
    | RunStorage
    | undefined;
  return storage?.getStore();
}

const MAX_MESSAGE_LENGTH = 300;

/** Strip anything that looks like a credential and cap the length. */
export function scrubMessage(message: string): string {
  return message
    .replace(/([?&](?:key|api_key|apikey|token)=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]")
    .slice(0, MAX_MESSAGE_LENGTH);
}

export function errorDetail(detail: unknown): string | undefined {
  if (detail == null) return undefined;
  const raw =
    detail instanceof Error
      ? detail.message
      : typeof detail === "string"
        ? detail
        : undefined;
  return raw ? scrubMessage(raw) : undefined;
}

/** Record a non-fatal (or fatal-context) problem against the current run. */
export function recordIssue(
  stage: StageId,
  code: ErrorCode,
  detail?: unknown
): void {
  currentRun()?.addIssue({ stage, code, message: errorDetail(detail) });
}

export function countApiCall(metric: ApiMetric, n = 1): void {
  currentRun()?.addApiCall(metric, n);
}

export function setRunAttributes(attrs: RunAttributes): void {
  currentRun()?.setAttributes(attrs);
}

/** True once `setRunFlag(name)` was called in the current run. Always false outside a run. */
export function runFlag(name: string): boolean {
  return currentRun()?.isFlagged(name) ?? false;
}

export function setRunFlag(name: string): void {
  currentRun()?.setFlag(name);
}

/**
 * A treatment parameter of a running experiment for the current run, or undefined when the run
 * is in control, the experiment isn't running, or there is no run. Callers fall back to their
 * normal default, so control is always today's behaviour.
 */
export function experimentParam<T extends string | number>(
  key: string,
  name: string
): T | undefined {
  const assignment = currentRun()?.experiment(key);
  if (!assignment || assignment.variant !== "treatment") return undefined;
  return assignment.params[name] as T | undefined;
}

/** Time left before the soft deadline. Infinity outside a run (browser, scripts). */
export function timeRemainingMs(): number {
  return currentRun()?.timeRemainingMs() ?? Number.POSITIVE_INFINITY;
}

/**
 * Time an async step and add the elapsed ms to a stage.
 * `excludeFrom` subtracts the time from a parent stage that contains this one
 * (e.g. vision runs inside the caption step), so stage times don't double count.
 */
export async function timeStage<T>(
  stage: StageId,
  fn: () => Promise<T>,
  options?: { excludeFrom?: StageId }
): Promise<T> {
  const run = currentRun();
  if (!run) return fn();

  const start = Date.now();
  try {
    return await fn();
  } finally {
    const elapsed = Date.now() - start;
    run.addStageMs(stage, elapsed);
    if (options?.excludeFrom) run.addStageMs(options.excludeFrom, -elapsed);
  }
}
