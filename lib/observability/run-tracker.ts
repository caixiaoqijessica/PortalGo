/**
 * Server-only. Tracks one generation run: stage timings, paid API call counts,
 * non-fatal issues and the final outcome. Registered as the "current run" via
 * AsyncLocalStorage so deep library code can report without threading a parameter through.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import {
  describeCode,
  toPipelineError,
  type ErrorCode,
} from "./error-codes";
import {
  RUN_STORAGE_KEY,
  errorDetail,
  scrubMessage,
  type ApiMetric,
  type RunAttributes,
  type RunSink,
  type StageId,
} from "./record";
import type { Assignments } from "../experiments/assign";

/** `rejected` = a guardrail refused the request before any work was done. */
export type RunStatus = "success" | "degraded" | "failed" | "rejected";
export type RunMode = "live" | "mock";

export type RunIssue = {
  stage: StageId;
  code: ErrorCode;
  count: number;
  message?: string;
};

/** One row of the `generation_runs` table. */
export type RunRecord = {
  id: string;
  created_at: string;
  finished_at: string;
  status: RunStatus;
  mode: RunMode;
  goal: string;
  platform: string;
  email_hash: string | null;
  /** Pseudonymous id of whoever started the run: the email hash, or the visitor hash when anonymous. */
  subject_hash: string | null;
  video_url: string | null;
  failure_stage: StageId | null;
  error_code: ErrorCode | null;
  error_message: string | null;
  total_ms: number;
  stage_ms: Partial<Record<StageId, number>>;
  content_richness: string | null;
  used_vision: boolean;
  /** Served from the result cache: no pipeline work and no paid API calls. */
  cache_hit: boolean;
  /** Saved list this run produced; joins feedback to the run. Null when nothing was saved. */
  itinerary_id: string | null;
  /** Arms of the experiments that were running, e.g. { email_gate: { variant: "treatment" } }. */
  experiments: Record<
    string,
    { variant: string; params?: Record<string, string | number> }
  >;
  places_extracted: number | null;
  places_geocoded: number | null;
  places_enriched: number | null;
  api_calls: Partial<Record<ApiMetric, number>>;
  issues: RunIssue[];
  app_version: string | null;
};

export type RunInit = {
  goal: string;
  platform: string;
  emailHash?: string | null;
  /** Falls back to emailHash. Set it to the visitor hash for anonymous runs. */
  subjectHash?: string | null;
  videoUrl?: string | null;
  /** Soft deadline for the whole run. Defaults to RUN_DEADLINE_MS or 250 s (function limit is 300 s). */
  deadlineMs?: number;
};

/** Distinct (stage, code) pairs kept per run; repeats are counted, not stored. */
const MAX_DISTINCT_ISSUES = 25;

const DEFAULT_HASH_SALT = "portalgo-run-log";
const DEFAULT_DEADLINE_MS = 250_000;

function hmac(namespace: string, value: string): string {
  const salt = process.env.RUN_LOG_HASH_SALT?.trim() || DEFAULT_HASH_SALT;
  return createHmac("sha256", salt).update(`${namespace}:${value}`).digest("hex");
}

/**
 * Pseudonymise an email for the run log (HMAC-SHA256, hex). Lets us count repeat users
 * without storing addresses. Set RUN_LOG_HASH_SALT so hashes can't be precomputed.
 */
export function hashEmail(email: string): string {
  const salt = process.env.RUN_LOG_HASH_SALT?.trim() || DEFAULT_HASH_SALT;
  return createHmac("sha256", salt).update(email).digest("hex");
}

/** Pseudonymise a client IP for rate-limit keys, so raw addresses are never stored. */
export function hashIp(ip: string): string {
  return hmac("ip", ip);
}

/** Pseudonymise an anonymous visitor id (a random UUID kept in the browser). */
export function hashVisitor(visitorId: string): string {
  return hmac("visitor", visitorId);
}

function resolveDeadlineMs(explicit?: number): number {
  if (explicit && explicit > 0) return explicit;
  const fromEnv = Number(process.env.RUN_DEADLINE_MS);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_DEADLINE_MS;
}

export class RunTracker implements RunSink {
  readonly id = randomUUID();

  private readonly startedAtMs = Date.now();
  private readonly deadlineAtMs: number;
  private readonly createdAt = new Date().toISOString();
  private readonly stageMs: Partial<Record<StageId, number>> = {};
  private readonly apiCalls: Partial<Record<ApiMetric, number>> = {};
  private readonly issues = new Map<string, RunIssue>();
  private readonly flags = new Set<string>();
  private experiments: Assignments = {};
  private readonly attrs: RunAttributes &
    Required<
      Pick<RunAttributes, "mode" | "platform" | "used_vision" | "cache_hit">
    >;
  private lastStage: StageId = "caption";
  private failure: ReturnType<typeof toPipelineError> | null = null;
  private finished: RunRecord | null = null;

