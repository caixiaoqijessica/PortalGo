import { after } from "next/server";
import { jsonResponse } from "@/lib/auth/guard";
import { bumpMetric } from "@/lib/metrics/counters";
import {
  guardTrips,
  LINKS_BODY_BYTES,
  readJsonObject,
  refusalResponse,
  reserveTripWrite,
  saveFailed,
} from "@/lib/trips/api";
import { addSources } from "@/lib/trips/store";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/trips/:id/sources { links: string | string[] }
 *
 * Add a batch of video links (up to 30; pasted text with links separated by spaces or new lines is
 * fine). Owners and editors. Each video joins the trip once, however it was pasted, and waits as
 * "queued" until the background runner processes it. Answers with what was added and what wasn't:
 * links already on the trip, links repeated in the batch, and text that isn't a supported video link.
 *
 * Processing will cost money, so the runner's arrival brings the monthly allowance and the daily
 * guardrails here (decision 0003). Until then nothing is processed.
 */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardTrips(request, { mutating: true });
  if (!guard.ok) return guard.response;

  const body = await readJsonObject(request, LINKS_BODY_BYTES);
  if (!body.ok) return body.response;
  const limited = await reserveTripWrite(guard.session.uid);
  if (limited) return limited;

  const { id } = await params;
  try {
    const outcome = await addSources(guard.session.uid, id, body.value.links);
    if (!outcome.ok) return refusalResponse(outcome);
    if (outcome.added.length > 0) after(() => bumpMetric("trip_videos_added").catch(() => undefined));
    const { added, alreadyAdded, repeated, invalid } = outcome;
    return jsonResponse({ added, alreadyAdded, repeated, invalid });
  } catch {
    return saveFailed();
  }
}
