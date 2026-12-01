import { after } from "next/server";
import { generateFromVideo } from "@/lib/generate-itinerary";
import type { StreamLine } from "@/lib/generation-progress";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import { isFirebaseConfigured, saveLeadEmail } from "@/lib/firebase-admin";
import { isDemoVideoUrl } from "@/lib/mock-data";
import { normalizeVideoUrl } from "@/lib/url-utils";
import { detectPlatform } from "@/lib/video-context";
import type { Itinerary } from "@/lib/types";
import {
  getCachedItinerary,
  resultCacheKey,
  saveItineraryServerSide,
} from "@/lib/cache/result-store";
import { getGuardrailConfig } from "@/lib/guardrails/config";
import { getGenerationState } from "@/lib/guardrails/flags";
import {
  FirestoreCounterStore,
  FirestoreFlagStore,
} from "@/lib/guardrails/firestore-stores";
import { reserveRun, type Reservation } from "@/lib/guardrails/limits";
import {
  PipelineError,
  describeCode,
  type ErrorCode,
} from "@/lib/observability/error-codes";
import { recordIssue } from "@/lib/observability/record";
import { persistRun } from "@/lib/observability/run-store";
import {
  RunTracker,
  hashEmail,
  hashIp,
  runWithTracker,
} from "@/lib/observability/run-tracker";

export const maxDuration = 300;

const GOAL = "places" as const;

/** HTTP status for requests refused before the pipeline starts. */
const REFUSAL_STATUS: Partial<Record<ErrorCode, number>> = {
  RATE_LIMITED: 429,
  DAILY_QUOTA_EXCEEDED: 429,
  CAPACITY_REACHED: 503,
  GENERATION_PAUSED: 503,
  GUARDRAIL_CHECK_FAILED: 503,
};

