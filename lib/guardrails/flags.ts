/**
 * Runtime kill switch for generation.
 *
 * Two layers:
 *  1. GENERATION_ENABLED=false in the environment: hard off, the console cannot override it.
 *  2. A flag stored in Firestore that an admin can flip from /admin/runs without a deploy.
 *     Every flip is written to an audit log.
 *
 * Reads are cached for a few seconds per server instance so the flag costs at most one
 * Firestore read per instance per interval, not one per request.
 */
import type { GuardrailConfig } from "./config";

export type AuditEntry = {
  action: "pause_generation" | "resume_generation" | "experiment_update";
  enabled?: boolean;
  /** Human-readable summary, e.g. "email_gate: 0% → 10%". */
  detail?: string;
  at: string;
  note?: string;
};

export type GenerationFlag = {
  enabled: boolean;
  updatedAt?: string;
  note?: string;
};

export interface FlagStore {
  readGenerationFlag(): Promise<GenerationFlag | null>;
  /** Persist the flag AND append an audit entry together. */
  writeGenerationFlag(
    enabled: boolean,
    note: string | undefined,
    now: Date
  ): Promise<void>;
  recentAudit(limit: number): Promise<AuditEntry[]>;
}

export type GenerationState = {
  enabled: boolean;
  /** Why generation is off: `env` (hard switch) or `flag` (console). Null when enabled. */
  source: "env" | "flag" | null;
  updatedAt?: string;
  note?: string;
};

export const FLAG_CACHE_MS = 10_000;

let cached: { state: GenerationState; at: number } | null = null;

/** For tests and after a local flip. */
export function resetFlagCache(): void {
  cached = null;
}

export async function getGenerationState(
  store: FlagStore,
  cfg: Pick<GuardrailConfig, "generationEnabledByEnv">,
  nowMs: number = Date.now()
): Promise<GenerationState> {
  if (!cfg.generationEnabledByEnv) return { enabled: false, source: "env" };

  if (cached && nowMs - cached.at < FLAG_CACHE_MS) return cached.state;

  let state: GenerationState = { enabled: true, source: null };
  try {
    const flag = await store.readGenerationFlag();
    if (flag && flag.enabled === false) {
      state = {
        enabled: false,
        source: "flag",
        updatedAt: flag.updatedAt,
        note: flag.note,
      };
    }
  } catch {
    // Fail open on the FLAG read only: if Firestore is really down, the quota reservation
    // that follows fails closed anyway. We don't want a flaky flag read to pause the app.
    return { enabled: true, source: null };
  }

  cached = { state, at: nowMs };
  return state;
}

export async function setGenerationEnabled(
  store: FlagStore,
  enabled: boolean,
  note?: string,
  now: Date = new Date()
): Promise<void> {
  await store.writeGenerationFlag(enabled, note?.trim() || undefined, now);
  resetFlagCache();
}
