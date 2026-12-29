import { after } from "next/server";
import { jsonResponse } from "@/lib/auth/guard";
import { bumpMetric } from "@/lib/metrics/counters";
import { guardTrips, loadFailed, refusalResponse, reserveTripWrite, saveFailed } from "@/lib/trips/api";
import { createInvite, deleteInvite, getInvite } from "@/lib/trips/store";

type Context = { params: Promise<{ id: string }> };

/** GET /api/trips/:id/invite: the trip's invite link token, or null when the link is off. Owner only. */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardTrips(request);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  try {
    const outcome = await getInvite(guard.session.uid, id);
    return outcome.ok ? jsonResponse({ token: outcome.token }) : refusalResponse(outcome);
  } catch {
    return loadFailed();
  }
}

/** POST /api/trips/:id/invite: turn the invite link on (a trip that has one keeps it). Owner only. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;
  const limited = await reserveTripWrite(guard.session.uid);
  if (limited) return limited;

  const { id } = await params;
  try {
    const outcome = await createInvite(guard.session.uid, id);
    if (!outcome.ok) return refusalResponse(outcome);
    after(() => bumpMetric("trip_invite_created").catch(() => undefined));
    return jsonResponse({ token: outcome.token });
  } catch {
    return saveFailed();
  }
}

/** DELETE /api/trips/:id/invite: turn the link off for good. People already on the trip stay. Owner only. */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  try {
    const outcome = await deleteInvite(guard.session.uid, id);
    return outcome.ok ? jsonResponse({ ok: true }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}
