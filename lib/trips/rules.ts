/**
 * Trips: limits, who may do what, and input checks. Pure and client-safe, so a page can check as
 * the person types and the server checks again (the browser's word is never taken).
 */
import { hasHiddenChars } from "../accounts/display-name";
import { canonicalizeVideoUrl } from "../cache/url-key";
import { detectVideoPlatform, safeVideoUrl } from "../url-utils";
import type { PlaceRating, TripFields, TripPace, TripPlatform, TripRole } from "./types";

export const TRIP_NAME_MAX = 80;
export const DESTINATION_MAX = 80;
export const MAX_TRIP_DAYS = 30;
/** Trips one account may own. Generous; it stops runaway scripts, not travellers. */
export const MAX_TRIPS_PER_ACCOUNT = 50;
/** Links in one "Add videos" step. Each becomes one background job. */
export const MAX_LINKS_PER_ADD = 30;
/** Video links on one trip, over all its "Add videos" steps. */
export const MAX_SOURCES_PER_TRIP = 200;

/** People on one trip, its owner included. */
export const MAX_MEMBERS_PER_TRIP = 20;

export const PACES: readonly TripPace[] = ["relaxed", "normal", "packed"];
export const RATINGS: readonly PlaceRating[] = ["want", "maybe", "skip"];
export const ROLES: readonly TripRole[] = ["owner", "editor", "viewer"];

/**
 * - view: open the trip and see everything in it;
 * - rate: give places want / maybe / skip;
 * - edit: add videos and places, change the details, plan the itinerary;
 * - manage: delete the trip, invite people and remove them.
 */
export type TripAction = "view" | "rate" | "edit" | "manage";

const ALLOWED: Record<TripRole, readonly TripAction[]> = {
  owner: ["view", "rate", "edit", "manage"],
  editor: ["view", "rate", "edit"],
  viewer: ["view"],
};

export function can(role: TripRole, action: TripAction): boolean {
  return ALLOWED[role]?.includes(action) === true;
}

export function isRole(value: unknown): value is TripRole {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isRating(value: unknown): value is PlaceRating {
  return typeof value === "string" && (RATINGS as readonly string[]).includes(value);
}

export function isPace(value: unknown): value is TripPace {
  return typeof value === "string" && (PACES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// Trip details

export type TripFieldCode = "INVALID_NAME" | "INVALID_DESTINATION" | "INVALID_DATE" | "INVALID_DAYS" | "INVALID_PACE";

export type FieldsCheck =
  | { ok: true; value: Partial<TripFields> }
  | { ok: false; code: TripFieldCode; message: string };

/** Characters as Postgres counts them (`char_length`), not UTF-16 units. */
const length = (value: string) => [...value].length;

function cleanText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/** YYYY-MM-DD for a real calendar day between 2000 and 2100. */
export function isTripDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < 2000 || y > 2100) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * Check trip details. With `partial`, only the fields present are checked and returned (an update);
 * without it, a name is required and the rest get their defaults (a new trip).
 */
export function checkTripFields(input: Record<string, unknown>, { partial }: { partial: boolean }): FieldsCheck {
  const value: Partial<TripFields> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined;

  if (has("name") || !partial) {
    const raw = input.name;
    const name = typeof raw === "string" ? cleanText(raw) : "";
    if (!name || length(name) > TRIP_NAME_MAX || hasHiddenChars(name)) {
      return { ok: false, code: "INVALID_NAME", message: `Give the trip a name of up to ${TRIP_NAME_MAX} characters.` };
    }
    value.name = name;
  }

  if (has("destination")) {
    const raw = input.destination;
    if (raw === null || (typeof raw === "string" && raw.trim() === "")) {
      value.destination = null;
    } else {
      const destination = typeof raw === "string" ? cleanText(raw) : "";
      if (!destination || length(destination) > DESTINATION_MAX || hasHiddenChars(destination)) {
        return { ok: false, code: "INVALID_DESTINATION", message: `Keep the destination to ${DESTINATION_MAX} characters.` };
      }
      value.destination = destination;
    }
  } else if (!partial) {
    value.destination = null;
  }

  if (has("startDate")) {
    const raw = input.startDate;
    if (raw === null || raw === "") value.startDate = null;
    else if (isTripDate(raw)) value.startDate = raw;
    else return { ok: false, code: "INVALID_DATE", message: "Pick a start date, or leave it empty." };
  } else if (!partial) {
    value.startDate = null;
  }

  if (has("dayCount")) {
    const raw = input.dayCount;
    if (raw === null) value.dayCount = null;
    else if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= MAX_TRIP_DAYS) value.dayCount = raw;
    else return { ok: false, code: "INVALID_DAYS", message: `A trip runs for 1 to ${MAX_TRIP_DAYS} days.` };
  } else if (!partial) {
    value.dayCount = null;
  }

  if (has("pace")) {
    if (!isPace(input.pace)) return { ok: false, code: "INVALID_PACE", message: "Choose a relaxed, normal or packed pace." };
    value.pace = input.pace;
  } else if (!partial) {
    value.pace = "normal";
  }

  return { ok: true, value };
}

// ---------------------------------------------------------------------------------------------
// Video links

export type CheckedLink = { url: string; videoKey: string; platform: TripPlatform };

export type LinksCheck =
  | {
      ok: true;
      /** Links to add, in the order given, each video once. */
      links: CheckedLink[];
      /** What was given but isn't a TikTok, Instagram or YouTube video link (trimmed, shortened). */
      invalid: string[];
      /** Links that repeat a video already in this batch. */
      repeated: string[];
    }
  | { ok: false; code: "NO_LINKS" | "TOO_MANY_LINKS"; message: string };

const SHOWN_MAX = 200;

/**
 * Check a batch of pasted links: an array of strings, or one string with links separated by
 * spaces or new lines. Each must be a video link on a supported site; the same video pasted twice
 * (in any form: short link, tracking parameters) counts once.
 */
export function checkLinks(input: unknown): LinksCheck {
  const pieces = (Array.isArray(input) ? input : [input])
    .flatMap((item) => (typeof item === "string" ? item.split(/\s+/) : []))
    .map((s) => s.trim())
    .filter(Boolean);
  if (pieces.length === 0) {
    return { ok: false, code: "NO_LINKS", message: "Paste at least one TikTok, Instagram or YouTube link." };
  }
  if (pieces.length > MAX_LINKS_PER_ADD) {
    return { ok: false, code: "TOO_MANY_LINKS", message: `Add up to ${MAX_LINKS_PER_ADD} links at a time.` };
  }

  const links: CheckedLink[] = [];
  const invalid: string[] = [];
  const repeated: string[] = [];
  const seen = new Set<string>();
  for (const piece of pieces) {
    const url = safeVideoUrl(piece);
    const platform = url ? detectVideoPlatform(url) : "unknown";
    if (!url || platform === "unknown") {
      invalid.push(piece.slice(0, SHOWN_MAX));
      continue;
    }
    const videoKey = canonicalizeVideoUrl(url);
    if (seen.has(videoKey)) {
      repeated.push(url);
      continue;
    }
    seen.add(videoKey);
    links.push({ url, videoKey, platform });
  }
  return { ok: true, links, invalid, repeated };
}
