/**
 * Trip imports: the limits and shapes shared by the workflow (workflows/import-trip-videos.ts), the
 * work of one video (lib/trips/import.ts) and the route. Pure: the workflow function runs in a
 * sandbox without Node modules, so nothing here may import one.
 */
import type { TripPlatform } from "./types";

/** Videos processed at once for one person, across all their trips and batches. */
export const MAX_IMPORTS_PER_PERSON = 3;
/** Videos processed at once from one platform, across everyone: TikTok and Instagram block bursts. */
export const MAX_IMPORTS_PER_PLATFORM = 2;

/** Waits before trying a video again after a failure that wasn't the video's fault. */
export const RETRY_DELAYS = ["1m", "5m"] as const;
/** While generation is paused, look again this often, and give up after this many looks (2 hours). */
export const PAUSE_DELAY = "5m";
export const MAX_PAUSE_CHECKS = 24;

/** What the route hands to the workflow. Kept in the run's log, so no uid, email or link. */
export type TripImportJob = {
  tripId: string;
  /** Pseudonymous id of whoever added the videos (lib/trips/import.ts importerKey). */
  person: string;
  sources: Array<{ id: string; platform: TripPlatform }>;
};

export type ImportTask = { tripId: string; sourceId: string; person: string };

/** What the workflow should do after trying a video. "stop": it is finished, for good or bad. */
export type ImportOutcome = { next: "stop" | "retry" | "pause" };
