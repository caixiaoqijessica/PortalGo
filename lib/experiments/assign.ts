/**
 * Deterministic, sticky assignment of a subject to an experiment arm.
 *
 * A subject's bucket (0–9999) depends only on the experiment key and the subject id, never on
 * the current allocation. So:
 *  - the same subject always gets the same bucket (sticky),
 *  - raising the treatment share only ADDS subjects to treatment, nobody flips back
 *    (ramping 10 % → 50 % keeps the original 10 % in treatment),
 *  - different experiments are bucketed independently (the key is part of the hash).
 *
 * Server-only (uses node:crypto). Subject ids are already pseudonymous HMAC hashes.
 */
import { createHash } from "node:crypto";
import {
  EXPERIMENT_KEYS,
  type ExperimentKey,
  type ParamValue,
  type Variant,
} from "./definitions";
import { isRunning, type ExperimentConfig } from "./config";

export const BUCKETS = 10_000;

export function bucketOf(key: ExperimentKey, subjectHash: string): number {
  const digest = createHash("sha256").update(`${key}:${subjectHash}`).digest();
  // 32 bits of the digest: modulo bias over 10 000 buckets is ~0.0002 %.
  return digest.readUInt32BE(0) % BUCKETS;
}

export function variantFor(
  key: ExperimentKey,
  subjectHash: string,
  treatmentPercent: number
): Variant {
  const cutoff = Math.round(treatmentPercent * (BUCKETS / 100));
  return bucketOf(key, subjectHash) < cutoff ? "treatment" : "control";
}

export type Assignment = {
  variant: Variant;
  /** Treatment parameters (empty for control). */
  params: Record<string, ParamValue>;
};

export type Assignments = Partial<Record<ExperimentKey, Assignment>>;

/**
 * Assign a subject to every RUNNING experiment (or just `only`). Experiments at 0 % are
 * omitted entirely, so they leave no trace in the run log. `disabled` forces everyone out.
 */
export function assignAll(
  config: ExperimentConfig,
  subjectHash: string,
  options: { only?: ExperimentKey[]; disabled?: boolean } = {}
): Assignments {
  if (options.disabled) return {};

  const out: Assignments = {};
  for (const key of options.only ?? EXPERIMENT_KEYS) {
    const setting = config[key];
    if (!setting || !isRunning(setting)) continue;
    const variant = variantFor(key, subjectHash, setting.treatmentPercent);
    out[key] = {
      variant,
      params: variant === "treatment" ? { ...setting.params } : {},
    };
  }
  return out;
}
