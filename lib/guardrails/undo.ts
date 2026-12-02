/**
 * Undo for console changes. Pure: decides whether an audit entry may be reversed, and to what.
 *
 * Undo is deliberately narrow, because a careless undo is itself a misoperation:
 *  - only the LATEST change to each target (the kill switch, or one experiment) can be undone,
 *    so history is unwound in order, never by reaching past a newer change;
 *  - only while the current value is still what that change set. If anything else touched it since
 *    (another admin, a hand edit in Firestore), undoing would overwrite something nobody chose to;
 *  - an undo can't be undone (make the change again instead), so the log reads as a straight line;
 *  - changes made before undo existed have no recorded "before", so they can't be undone.
 *
 * Applying an undo is an ordinary, audited change by whoever clicked it, with the same permission
 * rules as making that change by hand.
 */
import type { ExperimentConfig, ExperimentSetting } from "../experiments/config";
import {
  flagMatchesSnapshot,
  type AuditEntry,
  type AuditTarget,
  type GenerationFlag,
  type GenerationSnapshot,
} from "./flags";

export type UndoPlan =
  | {
      ok: true;
      entry: AuditEntry;
      target: AuditTarget;
      /** The state to put back. Null means "nothing was set": resume generation / stop the experiment. */
      restore: GenerationSnapshot | ExperimentSetting | null;
    }
  | { ok: false; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isGenerationSnapshot(value: unknown): value is GenerationSnapshot {
  return isObject(value) && typeof value.enabled === "boolean";
}

function isExperimentSetting(value: unknown): value is ExperimentSetting {
  return isObject(value) && typeof value.treatmentPercent === "number";
}

/** Same allocation and parameters? Ignores timestamps and notes. A stopped experiment equals "not set". */
export function sameSetting(a: ExperimentSetting | null | undefined, b: ExperimentSetting | null | undefined): boolean {
  const pa = a?.treatmentPercent ?? 0;
  const pb = b?.treatmentPercent ?? 0;
  if (pa !== pb) return false;
  if (pa === 0) return true; // parameters of a stopped experiment don't matter
  const ea = Object.entries(a?.params ?? {}).sort(([x], [y]) => x.localeCompare(y));
  const eb = Object.entries(b?.params ?? {}).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(ea) === JSON.stringify(eb);
}

export type CurrentValues = {
  generation: GenerationFlag | null;
  experiments: ExperimentConfig;
};

/** `audit` is newest first (as the store returns it). */
export function planUndo(
  entryId: string | undefined,
  audit: AuditEntry[],
  current: CurrentValues
): UndoPlan {
  const entry = entryId ? audit.find((e) => e.id === entryId) : undefined;
  if (!entry) return { ok: false, reason: "That change is no longer in the recent history." };

  if (entry.action === "undo" || entry.undoes) {
    return { ok: false, reason: "An undo can't be undone. Make the change again instead." };
  }
  if (!entry.target || entry.before === undefined || entry.after === undefined) {
    return { ok: false, reason: "This change was recorded before undo existed, so it can't be reversed automatically." };
  }

  const newest = audit.find((e) => e.target === entry.target);
  if (newest && newest.id !== entry.id) {
    return { ok: false, reason: "A newer change to the same setting exists. Undo that one first." };
  }

  if (entry.target === "generation") {
    if (!isGenerationSnapshot(entry.after) || !(entry.before === null || isGenerationSnapshot(entry.before))) {
      return { ok: false, reason: "The recorded state for this change is unreadable." };
    }
    if (!flagMatchesSnapshot(current.generation, entry.after)) {
      return { ok: false, reason: "The kill switch has changed since, so undoing this would overwrite something else." };
    }
    return { ok: true, entry, target: entry.target, restore: entry.before };
  }

  if (!isExperimentSetting(entry.after) || !(entry.before === null || isExperimentSetting(entry.before))) {
    return { ok: false, reason: "The recorded state for this change is unreadable." };
  }
  if (!sameSetting(current.experiments[entry.target], entry.after)) {
    return { ok: false, reason: "This experiment has changed since, so undoing this would overwrite something else." };
  }
  return { ok: true, entry, target: entry.target, restore: entry.before };
}
