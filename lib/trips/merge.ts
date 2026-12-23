/**
 * Trips: merging the places found in a trip's videos into one list (decision 0003). Pure and
 * client-safe; lib/trips/store.ts reads and writes the rows.
 *
 * A place found in a video is the same as one already on the trip when:
 *
 *   - both have a Google place id: the ids are equal. Two different ids are never merged, whatever
 *     the names say (two branches of one café are two places);
 *   - otherwise, both have coordinates: they are within MERGE_RADIUS_M of each other and their
 *     names match;
 *   - otherwise (one has no coordinates): their names are equal once normalised.
 *
 * Names match when they are equal once case, accents, punctuation and spacing are ignored, or when
 * the shorter one (at least two words) appears whole in the longer ("Time Out Market" and "Time
 * Out Market Lisboa"). When in doubt the place is kept separate: a duplicate on the list is a small
 * nuisance, while a wrong merge hides a place the person saw in a video.
 *
 * Merging is idempotent: saving the same video's places again changes nothing.
 */

/** How close two places without Google ids must be to count as one. */
export const MERGE_RADIUS_M = 150;
/** Places kept from one video. The pipeline finds far fewer; this bounds a runaway extraction. */
export const MAX_PLACES_PER_VIDEO = 50;
/** The database's limit on a place name (trip_places.name). */
export const PLACE_NAME_MAX = 200;
const PLACE_ID_MAX = 300;

/** A place found in one video, as the pipeline returns it. */
export type FoundPlace = {
  name: string;
  lat?: number | null;
  lng?: number | null;
  googlePlaceId?: string | null;
  details?: Record<string, unknown> | null;
};

/** A place already on the trip. */
export type TripPlaceState = {
  id: string;
  name: string;
  googlePlaceId: string | null;
  lat: number | null;
  lng: number | null;
  details: Record<string, unknown>;
  sourceIds: string[];
};

/** A place's stored values, without its id. */
export type PlaceValues = Omit<TripPlaceState, "id">;

export type MergePlan = {
  /** Places to add to the trip, each already listing the video. */
  inserts: PlaceValues[];
  /** Places on the trip that the video also mentions: their new values, by id. Unchanged places are left out. */
  updates: Array<{ id: string; values: PlaceValues }>;
  /** How many of the trip's places the video mentions, after merging. */
  placesInVideo: number;
};

// ---------------------------------------------------------------------------------------------
// Matching

/** Lower case, no accents or punctuation, single spaces: "Pastéis  de Belém!" -> "pasteis de belem". */
export function normalizePlaceName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Great-circle distance in metres (haversine). */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Equal once normalised, or the shorter (two words or more) appears whole in the longer. */
export function namesMatch(a: string, b: string): boolean {
  const x = normalizePlaceName(a);
  const y = normalizePlaceName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.split(" ").length < 2) return false;
  return ` ${long} `.includes(` ${short} `);
}

type Located = { lat: number | null; lng: number | null };

function coords(p: Located): { lat: number; lng: number } | null {
  return p.lat === null || p.lng === null ? null : { lat: p.lat, lng: p.lng };
}

/** Are these two the same place? See the rules at the top of this file. */
export function samePlace(
  a: Pick<TripPlaceState, "name" | "googlePlaceId" | "lat" | "lng">,
  b: Pick<TripPlaceState, "name" | "googlePlaceId" | "lat" | "lng">
): boolean {
  if (a.googlePlaceId && b.googlePlaceId) return a.googlePlaceId === b.googlePlaceId;
  const ca = coords(a);
  const cb = coords(b);
  if (ca && cb) return distanceMeters(ca, cb) <= MERGE_RADIUS_M && namesMatch(a.name, b.name);
  const na = normalizePlaceName(a.name);
  return na !== "" && na === normalizePlaceName(b.name);
}

// ---------------------------------------------------------------------------------------------
// Cleaning what the pipeline found

function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  return Array.from(collapsed).slice(0, PLACE_NAME_MAX).join("").trim();
}

function cleanCoords(lat: unknown, lng: unknown): Located {
  const ok =
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180;
  return ok ? { lat, lng } : { lat: null, lng: null };
}

function cleanPlaceId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return id && id.length <= PLACE_ID_MAX ? id : null;
}

function cleanDetails(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
}

/** A found place in stored form, or null when it has no usable name. */
function clean(found: FoundPlace): Omit<PlaceValues, "sourceIds"> | null {
  const name = cleanName(found.name);
  if (!name) return null;
  const details = cleanDetails(found.details);
  return {
    name,
    ...cleanCoords(found.lat, found.lng),
    googlePlaceId: cleanPlaceId(found.googlePlaceId ?? details.googlePlaceId),
    details,
  };
}

// ---------------------------------------------------------------------------------------------
// Planning

function sameValues(a: PlaceValues, b: PlaceValues): boolean {
  return (
    a.googlePlaceId === b.googlePlaceId &&
    a.lat === b.lat &&
    a.lng === b.lng &&
    a.sourceIds.length === b.sourceIds.length &&
    a.sourceIds.every((id, i) => id === b.sourceIds[i]) &&
    JSON.stringify(a.details) === JSON.stringify(b.details)
  );
}

/** Fold a found place into one on the trip: what the trip has wins; gaps are filled from the video. */
function absorb(into: PlaceValues, found: Omit<PlaceValues, "sourceIds">, sourceId: string): PlaceValues {
  const located = into.lat !== null && into.lng !== null;
  // Keep the trip's keys in their order and add only missing ones, so "nothing new" compares equal.
  const details = { ...into.details };
  for (const [key, value] of Object.entries(found.details)) {
    if (!(key in details)) details[key] = value;
  }
  return {
    name: into.name,
    googlePlaceId: into.googlePlaceId ?? found.googlePlaceId,
    lat: located ? into.lat : found.lat,
    lng: located ? into.lng : found.lng,
    details,
    sourceIds: into.sourceIds.includes(sourceId) ? into.sourceIds : [...into.sourceIds, sourceId],
  };
}

/**
 * Work out how one video's places change the trip's list. Nothing is written here: the store
 * applies the plan, and plans again from fresh rows if another write got there first.
 */
export function planMerge(existing: TripPlaceState[], found: FoundPlace[], sourceId: string): MergePlan {
  type Slot = { id: string | null; before: PlaceValues | null; now: PlaceValues };
  const slots: Slot[] = existing.map((p) => {
    const { id, ...values } = p;
    return { id, before: values, now: { ...values, sourceIds: [...values.sourceIds] } };
  });
  const mentioned = new Set<Slot>();

  for (const raw of found.slice(0, MAX_PLACES_PER_VIDEO)) {
    const place = clean(raw);
    if (!place) continue;
    // An id match wins over a name-and-distance match, so a place never takes an id another place has.
    const match =
      (place.googlePlaceId ? slots.find((s) => s.now.googlePlaceId === place.googlePlaceId) : undefined) ??
      slots.find((s) => samePlace(s.now, place));
    if (match) {
      match.now = absorb(match.now, place, sourceId);
      mentioned.add(match);
    } else {
      const slot: Slot = { id: null, before: null, now: { ...place, sourceIds: [sourceId] } };
      slots.push(slot);
      mentioned.add(slot);
    }
  }

  const inserts: PlaceValues[] = [];
  const updates: MergePlan["updates"] = [];
  for (const slot of slots) {
    if (slot.id === null) inserts.push(slot.now);
    else if (slot.before && !sameValues(slot.before, slot.now)) updates.push({ id: slot.id, values: slot.now });
  }
  return { inserts, updates, placesInVideo: mentioned.size };
}
