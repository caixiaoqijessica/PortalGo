/**
 * Run references: the short code shown to a user next to an error, so support can find the exact
 * run without asking for their email or a screenshot.
 *
 * A reference is the first 8 hex characters of the run's UUID (32 bits). It identifies a run but
 * reveals nothing about the person, the video or the system. It is looked up in the console by
 * range over the primary key (`id >= ref-0000-… and id <= ref-ffff-…`), so no extra column or
 * index is needed. Collisions are possible in principle; the console lists every match and shows
 * the time, which is enough to pick the right one.
 *
 * Client-safe: no Node imports, so the browser can format messages with it too.
 */

export const RUN_REF_LENGTH = 8;

const REF_PATTERN = /^[0-9a-f]{8}$/;

/** The reference for a run id (a UUID). Falls back to "" for anything that isn't one. */
export function runReference(runId: string): string {
  const head = String(runId).slice(0, RUN_REF_LENGTH).toLowerCase();
  return REF_PATTERN.test(head) ? head : "";
}

/**
 * Pull a reference out of whatever a person typed or pasted: "1a2b3c4d", "Ref: 1A2B3C4D",
 * "(Reference: 1a2b3c4d)". Returns null when no valid reference is found.
 */
export function parseRunReference(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim().toLowerCase();
  if (REF_PATTERN.test(text)) return text;
  const match = text.match(/(?:^|[^0-9a-f])([0-9a-f]{8})(?![0-9a-f])/);
  return match ? match[1] : null;
}

/** Inclusive bounds on a UUID primary key for every run that starts with `ref`. */
export function runIdRange(ref: string): { min: string; max: string } {
  if (!REF_PATTERN.test(ref)) throw new Error("Not a valid run reference");
  return {
    min: `${ref}-0000-0000-0000-000000000000`,
    max: `${ref}-ffff-ffff-ffff-ffffffffffff`,
  };
}

/** Append the reference to a user-facing message, or leave the message alone without one. */
export function withReference(message: string, ref?: string | null): string {
  if (!ref) return message;
  return `${message} (Reference: ${ref})`;
}
