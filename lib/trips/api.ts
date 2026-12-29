/**
 * Server-only. What every trips route (app/api/trips/**) does around the store, in one place so no
 * route can skip a step:
 *
 *   trips switched off     -> 404 (the routes don't exist)
 *   then the account checks of guardAccount: accounts off 404, cross-site write 403, no session
 *   401, unverified email 403 (a trip is personal data, like a saved list)
 *
 * plus reading a JSON body with a size cap, a per-account brake on writes that add rows, and the
 * HTTP status for each of the store's refusals. The store does the access control (lib/trips/store.ts).
 */
import { createHash } from "node:crypto";
import { guardAccount, jsonResponse, type GuardResult } from "../auth/guard";
import { FirestoreCounterStore } from "../guardrails/firestore-stores";
import { hourKey, secondsUntilNextHour, type CounterStore } from "../guardrails/limits";
import { tripsEnabled, tripWritesPerHour } from "./config";
import type { Refusal, TripErrorCode } from "./store";

/** Trip details, a rating: a few hundred bytes. */
export const SMALL_BODY_BYTES = 4 * 1024;
/** A batch of links: up to 30, each up to 2 KB, plus whatever else was pasted around them. */
export const LINKS_BODY_BYTES = 128 * 1024;

export async function guardTrips(request: Request, options: { mutating?: boolean } = {}): Promise<GuardResult> {
  if (!tripsEnabled()) return { ok: false, response: new Response("Not found", { status: 404 }) };
  return guardAccount(request, { ...options, verifiedOnly: true });
}

const STATUS: Record<TripErrorCode, number> = {
  BAD_REQUEST: 400,
  INVALID_NAME: 400,
  INVALID_DESTINATION: 400,
  INVALID_DATE: 400,
  INVALID_DAYS: 400,
  INVALID_PACE: 400,
  NO_LINKS: 400,
  TOO_MANY_LINKS: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  TRIP_LIMIT: 409,
  SOURCE_LIMIT: 409,
  INVITE_NOT_FOUND: 404,
  TRIP_FULL: 409,
};

export function refusalResponse(refusal: Refusal): Response {
  return jsonResponse({ error: refusal.message, code: refusal.code }, STATUS[refusal.code]);
}

export function loadFailed(): Response {
  return jsonResponse({ error: "We couldn't load your trips right now. Please try again.", code: "TRIPS_UNAVAILABLE" }, 503);
}

export function saveFailed(): Response {
  return jsonResponse({ error: "We couldn't save that right now. Please try again.", code: "SAVE_FAILED" }, 503);
}

export type BodyResult = { ok: true; value: Record<string, unknown> } | { ok: false; response: Response };

/** The request's JSON object, or the answer to give when it isn't one (or is too big to be one). */
export async function readJsonObject(request: Request, maxBytes: number): Promise<BodyResult> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return tooBig();
  const text = await request.text().catch(() => null);
  if (text !== null && Buffer.byteLength(text, "utf8") > maxBytes) return tooBig();
  let value: unknown = null;
  try {
    value = text ? JSON.parse(text) : null;
  } catch {
    value = null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, response: jsonResponse({ error: "Send a JSON object.", code: "BAD_REQUEST" }, 400) };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

function tooBig(): BodyResult {
  return { ok: false, response: jsonResponse({ error: "That request is too large.", code: "TOO_LARGE" }, 413) };
}

/**
 * Take one of the account's hourly writes that add rows (starting a trip, adding videos). Null when
 * allowed; otherwise the answer to give. If the counters can't be reached the write is refused:
 * once videos are processed, adding them will cost money.
 */
export async function reserveTripWrite(
  uid: string,
  now: Date = new Date(),
  store: CounterStore = new FirestoreCounterStore()
): Promise<Response | null> {
  // Hashed so any uid is a safe document id; not a secret (the uid is the account's own key).
  const who = createHash("sha256").update(uid).digest("hex").slice(0, 32);
  try {
    const outcome = await store.reserve([
      {
        key: `tripw_${hourKey(now)}_${who}`,
        limit: tripWritesPerHour(),
        expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000),
      },
    ]);
    if (outcome.ok) return null;
  } catch {
    return saveFailed();
  }
  return jsonResponse(
    { error: "You're making changes very quickly. Please try again in a little while.", code: "RATE_LIMITED" },
    429,
    { "Retry-After": String(secondsUntilNextHour(now)) }
  );
}
