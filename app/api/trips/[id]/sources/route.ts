import { after } from "next/server";
import { start } from "workflow/api";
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
import { importerKey } from "@/lib/trips/import";
import { addSources, setImportStatus } from "@/lib/trips/store";
import { importTripVideos } from "@/workflows/import-trip-videos";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/trips/:id/sources { links: string | string[] }
 *
 * Add a batch of video links (up to 30; pasted text with links separated by spaces or new lines is
 * fine). Owners and editors. Each video joins the trip once, however it was pasted, and waits as
 * "queued" until the background runner (workflows/import-trip-videos.ts), started here, processes it.
 * Adding a video whose import failed tries it again. Answers with what was added, what is being
 * retried and what wasn't added: links already on the trip, links repeated in the batch, and text
 * that isn't a supported video link.
 *
 * The runner checks the kill switch, the monthly allowance and the daily budget for each video,
 * because they can change while a batch waits.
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
    const { added, retried, alreadyAdded, repeated, invalid } = outcome;
    const queued = [...added, ...retried];
    if (queued.length > 0) {
      try {
        await start(importTripVideos, [
          {
            tripId: id,
            person: importerKey(guard.session.uid),
            sources: queued.map((source) => ({ id: source.id, platform: source.platform })),
          },
        ]);
      } catch (err) {
        console.error(
          JSON.stringify({ event: "trip_import_start_failed", error: err instanceof Error ? err.name : "unknown" })
        );
        // Nothing will process them: say so on each video, so adding the links again retries them.
        await Promise.all(
          queued.map((s) => setImportStatus(id, s.id, { status: "failed", errorCode: "INTERNAL_ERROR" }))
        );
        return saveFailed();
      }
    }
    if (added.length > 0) after(() => bumpMetric("trip_videos_added").catch(() => undefined));
    return jsonResponse({ added, retried, alreadyAdded, repeated, invalid });
  } catch {
    return saveFailed();
  }
}
