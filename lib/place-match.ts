/** Is what Google found the place the video named? Pure functions. */
import { distanceMeters, normalizePlaceName } from "./trips/merge";

type LatLng = { lat: number; lng: number };
export type MatchCandidate = {
  displayName?: { text?: string };
  types?: string[];
  primaryType?: string;
  location?: { latitude?: number; longitude?: number };
};

/** Businesses that carry a sight's name without being it: its office, or an agency selling tours there. */
const SERVICE_TYPES = new Set(["corporate_office", "travel_agency", "tour_agency", "tourist_information_center"]);

/** Words too common to show that two names mean the same place. */
const COMMON_WORDS = new Set(
  ("the and of de la le du des di da do el in at on park island islands palace museum national cafe coffee bar restaurant " +
    "market night temple shrine tower village library beach garden gardens street road rail station city hotel shop store " +
    "mall center centre bridge river lake mountain old new").split(" ")
);

const LATIN = /\p{Script=Latin}/u;

/** Shares a telling word. Names in different scripts can't be compared, so they get the benefit of the doubt. */
export function nameFits(asked: string, found: string | undefined, destination = ""): boolean {
  if (!found || LATIN.test(asked) !== LATIN.test(found)) return true;
  const a = normalizePlaceName(asked);
  const b = normalizePlaceName(found);
  if (a === b) return true;
  const place = new Set(normalizePlaceName(destination).split(" "));
  const askedWords = a.split(" ").filter((w) => !COMMON_WORDS.has(w) && !place.has(w));
  // "The Coffee Shop": nothing telling to compare.
  if (!askedWords.length) return true;
  const joined = b.replace(/ /g, "");
  const words = b.split(" ");
  return askedWords.some((w) => (w.length >= 4 ? joined.includes(w) : words.includes(w))) || joined.includes(a.replace(/ /g, ""));
}

export function isRightPlace(asked: string, place: MatchCandidate, destination?: string): boolean {
  const found = place.displayName?.text;
  if (isService(place) && normalizePlaceName(found ?? "") !== normalizePlaceName(asked)) return false;
  return nameFits(asked, found, destination);
}

/** Judged by the main type, or by the first of them when Google gives no main one. */
export function isService(place: MatchCandidate): boolean {
  return SERVICE_TYPES.has(place.primaryType ?? place.types?.[0] ?? "");
}

/** A day trip can be a few hours away; the same name on another continent is another place. */
const MAX_DISTANCE_M = 300_000;

export function isWithinReach(place: MatchCandidate, near: LatLng): boolean {
  const { latitude, longitude } = place.location ?? {};
  if (latitude == null || longitude == null) return false;
  return distanceMeters({ lat: latitude, lng: longitude }, near) <= MAX_DISTANCE_M;
}
