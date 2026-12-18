/**
 * Links to lists, as the browser builds them. Safe anywhere.
 *
 * Two kinds:
 *  - `/places/{listId}`: every finished list has one. The server keeps the list for this many days,
 *    then the link stops working on other devices.
 *  - `/s/{shareId}`: a list shared from an account. Works until its owner stops sharing it.
 */
export const LIST_LINK_DAYS = 30;

/** When a list's own link stops working on other devices, or null if the date is unknown. */
export function listLinkExpiry(createdAt: string | undefined): Date | null {
  const ms = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(ms) ? new Date(ms + LIST_LINK_DAYS * 86_400_000) : null;
}

export function absoluteUrl(path: string): string {
  return typeof window === "undefined" ? path : new URL(path, window.location.origin).toString();
}