function encodeLine(line: StreamLine): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`);
}

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Client IP as seen by the platform's proxy (Vercel overwrites x-forwarded-for).
 * Only trust this behind a proxy you control; elsewhere a client can spoof the header.
 */
function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || null;
}

/** Count a generation against the user — only called when they actually got a result. */
async function countGeneration(tracker: RunTracker, email: string) {
  try {
    await saveLeadEmail(email, { incrementGeneration: true });
  } catch (err) {
    tracker.addIssue({
      stage: "finalize",
      code: "LEAD_STORE_FAILED",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const videoUrl = body?.videoUrl as string | undefined;
  const rawEmail = body?.email as string | undefined;

  if (!videoUrl || typeof videoUrl !== "string") {
    return jsonError("videoUrl is required", 400);
  }
  if (!rawEmail || typeof rawEmail !== "string") {
    return jsonError("email is required", 400);
  }

  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return jsonError("Please enter a valid email address", 400);
  }

  if (!isFirebaseConfigured()) {
    return jsonError(
      "Email storage is not configured. Set Firebase env vars on the server.",
      503
    );
  }

  const normalizedUrl = normalizeVideoUrl(videoUrl);
  const ip = clientIp(request);

  // One tracker per run: timings, API call counts, issues and the final outcome.
  const tracker = new RunTracker({
    goal: GOAL,
    platform: detectPlatform(normalizedUrl),
    emailHash: hashEmail(email),
    videoUrl: normalizedUrl,
  });

  /** Refuse before doing any work: record the run, answer with a proper HTTP status. */
  const refuse = (
    code: ErrorCode,
    options?: { retryAfterSec?: number; detail?: string }
  ): Response => {
    const failure = tracker.fail(new PipelineError(code, null, options?.detail));
    after(() => persistRun(tracker.finish()));

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    };
    if (options?.retryAfterSec) {
      headers["Retry-After"] = String(options.retryAfterSec);
    }
    return new Response(
      JSON.stringify({
        error: failure.userMessage,
        code,
        retryable: failure.retryable,
      }),
      { status: REFUSAL_STATUS[code] ?? 503, headers }
    );
  };

  const cfg = getGuardrailConfig();

  // 1) Kill switch: env (hard) or the console flag.
  const state = await getGenerationState(new FirestoreFlagStore(), cfg);
  if (!state.enabled) {
    return refuse("GENERATION_PAUSED", { detail: `source=${state.source}` });
  }

  // 2) Result cache: the same video again costs nothing and uses no quota.
  const isDemoUrl = isDemoVideoUrl(normalizedUrl);
  const cacheKey = resultCacheKey(normalizedUrl, GOAL);
  let cached: Itinerary | null = null;
  if (!isDemoUrl) {
    try {
      cached = await getCachedItinerary(cacheKey);
    } catch (err) {
      // A cache miss is always safe; just make the failure visible.
      tracker.addIssue({
        stage: "finalize",
        code: "CACHE_UNAVAILABLE",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (cached) {
    const hit = cached;
    tracker.setAttributes({
      cache_hit: true,
      places_extracted: hit.places.length,
      places_geocoded: hit.places.filter((p) => p.lat != null).length,
    });
    after(async () => {
      await countGeneration(tracker, email);
      await persistRun(tracker.finish());
    });
    const lines: StreamLine[] = [
      {
        type: "progress",
        event: {
          step: "finalize",
          message: "Loaded a saved result for this video",
          progress: 100,
        },
      },
      { type: "complete", itinerary: hit },
    ];
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const line of lines) controller.enqueue(encodeLine(line));
          controller.close();
        },
      }),
      {
        headers: {
          "Content-Type": "application/x-ndjson",
          "Cache-Control": "no-cache",
        },
      }
    );
  }

  // 3) Quota, per-IP rate limit and global budget. Demo links are free. Fails closed:
  //    if the counters can't be checked, we don't start paid work.
  let reservation: Reservation | null = null;
  if (!isDemoUrl) {
    try {
      const result = await reserveRun(new FirestoreCounterStore(), cfg, {
        emailHash: hashEmail(email),
        ipHash: ip ? hashIp(ip) : null,
      });
      if (!result.ok) {
        return refuse(result.code, { retryAfterSec: result.retryAfterSec });
      }
      reservation = result.reservation;
    } catch (err) {
      return refuse("GUARDRAIL_CHECK_FAILED", {
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Keep the serverless invocation alive until the run record has been written,
  // even though the response stream closes earlier.
  let markPersisted!: () => void;
  const persisted = new Promise<void>((resolve) => {
    markPersisted = resolve;
  });
  after(() => persisted);

  const stream = new ReadableStream({
    async start(controller) {
      const send = (line: StreamLine) => {
        try {
          controller.enqueue(encodeLine(line));
        } catch {
          // Client disconnected; keep running so the run is still recorded accurately.
        }
      };

      await runWithTracker(tracker, async () => {
        try {
          const itinerary = await generateFromVideo(
            normalizedUrl,
            GOAL,
            (event) => {
              tracker.noteStage(event.step);
              send({ type: "progress", event });
            }
          );

          if (tracker.mode === "live") {
            // Save for share links; cache only clean successes so a degraded result isn't
            // pinned for days.
            const cacheable = tracker.currentStatus() === "success";
            try {
              await saveItineraryServerSide(itinerary, {
                cacheKey: cacheable ? cacheKey : undefined,
                cacheTtlHours: cfg.cacheTtlHours,
              });
            } catch (err) {
              recordIssue("finalize", "PERSIST_FAILED", err);
            }
          } else {
            // Mock/demo output cost nothing, so it doesn't use a quota slot.
            await reservation?.release();
          }

          await countGeneration(tracker, email);

          send({
            type: "progress",
            event: { step: "finalize", message: "Done!", progress: 100 },
          });
          send({ type: "complete", itinerary });
        } catch (err) {
          const failure = tracker.fail(err);
          send({
            type: "error",
            message: failure.userMessage,
            code: failure.code,
            retryable: failure.retryable,
          });
          // A failure that wasn't the user's doing shouldn't cost them a daily run. Only
          // failures caused by the video itself (nothing to read, no places) keep the slot.
          if (!describeCode(failure.code).blamesInput) {
            await reservation?.release();
          }
        } finally {
          // The user gets their result without waiting on logging.
          try {
            controller.close();
          } catch {
            // Already closed or cancelled by the client.
          }
          await persistRun(tracker.finish());
          markPersisted();
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache",
    },
  });
}
