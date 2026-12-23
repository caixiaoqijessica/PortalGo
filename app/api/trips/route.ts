import { after } from "next/server";
import { jsonResponse } from "@/lib/auth/guard";
import { bumpMetric } from "@/lib/metrics/counters";
import {
  guardTrips,
  loadFailed,
  readJsonObject,
  refusalResponse,
  reserveTripWrite,
  saveFailed,
  SMALL_BODY_BYTES,
} from "@/lib/trips/api";
import { createTrip, listTrips } from "@/lib/trips/store";

/** GET /api/trips: the trips the signed-in person is a member of, with their role, most recently changed first. */
export async function GET(request: Request) {
  const guard = await guardTrips(request);
  if (!guard.ok) return guard.response;

  try {
    return jsonResponse({ trips: await listTrips(guard.session.uid) });
  } catch {
    return loadFailed();
  }
}

/**
 * POST /api/trips { name, destination?, startDate?, dayCount?, pace? }
 *
 * Start a trip. The caller becomes its owner and only member. Answers 201 with the trip.
 */
export async function POST(request: Request) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const body = await readJsonObject(request, SMALL_BODY_BYTES);
  if (!body.ok) return body.response;
  const limited = await reserveTripWrite(guard.session.uid);
  if (limited) return limited;

  try {
    const outcome = await createTrip(guard.session.uid, body.value);
    if (!outcome.ok) return refusalResponse(outcome);
    after(() => bumpMetric("trip_created").catch(() => undefined));
    return jsonResponse({ trip: outcome.trip }, 201);
  } catch {
    return saveFailed();
  }
}
