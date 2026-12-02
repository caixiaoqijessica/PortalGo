/**
 * Runtime kill switch for generation.
 *
 * Two layers:
 *  1. GENERATION_ENABLED=false in the environment: hard off, the console cannot override it.
 *  2. A flag stored in Firestore that an operator can flip from /admin/runs without a deploy.
 *     Every flip is written to an audit log (who, why, before and after).
 *
 * A console pause can end on its own (`until`): "pause for an hour" can't be forgotten. Expiry is
 * evaluated whenever the flag is read, not by a background job, so it also works while nothing
 * else is running.
 *
 * Reads are cached for a few seconds per server instance so the flag costs at most one
 * Firestore read per instance per interval, not one per request. The cache holds the stored flag,
 * not the verdict, so an expiry takes effect on time even for a cached read.
 */
import type { ExperimentConfig, ExperimentSetting } from "../experiments/config";
import type { ExperimentKey } from "../experiments/definitions";
import type { GuardrailConfig } from "./config";

/** What a change touched. */
export type AuditTarget = "generation" | ExperimentKey;

export type AuditAction =
  | "pause_generation"
  | "resume_generation"
  | "experiment_update"
  | "undo";

/** The kill switch as it was set, for the audit log and for undo. */
export type GenerationSnapshot = { enabled: boolean; until?: string };

export type AuditSnapshot = GenerationSnapshot | ExperimentSetting | null;

export type AuditEntry = {
  /** Firestore document id. Needed to undo the change. */
  id?: string;
  action: AuditAction;
  enabled?: boolean;
  /** Human-readable summary, e.g. "email_gate: 0% → 10%". */
  detail?: string;
  at: string;
  /** The reason the person gave. */
  note?: string;
  /** Who made the change (an admin user's name). Absent on entries from before named users. */
  actor?: string;
  target?: AuditTarget;
  /** State before and after. Absent on entries from before undo existed (they can't be undone). */
  before?: AuditSnapshot;
  after?: AuditSnapshot;
  /** For `undo` entries: the id of the entry that was reversed. */
  undoes?: string;
};

export type GenerationFlag = {
  enabled: boolean;
  updatedAt?: string;
  note?: string;
  /** For a pause: when it ends on its own (ISO time). */
  until?: string;
  actor?: string;
};

export type GenerationChange = {
  enabled: boolean;
  note?: string;
  until?: string;
  actor: string;
  /** Set when this change reverses an earlier audit entry. */
  undoes?: string;
};

export interface FlagStore {
  readGenerationFlag(): Promise<GenerationFlag | null>;
  /** Persist the flag AND append an audit entry (with before and after) together. */
  writeGenerationFlag(change: GenerationChange, now: Date): Promise<void>;
  /** Newest first. */
  recentAudit(limit: number): Promise<AuditEntry[]>;
}

export type GenerationState = {
  enabled: boolean;
  /** Why generation is off: `env` (hard switch) or `flag` (console). Null when enabled. */
  source: "env" | "flag" | null;
  updatedAt?: string;
  note?: string;
  /** While paused from the console: when it resumes by itself. */
  until?: string;
  /** Enabled again because a timed pause ran out: when it ended. */
  autoResumedAt?: string;
};

export const FLAG_CACHE_MS = 10_000;

let cached: { flag: GenerationFlag | null; at: number } | null = null;

/** For tests and after a local flip. */
export function resetFlagCache(): void {
  cached = null;
}

/** Turn a stored flag into the verdict for a given moment. Pure. */
export function stateFromFlag(flag: GenerationFlag | null, nowMs: number): GenerationState {
  if (!flag || flag.enabled !== false) return { enabled: true, source: null };

  if (flag.until) {
    const end = Date.parse(flag.until);
    if (Number.isFinite(end) && end <= nowMs) {
      return { enabled: true, source: null, autoResumedAt: flag.until };
    }
  }
  return {
    enabled: false,
    source: "flag",
    ...(flag.updatedAt ? { updatedAt: flag.updatedAt } : {}),
    ...(flag.note ? { note: flag.note } : {}),
    ...(flag.until ? { until: flag.until } : {}),
  };
}

export async function getGenerationState(
  store: FlagStore,
  cfg: Pick<GuardrailConfig, "generationEnabledByEnv">,
  nowMs: number = Date.now()
): Promise<GenerationState> {
  if (!cfg.generationEnabledByEnv) return { enabled: false, source: "env" };

  if (cached && nowMs - cached.at < FLAG_CACHE_MS) {
    return stateFromFlag(cached.flag, nowMs);
  }

  let flag: GenerationFlag | null;
  try {
    flag = await store.readGenerationFlag();
  } catch {
    // Fail open on the FLAG read only: if Firestore is really down, the quota reservation
    // that follows fails closed anyway. We don't want a flaky flag read to pause the app.
    return { enabled: true, source: null };
  }

  cached = { flag, at: nowMs };
  return stateFromFlag(flag, nowMs);
}

export async function setGeneration(
  store: FlagStore,
  change: GenerationChange,
  now: Date = new Date()
): Promise<void> {
  await store.writeGenerationFlag(
    { ...change, note: change.note?.trim() || undefined },
    now
  );
  resetFlagCache();
}

// ---------------------------------------------------------------------------
// Timed pauses
// ---------------------------------------------------------------------------

export type PauseOption = { value: string; label: string; minutes: number | null };

/** What an operator may choose. `null` minutes = until someone resumes (the default). */
export const PAUSE_OPTIONS: readonly PauseOption[] = [
  { value: "manual", label: "Until I resume it", minutes: null },
  { value: "15m", label: "15 minutes", minutes: 15 },
  { value: "1h", label: "1 hour", minutes: 60 },
  { value: "4h", label: "4 hours", minutes: 240 },
  { value: "24h", label: "24 hours", minutes: 1440 },
];

/**
 * Resolve the submitted duration to an end time. Anything that isn't one of the offered values is
 * rejected (not defaulted), so a tampered form can't invent its own length.
 */
export function pauseUntil(
  value: unknown,
  now: Date
): { ok: true; until?: string } | { ok: false } {
  const raw = value == null || String(value) === "" ? "manual" : String(value);
  const option = PAUSE_OPTIONS.find((o) => o.value === raw);
  if (!option) return { ok: false };
  if (option.minutes === null) return { ok: true };
  return { ok: true, until: new Date(now.getTime() + option.minutes * 60_000).toISOString() };
}

/** Does the stored flag match what an audit entry says it set? (Used to detect later changes.) */
export function flagMatchesSnapshot(
  flag: GenerationFlag | null,
  snapshot: GenerationSnapshot | null
): boolean {
  if (!snapshot) return !flag || flag.enabled !== false;
  if (!flag) return snapshot.enabled === true;
  return flag.enabled === snapshot.enabled && (flag.until ?? null) === (snapshot.until ?? null);
}

export type CurrentState = {
  generation: GenerationFlag | null;
  experiments: ExperimentConfig;
};
