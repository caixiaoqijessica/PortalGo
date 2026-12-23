import { jsonResponse } from "@/lib/auth/guard";
import { guardTrips, readJsonObject, refusalResponse, saveFailed, SMALL_BODY_BYTES } from "@/lib/trips/api";
import { setRating } from "@/lib/trips/store";

type Context = { params: Promise<{ id: string; placeId: string }> };

/**
 * PUT /api/trips/:id/places/:placeId/rating { rating: "want" | "maybe" | "skip" | null }
 *
 * The caller's own rating of a place on the trip; null clears it (unrated counts as "maybe").
 * Owners and editors. Each member has one rating per place, and only ever changes their own.
 */
export async function PUT(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const body = await readJsonObject(request, SMALL_BODY_BYTES);
  if (!body.ok) return body.response;
  if (!("rating" in body.value)) {
    return jsonResponse({ error: "Send a rating: want, maybe or skip, or null to clear it.", code: "BAD_REQUEST" }, 400);
  }

  const { id, placeId } = await params;
  try {
    const outcome = await setRating(guard.session.uid, id, placeId, body.value.rating);
    return outcome.ok ? jsonResponse({ rating: outcome.rating }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}
