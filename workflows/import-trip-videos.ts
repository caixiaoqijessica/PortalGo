/**
 * The background runner for trip imports (decision 0003): one run per batch of links, one durable
 * step per video. If a server dies mid-video, only that video's step runs again.
 *
 * The workflow function only decides what runs when; the work is in lib/trips/import.ts. It runs in
 * a sandbox and is replayed from its log, so it must stay deterministic and use no Node modules.
 */
import { experimental_lock, sleep } from "workflow";
import { importTripVideo } from "@/lib/trips/import";
import {
  MAX_IMPORTS_PER_PERSON,
  MAX_IMPORTS_PER_PLATFORM,
  MAX_PAUSE_CHECKS,
  PAUSE_DELAY,
  RETRY_DELAYS,
  type ImportOutcome,
  type ImportTask,
  type TripImportJob,
} from "@/lib/trips/import-rules";
import { setImportStatus } from "@/lib/trips/store";

export async function importTripVideos(job: TripImportJob): Promise<void> {
  "use workflow";
  // Settled, not all: one video's trouble must not end the run for the others.
  await Promise.allSettled(job.sources.map((source) => importSource(job, source)));
}

async function importSource(job: TripImportJob, source: TripImportJob["sources"][number]): Promise<void> {
  const task: ImportTask = { tripId: job.tripId, sourceId: source.id, person: job.person };
  let retries = 0;
  let pauses = 0;
  try {
    for (;;) {
      const outcome = await withSlots(job.person, source.platform, () =>
        importVideoStep(task, {
          lastTry: retries >= RETRY_DELAYS.length,
          lastPause: pauses >= MAX_PAUSE_CHECKS,
        })
      );
      if (outcome.next === "stop") return;
      // Both waits happen without a slot, so other videos carry on.
      if (outcome.next === "pause") {
        pauses++;
        await sleep(PAUSE_DELAY);
      } else {
        await sleep(RETRY_DELAYS[Math.min(retries++, RETRY_DELAYS.length - 1)]);
      }
    }
  } catch {
    // The step itself kept failing (its server died, or the database was down).
    await giveUpStep(task);
  }
}

/**
 * Run `work` holding one of the person's slots and one of the platform's. Always in that order, so
 * nobody can deadlock and one person never fills a platform's queue. The person's slot can wait long
 * for the platform's, hence its long lease; both are freed when the run ends, however it ends.
 */
async function withSlots(
  person: string,
  platform: string,
  work: () => Promise<ImportOutcome>
): Promise<ImportOutcome> {
  const mine = await experimental_lock(`trip-import:person:${person}`, {
    concurrency: MAX_IMPORTS_PER_PERSON,
    lease: "1d",
  });
  try {
    const theirs = await experimental_lock(`trip-import:platform:${platform}`, {
      concurrency: MAX_IMPORTS_PER_PLATFORM,
      lease: "1h",
    });
    try {
      return await work();
    } finally {
      await theirs.release();
    }
  } finally {
    await mine.release();
  }
}

async function importVideoStep(
  task: ImportTask,
  last: { lastTry: boolean; lastPause: boolean }
): Promise<ImportOutcome> {
  "use step";
  return importTripVideo(task, last);
}
// Expected failures come back as outcomes; this covers crashes, and each repeat may cost money.
importVideoStep.maxRetries = 1;

async function giveUpStep(task: ImportTask): Promise<void> {
  "use step";
  await setImportStatus(task.tripId, task.sourceId, { status: "failed", errorCode: "INTERNAL_ERROR" });
}
