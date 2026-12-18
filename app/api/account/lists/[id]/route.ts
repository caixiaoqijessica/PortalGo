import { deleteSavedList, getSavedList } from "@/lib/accounts/store";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";
import { isItineraryId } from "@/lib/cache/result-store";

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = { error: "That list isn't in your account.", code: "NOT_FOUND" };

/** GET /api/account/lists/:id: one saved list. The lookup is keyed by the session's uid, never a client value. */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isItineraryId(id)) return jsonResponse(NOT_FOUND, 404);

  try {
    const itinerary = await getSavedList(guard.session.uid, id);
    return itinerary ? jsonResponse(itinerary) : jsonResponse(NOT_FOUND, 404);
  } catch {
    return jsonResponse({ error: "We couldn't load that list right now.", code: "LISTS_UNAVAILABLE" }, 503);
  }
}

/**
 * DELETE /api/account/lists/:id: remove a list from the account. Its share link (`/s/…`) stops working;
 * the list's own 30-day link (`/places/…`), which anyone who made the list has, is untouched.
 */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isItineraryId(id)) return jsonResponse(NOT_FOUND, 404);

  try {
    const removed = await deleteSavedList(guard.session.uid, id);
    return removed ? jsonResponse({ ok: true }) : jsonResponse(NOT_FOUND, 404);
  } catch {
    return jsonResponse({ error: "We couldn't remove that list right now. Please try again.", code: "DELETE_FAILED" }, 503);
  }
}
