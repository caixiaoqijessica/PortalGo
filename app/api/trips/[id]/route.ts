import { jsonResponse } from "@/lib/auth/guard";
import {
  guardTrips,
  loadFailed,
  readJsonObject,
  refusalResponse,
  saveFailed,
  SMALL_BODY_BYTES,
} from "@/lib/trips/api";
import { deleteTrip, TRIP_NOT_FOUND, updateTrip } from "@/lib/trips/store";
import { openTrip } from "@/lib/trips/view";

type Context = { params: Promise<{ id: string }> };

/**
 * GET /api/trips/:id: the trip with its videos (and how each is getting on), its places, who is
 * on it and how everyone voted. Members only; anyone else gets the same 404 as for a trip that doesn't exist.
 * Pages poll this while videos are processing.
 */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardTrips(request);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  try {
    const trip = await openTrip(guard.session.uid, id);
    return trip ? jsonResponse({ trip }) : refusalResponse(TRIP_NOT_FOUND);
  } catch {
    return loadFailed();
  }
}

/**
 * PATCH /api/trips/:id { name?, destination?, startDate?, dayCount?, pace? }
 *
 * Change the trip's details. Owners and editors. Omitted fields stay as they are; null clears an
 * optional one.
 */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const body = await readJsonObject(request, SMALL_BODY_BYTES);
  if (!body.ok) return body.response;

  const { id } = await params;
  try {
    const outcome = await updateTrip(guard.session.uid, id, body.value);
    return outcome.ok ? jsonResponse({ trip: outcome.trip }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}

/** DELETE /api/trips/:id: delete the trip and everything in it, for every member. Owner only. */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  try {
    const outcome = await deleteTrip(guard.session.uid, id);
    return outcome.ok ? jsonResponse({ ok: true }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}
