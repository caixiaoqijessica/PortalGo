import { jsonResponse } from "@/lib/auth/guard";
import { guardTrips, refusalResponse, saveFailed } from "@/lib/trips/api";
import { removeMember } from "@/lib/trips/store";
import { memberKey } from "@/lib/trips/view";

type Context = { params: Promise<{ id: string; key: string }> };

/**
 * DELETE /api/trips/:id/members/:key: take a person off the trip, with their votes. `key` is the
 * member's key from the trip, or "me" to leave. Owners remove anyone but themselves (which also turns
 * the invite link off); everyone else can only leave.
 */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const { id, key } = await params;
  const { uid } = guard.session;
  try {
    const outcome = await removeMember(uid, id, (member) =>
      key === "me" ? member === uid : memberKey(id, member) === key
    );
    return outcome.ok ? jsonResponse({ ok: true }) : refusalResponse(outcome);
  } catch {
    return saveFailed();
  }
}
