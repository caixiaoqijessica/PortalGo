/**
 * Server-only. Persists finished lists in Firestore so that:
 *  - share links work across devices and browsers (`itineraries/{id}`), and
 *  - the same video is not processed twice (`result_cache/{key}` -> itinerary id).
 *
 * Both collections carry an `expireAt` field; add Firestore TTL policies on it for cleanup.
 * Expiry is also checked on read, so stale entries are never served even before cleanup runs.
 *
 * Only clean successes are cached (see the route): a result that needed fallbacks could be
 * worse than what a retry would produce, and we don't want to pin it for days.
 */
import { createHash } from "node:crypto";
import { getFirestoreDb } from "../firebase-admin";
import { LIST_LINK_DAYS } from "../share/links";
import type { Itinerary } from "../types";
import { canonicalizeVideoUrl } from "./url-key";

/** Bump when extraction logic or prompts change so older cached results are not served. */
export const PIPELINE_VERSION = "1";

const CACHE = "result_cache";
const ITINERARIES = "itineraries";
/** How long a list's own link (`/places/{id}`) works on other devices. The Share dialog shows the date. */
export const SHARE_LINK_TTL_DAYS = LIST_LINK_DAYS;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isItineraryId(id: string): boolean {
  return UUID_RE.test(id);
}

export function resultCacheKey(videoUrl: string, goal: string): string {
  return createHash("sha256")
    .update(`${PIPELINE_VERSION}|${goal}|${canonicalizeVideoUrl(videoUrl)}`)
    .digest("hex");
}

/** Firestore returns Timestamp objects; accept Date/number too so this is easy to test. */
function toMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (value && typeof value === "object") {
    const v = value as { toMillis?: () => number; toDate?: () => Date };
    if (typeof v.toMillis === "function") return v.toMillis();
    if (typeof v.toDate === "function") return v.toDate().getTime();
  }
  return null;
}

function isExpired(expireAt: unknown, now: Date): boolean {
  const ms = toMillis(expireAt);
  return ms != null && ms <= now.getTime();
}

export async function getItineraryById(
  id: string,
  now: Date = new Date()
): Promise<Itinerary | null> {
  if (!isItineraryId(id)) return null;

  const snap = await getFirestoreDb().collection(ITINERARIES).doc(id).get();
  if (!snap.exists) return null;

  const data = snap.data() ?? {};
  if (isExpired(data.expireAt, now)) return null;
  if (typeof data.payload !== "string") return null;

  try {
    return JSON.parse(data.payload) as Itinerary;
  } catch {
    return null;
  }
}

export async function getCachedItinerary(
  cacheKey: string,
  now: Date = new Date()
): Promise<Itinerary | null> {
  const snap = await getFirestoreDb().collection(CACHE).doc(cacheKey).get();
  if (!snap.exists) return null;

  const data = snap.data() ?? {};
  if (isExpired(data.expireAt, now)) return null;
  if (typeof data.itineraryId !== "string") return null;

  return getItineraryById(data.itineraryId, now);
}

export type SaveOptions = {
  /** When set, also register the result in the URL cache under this key. */
  cacheKey?: string;
  cacheTtlHours: number;
  now?: Date;
};

export async function saveItineraryServerSide(
  itinerary: Itinerary,
  options: SaveOptions
): Promise<void> {
  const db = getFirestoreDb();
  const now = options.now ?? new Date();

  // JSON string: Firestore rejects `undefined` and deeply nested shapes; a string is safe.
  await db
    .collection(ITINERARIES)
    .doc(itinerary.id)
    .set({
      payload: JSON.stringify(itinerary),
      createdAt: now.toISOString(),
      expireAt: new Date(now.getTime() + SHARE_LINK_TTL_DAYS * 24 * 3600 * 1000),
    });

  if (options.cacheKey) {
    await db
      .collection(CACHE)
      .doc(options.cacheKey)
      .set({
        itineraryId: itinerary.id,
        createdAt: now.toISOString(),
        expireAt: new Date(now.getTime() + options.cacheTtlHours * 3600 * 1000),
      });
  }
}
