import { jsonResponse } from "@/lib/auth/guard";
import { guardTrips, refusalResponse, saveFailed } from "@/lib/trips/api";
import { removePlace } from "@/lib/trips/store";

type Context = { params: Promise<{ id: string; placeId: string }> };

/** DELETE /api/trips/:id/places/:placeId: take a wrong place off the trip, with its votes. Owners and editors. */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const { id, placeId } = await params;
  try {
    const outcome = await removePlace(guard.session.uid, id, placeId);
    return outcome.ok ? jsonResponse({ ok: true }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}
