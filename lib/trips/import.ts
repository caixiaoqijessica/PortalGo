/**
 * Server-only. Imports ONE queued video into its trip: the work of a step of the background runner
 * (workflows/import-trip-videos.ts). Same pipeline, guardrails, result cache and run log as
 * /api/generate, but nobody is waiting: the result goes into the trip and the outcome onto the
 * video's row, where the trip page can read it.
 *
 * It may run more than once for a video (a retry, or a step whose server died), so it starts from
 * the stored row and stops if the video is already finished or was deleted. No access check: only
 * the runner may call it, with ids the route took from the store.
 */
import { createHash } from "node:crypto";
import { getCachedItinerary, resultCacheKey, saveItineraryServerSide } from "../cache/result-store";
import { generateFromVideo } from "../generate-itinerary";
import { getGuardrailConfig } from "../guardrails/config";
import { FirestoreCounterStore, FirestoreFlagStore } from "../guardrails/firestore-stores";
import { getGenerationState } from "../guardrails/flags";
import { reserveTripVideo, type Reservation } from "../guardrails/limits";
import { describeCode, PipelineError } from "../observability/error-codes";
import { recordIssue } from "../observability/record";
import { persistRun } from "../observability/run-store";
import { RunTracker, runWithTracker } from "../observability/run-tracker";
import type { Itinerary } from "../types";
import { tripVideosPerMonth } from "./config";
import type { ImportOutcome, ImportTask } from "./import-rules";
import type { FoundPlace } from "./merge";
import { loadImport, savePlacesFromSource, setImportStatus } from "./store";

/** The result cache is shared with /api/generate, which asks for a list of places. */
const GOAL = "places" as const;

const STOP: ImportOutcome = { next: "stop" };

/** Who pays for an import, for counters and locks: the account's uid, hashed. */
export function importerKey(uid: string): string {
  return createHash("sha256").update(uid).digest("hex").slice(0, 32);
}

function foundPlaces(itinerary: Itinerary): FoundPlace[] {
  return itinerary.places.map((place) => ({
    name: place.name,
    lat: place.lat ?? null,
    lng: place.lng ?? null,
    googlePlaceId: place.details?.googlePlaceId ?? null,
    details: place.details ? { ...place.details } : {},
  }));
}

export async function importTripVideo(
  task: ImportTask,
  last: { lastTry: boolean; lastPause: boolean }
): Promise<ImportOutcome> {
  const { tripId, sourceId } = task;
  const source = await loadImport(tripId, sourceId);
  if (!source || source.status === "done" || source.status === "failed") return STOP;

  const cfg = getGuardrailConfig();
  const state = await getGenerationState(new FirestoreFlagStore(), cfg);
  if (!state.enabled) {
    if (!last.lastPause) return { next: "pause" };
    await setImportStatus(tripId, sourceId, { status: "failed", errorCode: "GENERATION_PAUSED" });
    return STOP;
  }

  // No subject: a batch of 20 videos is one visit, and must not look like a person coming back 20
  // times in the repeat-use numbers (docs/decisions/0001-user-accounts.md).
  const tracker = new RunTracker({ goal: "trip_import", platform: source.platform, videoUrl: source.url });

  return runWithTracker(tracker, async () => {
    let reservation: Reservation | null = null;
    try {
      const cacheKey = resultCacheKey(source.url, GOAL);
      let itinerary: Itinerary | null = null;
      try {
        itinerary = await getCachedItinerary(cacheKey);
      } catch (err) {
        recordIssue("finalize", "CACHE_UNAVAILABLE", err);
      }

      if (itinerary) {
        tracker.setAttributes({ cache_hit: true });
      } else {
        // Fails closed: if the counters can't be checked, no paid work starts.
        let reserved;
        try {
          reserved = await reserveTripVideo(new FirestoreCounterStore(), cfg, {
            person: task.person,
            monthlyLimit: tripVideosPerMonth(),
          });
        } catch (err) {
          throw new PipelineError("GUARDRAIL_CHECK_FAILED", null, err instanceof Error ? err.message : String(err));
        }
        if (!reserved.ok) throw new PipelineError(reserved.code, null);
        reservation = reserved.reservation;

        if (!(await setImportStatus(tripId, sourceId, { status: "processing", runId: tracker.id }))) {
          await reservation.release(); // Deleted meanwhile.
          return STOP;
        }
        itinerary = await generateFromVideo(source.url, GOAL, (event) => tracker.noteStage(event.step));

        if (tracker.mode === "live") {
          try {
            await saveItineraryServerSide(itinerary, {
              // Only clean successes are reused, as in /api/generate.
              cacheKey: tracker.currentStatus() === "success" ? cacheKey : undefined,
              cacheTtlHours: cfg.cacheTtlHours,
            });
          } catch (err) {
            recordIssue("finalize", "PERSIST_FAILED", err);
          }
        } else {
          await reservation.release(); // Sample data cost nothing.
          reservation = null;
        }
      }

      tracker.setAttributes({
        itinerary_id: itinerary.id,
        places_extracted: itinerary.places.length,
        places_geocoded: itinerary.places.filter((p) => p.lat != null).length,
      });
      await savePlacesFromSource(tripId, sourceId, foundPlaces(itinerary));
      return STOP;
    } catch (err) {
      const failure = tracker.fail(err);
      const { blamesInput, severity } = describeCode(failure.code);
      if (!blamesInput) await reservation?.release().catch(() => undefined);
      // A used-up allowance or budget won't come back in minutes; the person can add the link again later.
      const retry = failure.retryable && severity !== "reject" && !last.lastTry;
      await setImportStatus(
        tripId,
        sourceId,
        retry ? { status: "queued" } : { status: "failed", errorCode: failure.code }
      );
      return retry ? { next: "retry" } : STOP;
    } finally {
      await persistRun(tracker.finish());
    }
  });
}
