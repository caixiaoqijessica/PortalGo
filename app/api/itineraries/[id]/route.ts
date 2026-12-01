import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { getItineraryById, isItineraryId } from "@/lib/cache/result-store";

/**
 * GET /api/itineraries/:id — fetch a saved list by its (unguessable) id so share links work
 * across devices. Lists contain only public data: no email, no account information.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  if (!isItineraryId(id) || !isFirebaseConfigured()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const itinerary = await getItineraryById(id);
    if (!itinerary) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json(itinerary, {
      headers: { "Cache-Control": "private, max-age=60" },
    });
  } catch {
    return Response.json({ error: "Temporarily unavailable" }, { status: 503 });
  }
}
