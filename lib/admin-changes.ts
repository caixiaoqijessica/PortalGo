/**
 * Small, pure rules for changes made from the console: the required reason and the typed
 * confirmation. Kept apart from the server actions so they are tested on their own.
 */

export const REASON_MIN_LENGTH = 3;
export const REASON_MAX_LENGTH = 200;

export type ReasonCheck = { ok: true; reason?: string } | { ok: false };

/**
 * A reason is the sentence someone reads in the audit log months later: "why did production change?".
 * Required for changes that add risk (pause, start or move an experiment); optional for the safe
 * direction (resume, stop), where asking for a reason only slows down the person fixing a problem.
 */
export function checkReason(raw: unknown, required: boolean): ReasonCheck {
  const reason = String(raw ?? "").trim().slice(0, REASON_MAX_LENGTH);
  if (required && reason.length < REASON_MIN_LENGTH) return { ok: false };
  return reason ? { ok: true, reason } : { ok: true };
}

/** The high-risk confirmation: the person must type the experiment's key, not tick a box. */
export function typedConfirmationMatches(raw: unknown, expected: string): boolean {
  return String(raw ?? "").trim() === expected;
}