  constructor(private readonly init: RunInit) {
    this.deadlineAtMs = this.startedAtMs + resolveDeadlineMs(init.deadlineMs);
    this.attrs = {
      mode: "live",
      platform: init.platform,
      used_vision: false,
      cache_hit: false,
    };
  }

  /** Remember the most recent pipeline step so unclassified errors get a stage. */
  noteStage(stage: StageId): void {
    this.lastStage = stage;
  }

  setAttributes(attrs: RunAttributes): void {
    Object.assign(this.attrs, attrs);
  }

  isFlagged(name: string): boolean {
    return this.flags.has(name);
  }

  setFlag(name: string): void {
    this.flags.add(name);
  }

  timeRemainingMs(): number {
    return this.deadlineAtMs - Date.now();
  }

  /** Record which arm of each running experiment this run is in. */
  setExperiments(assignments: Assignments): void {
    this.experiments = assignments;
  }

  experiment(
    key: string
  ): { variant: string; params: Record<string, string | number> } | undefined {
    return this.experiments[key as keyof Assignments];
  }

  addStageMs(stage: StageId, ms: number): void {
    this.stageMs[stage] = (this.stageMs[stage] ?? 0) + ms;
  }

  addApiCall(metric: ApiMetric, n = 1): void {
    this.apiCalls[metric] = (this.apiCalls[metric] ?? 0) + n;
  }

  addIssue(issue: { stage: StageId; code: ErrorCode; message?: string }): void {
    const key = `${issue.stage}:${issue.code}`;
    const existing = this.issues.get(key);
    if (existing) {
      existing.count += 1;
      return;
    }
    if (this.issues.size >= MAX_DISTINCT_ISSUES) return;
    this.issues.set(key, { ...issue, count: 1 });
  }

  /** Mark the run failed. Returns the normalised error so callers can reuse its fields. */
  fail(err: unknown) {
    this.failure = toPipelineError(err, this.lastStage);
    return this.failure;
  }

  /** The status the run would have if it finished now. Does not seal the record. */
  currentStatus(): RunStatus {
    if (this.failure) {
      return describeCode(this.failure.code).severity === "reject"
        ? "rejected"
        : "failed";
    }
    const hasDegrading = [...this.issues.values()].some(
      (i) => describeCode(i.code).severity === "degrading"
    );
    return hasDegrading ? "degraded" : "success";
  }

  get mode(): RunMode {
    return this.attrs.mode;
  }

  /** Build the final record. Idempotent: the first call fixes the outcome. */
  finish(): RunRecord {
    if (this.finished) return this.finished;

    const issues = [...this.issues.values()];

    const stageMs: Partial<Record<StageId, number>> = {};
    for (const [stage, ms] of Object.entries(this.stageMs)) {
      stageMs[stage as StageId] = Math.max(0, Math.round(ms));
    }

    const totalMs = Date.now() - this.startedAtMs;
    // Serverless hosts bill by run time, and runs that download video can take minutes, so
    // compute is a real cost line. Priced via api_cost_rates ('compute_seconds', default 0).
    const apiCalls: Partial<Record<ApiMetric, number>> = {
      ...this.apiCalls,
      compute_seconds: Math.round(totalMs / 100) / 10,
    };

    this.finished = {
      id: this.id,
      created_at: this.createdAt,
      finished_at: new Date().toISOString(),
      status: this.currentStatus(),
      mode: this.attrs.mode,
      goal: this.init.goal,
      platform: this.attrs.platform,
      email_hash: this.init.emailHash ?? null,
      subject_hash: this.init.subjectHash ?? this.init.emailHash ?? null,
      video_url: this.init.videoUrl ?? null,
      failure_stage: this.failure?.stage ?? null,
      error_code: this.failure?.code ?? null,
      error_message: this.failure ? scrubMessage(this.failure.message) : null,
      total_ms: totalMs,
      stage_ms: stageMs,
      content_richness: this.attrs.content_richness ?? null,
      used_vision: this.attrs.used_vision,
      cache_hit: this.attrs.cache_hit,
      itinerary_id: this.attrs.itinerary_id ?? null,
      experiments: Object.fromEntries(
        Object.entries(this.experiments).map(([key, a]) => [
          key,
          {
            variant: a.variant,
            ...(Object.keys(a.params).length > 0 ? { params: a.params } : {}),
          },
        ])
      ),
      places_extracted: this.attrs.places_extracted ?? null,
      places_geocoded: this.attrs.places_geocoded ?? null,
      places_enriched: this.attrs.places_enriched ?? null,
      api_calls: apiCalls,
      issues: issues.map((i) => ({
        ...i,
        message: i.message ? errorDetail(i.message) : undefined,
      })),
      app_version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
    };
    return this.finished;
  }
}

const storage = new AsyncLocalStorage<RunTracker>();
(globalThis as Record<symbol, unknown>)[RUN_STORAGE_KEY] = storage;

/** Run `fn` with `tracker` as the current run for everything it awaits. */
export function runWithTracker<T>(
  tracker: RunTracker,
  fn: () => Promise<T>
): Promise<T> {
  return storage.run(tracker, fn);
}
