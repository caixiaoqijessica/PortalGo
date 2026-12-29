import { after } from "next/server";
import { jsonResponse } from "@/lib/auth/guard";
import { bumpMetric } from "@/lib/metrics/counters";
import {
  guardTrips,
  readJsonObject,
  refusalResponse,
  reserveTripWrite,
  saveFailed,
  SMALL_BODY_BYTES,
} from "@/lib/trips/api";
import { joinTrip } from "@/lib/trips/store";

/**
 * POST /api/trips/join { token }: join the trip an invite link leads to, as an editor. Answers with the
 * trip's id, also when the caller is already on it. A link that was turned off is a 404.
 */
export async function POST(request: Request) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const body = await readJsonObject(request, SMALL_BODY_BYTES);
  if (!body.ok) return body.response;
  const limited = await reserveTripWrite(guard.session.uid);
  if (limited) return limited;

  try {
    const { token } = body.value;
    const outcome = await joinTrip(guard.session.uid, typeof token === "string" ? token : "");
    if (!outcome.ok) return refusalResponse(outcome);
    if (outcome.joined) after(() => bumpMetric("trip_joined").catch(() => undefined));
    return jsonResponse({ tripId: outcome.tripId, joined: outcome.joined });
  } catch {
    return saveFailed();
  }
}
