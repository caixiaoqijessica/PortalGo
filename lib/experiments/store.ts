/**
 * Experiment allocation storage interface, with a short in-process cache.
 *
 * Reads are cached for a few seconds per server instance so the config costs at most one
 * Firestore read per instance per interval. A failed read falls back to "no experiments"
 * (everyone gets control), which is always safe.
 */
import { validateSetting, type ExperimentConfig, type ExperimentSetting, type SettingInput } from "./config";
import type { ExperimentKey } from "./definitions";

/** Who made a change and, for an undo, which audit entry it reverses. */
export type ChangeMeta = { actor: string; undoes?: string };

export interface ExperimentConfigStore {
  read(): Promise<ExperimentConfig>;
  /** Persist the setting AND append an audit entry (who, before, after) together. */
  write(
    key: ExperimentKey,
    setting: ExperimentSetting,
    previous: ExperimentSetting | undefined,
    now: Date,
    meta: ChangeMeta
  ): Promise<void>;
}

export const EXPERIMENT_CACHE_MS = 10_000;

let cached: { config: ExperimentConfig; at: number } | null = null;

/** For tests and after a local change. */
export function resetExperimentCache(): void {
  cached = null;
}

export async function getExperimentConfig(
  store: ExperimentConfigStore,
  nowMs: number = Date.now()
): Promise<ExperimentConfig> {
  if (cached && nowMs - cached.at < EXPERIMENT_CACHE_MS) return cached.config;
  try {
    const config = await store.read();
    cached = { config, at: nowMs };
    return config;
  } catch {
    // Fail safe: no experiments means every subject sees today's behaviour.
    return {};
  }
}

export async function updateExperiment(
  store: ExperimentConfigStore,
  key: ExperimentKey,
  input: SettingInput,
  meta: ChangeMeta,
  now: Date = new Date()
): Promise<{ ok: true } | { ok: false; error: string }> {
  const validated = validateSetting(key, input);
  if (!validated.ok) return validated;

  const current = await store.read();
  await store.write(
    key,
    { ...validated.value, updatedAt: now.toISOString() },
    current[key],
    now,
    meta
  );
  resetExperimentCache();
  return { ok: true };
}
