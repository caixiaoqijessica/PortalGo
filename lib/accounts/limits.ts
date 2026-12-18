/** Numbers and words shared by the account routes, the store and the account page. Safe in the browser. */

/** Most lists one account can keep. Keeps the index document far below Firestore's 1 MiB limit. */
export const MAX_SAVED_LISTS = 100;

/** Most ids one "add these lists" request may carry (the browser sends longer lists in chunks). */
export const MAX_CLAIM_IDS = 50;

/** The word a person types to confirm deleting their account. Also required of API callers. */
export const DELETE_CONFIRMATION = "DELETE";

/** A share link id: 16 random bytes, base64url. Unguessable, and short enough for a chat message. */
const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;

export function isShareId(value: unknown): value is string {
  return typeof value === "string" && SHARE_ID_RE.test(value);
}

/** The path a share link opens. */
export function sharePath(shareId: string): string {
  return `/s/${shareId}`;
}
