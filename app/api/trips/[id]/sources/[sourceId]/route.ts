import { jsonResponse } from "@/lib/auth/guard";
import { guardTrips, refusalResponse, saveFailed } from "@/lib/trips/api";
import { removeSource } from "@/lib/trips/store";

type Context = { params: Promise<{ id: string; sourceId: string }> };

/**
 * DELETE /api/trips/:id/sources/:sourceId: take a video off the trip, with the places (and their
 * votes) that no other video of the trip mentions. Owners and editors.
 */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const { id, sourceId } = await params;
  try {
    const outcome = await removeSource(guard.session.uid, id, sourceId);
    return outcome.ok ? jsonResponse({ ok: true, places: outcome.places }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}
