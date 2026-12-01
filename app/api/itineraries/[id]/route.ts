import { after } from "next/server";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { getItineraryById, isItineraryId } from "@/lib/cache/result-store";
import { bumpMetric } from "@/lib/metrics/counters";

/**
 * GET /api/itineraries/:id — fetch a saved list by its (unguessable) id so share links work
 * across devices. Lists contain only public data: no email, no account information.
 *
 * The browser only calls this when the list is NOT already in its own storage, so every
 * successful hit is a list opened somewhere other than where it was made (another device, a
 * shared link, or cleared storage). We count those: it is the evidence for whether people need
 * their lists to follow them, i.e. whether accounts are worth building (docs/decisions/0001).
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

    // Counting must never slow down or break the response.
    after(() => bumpMetric("list_remote_open").catch(() => undefined));

    return Response.json(itinerary, {
      headers: { "Cache-Control": "private, max-age=60" },
    });
  } catch {
    return Response.json({ error: "Temporarily unavailable" }, { status: 503 });
  }
}
