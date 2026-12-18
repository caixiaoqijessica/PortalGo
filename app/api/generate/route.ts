import { after } from "next/server";
import { generateFromVideo } from "@/lib/generate-itinerary";
import type { StreamLine } from "@/lib/generation-progress";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import { saveListsForUser } from "@/lib/accounts/store";
import { getSession, type Session } from "@/lib/auth/session";
import { isFirebaseConfigured, saveLeadEmail } from "@/lib/firebase-admin";
import { isDemoMode } from "@/lib/demo/mode";
import { isDemoVideoUrl } from "@/lib/mock-data";
import { safeVideoUrl } from "@/lib/url-utils";
import { detectPlatform } from "@/lib/video-context";
import type { Itinerary } from "@/lib/types";
import {
  getCachedItinerary,
  resultCacheKey,
  saveItineraryServerSide,
} from "@/lib/cache/result-store";
import { assignAll, type Assignments } from "@/lib/experiments/assign";
import { experimentsDisabledByEnv } from "@/lib/experiments/config";
import { getExperimentConfig } from "@/lib/experiments/store";
import { getGuardrailConfig } from "@/lib/guardrails/config";
import { clientIpFromHeaders } from "@/lib/guardrails/client-ip";
import { getGenerationState } from "@/lib/guardrails/flags";
import {
  FirestoreCounterStore,
  FirestoreExperimentStore,
  FirestoreFlagStore,
} from "@/lib/guardrails/firestore-stores";
import { reserveRun, type Reservation } from "@/lib/guardrails/limits";
import {
  PipelineError,
  describeCode,
  type ErrorCode,
} from "@/lib/observability/error-codes";
import { recordIssue } from "@/lib/observability/record";
import { runReference } from "@/lib/observability/run-ref";
import { persistRun } from "@/lib/observability/run-store";
import {
  RunTracker,
  hashEmail,
  hashIp,
  hashVisitor,
  runWithTracker,
} from "@/lib/observability/run-tracker";
import { isVisitorId } from "@/lib/visitor";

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

/** Count a generation against the user — only for people we know by email, and only on a result. */
async function countGeneration(tracker: RunTracker, email: string | null) {
  if (!email) return;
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

/**
 * Keep a copy of a finished list in the signed-in person's account. Best effort: a failed or refused
 * save must never turn a finished list into an error, so it is recorded as a degrading issue and the
 * answer is simply "not saved" (the list page then offers a Save button).
 */
async function saveToAccount(
  tracker: RunTracker,
  account: Session | null,
  itinerary: Itinerary
): Promise<boolean | undefined> {
  if (!account) return undefined; // anonymous: the field is left out entirely
  // Sample data is not the person's, except in demo mode where everything is sample data in memory.
  if (itinerary.isDemo && !isDemoMode()) return false;
  try {
    const result = await saveListsForUser(account, [itinerary]);
    // A full account is the person's situation, not a fault: no issue is recorded (it would count
    // against the run's health), the page just offers to make room.
    return result.rejectedFull.length === 0;
  } catch (err) {
    tracker.addIssue({
      stage: "finalize",
      code: "LIST_SAVE_FAILED",
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const videoUrl = body?.videoUrl as string | undefined;
  const rawEmail = body?.email as string | undefined;
  const rawVisitorId = body?.visitorId as string | undefined;

  if (!videoUrl || typeof videoUrl !== "string") {
    return jsonError("videoUrl is required", 400);
  }

  // The browser checks this too, but the browser can be bypassed. The server fetches this link and
  // hands it to yt-dlp, so only supported video sites get through, and from here on we use the
  // normalised form rather than the raw string.
  const normalizedUrl = safeVideoUrl(videoUrl);
  if (!normalizedUrl) {
    return jsonError(
      "That doesn't look like a video link — try a TikTok, Instagram Reel, or YouTube Shorts URL.",
      400
    );
  }

  // A signed-in person with a verified email is identified by their ACCOUNT, never by what the page
  // sends: the session's address replaces any typed one, so nobody can spend someone else's quota by
  // naming them. Unverified password accounts don't count: they use the typed-email path below.
  // The session is checked against the provider so a cancelled session stops working at once.
  const sessionIdentity = await getSession({ checkRevoked: true });
  const account =
    sessionIdentity && sessionIdentity.emailVerified && sessionIdentity.email ? sessionIdentity : null;

  // An email, when given, must be valid. Whether it may be OMITTED is decided below.
  const hasEmail = typeof rawEmail === "string" && rawEmail.trim() !== "";
  let email: string | null = null;
  if (account) {
    email = account.email;
  } else if (hasEmail) {
    email = normalizeEmail(rawEmail as string);
    if (!isValidEmail(email)) {
      return jsonError("Please enter a valid email address", 400);
    }
  }
  const visitorId = isVisitorId(rawVisitorId) ? rawVisitorId : null;

  if (!isFirebaseConfigured()) {
    return jsonError(
      "Email storage is not configured. Set Firebase env vars on the server.",
      503
    );
  }

  // Experiments. Assignment is computed here, never trusted from the client.
  const experimentsOff = experimentsDisabledByEnv();
  const experimentConfig = experimentsOff
    ? {}
    : await getExperimentConfig(new FirestoreExperimentStore());

  // The email-gate arm belongs to the visitor (browser), so it is available even when an email
  // is also given.
  // Signed-in people are in neither arm: the gate does not apply to them, so they must not dilute it.
  const gateAssignment = visitorId && !account
    ? assignAll(experimentConfig, hashVisitor(visitorId), {
        only: ["email_gate"],
        disabled: experimentsOff,
      }).email_gate
    : undefined;

  // No email is only allowed for a visitor the SERVER has put in the "email after result" arm.
  // Anyone else must give an email first, so the gate can't be bypassed by omitting the field.
  if (!email && (!visitorId || gateAssignment?.variant !== "treatment")) {
    return jsonError("email is required", 400);
  }

  const subject = email
    ? { hash: hashEmail(email), kind: "email" as const }
    : { hash: hashVisitor(visitorId as string), kind: "visitor" as const };

  const ip = clientIpFromHeaders(request.headers);

  // One tracker per run: timings, API call counts, issues and the final outcome.
  const tracker = new RunTracker({
    goal: GOAL,
    platform: detectPlatform(normalizedUrl),
    emailHash: email ? subject.hash : null,
    subjectHash: subject.hash,
    videoUrl: normalizedUrl,
  });

  // Server-side experiments are bucketed by whoever started the run (email, or visitor id when
  // anonymous); the email-gate arm by the visitor. Only RUNNING experiments are recorded.
  const assignments: Assignments = {
    ...assignAll(experimentConfig, subject.hash, {
      only: ["extraction_model", "vision_sampling"],
      disabled: experimentsOff,
    }),
    ...(gateAssignment ? { email_gate: gateAssignment } : {}),
  };
  tracker.setExperiments(assignments);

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
        ref: runReference(tracker.id),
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
    const savedToAccount = await saveToAccount(tracker, account, hit);
    tracker.setAttributes({
      cache_hit: true,
      itinerary_id: hit.id,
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
      {
        type: "complete",
        itinerary: hit,
        ...(savedToAccount !== undefined ? { savedToAccount } : {}),
      },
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
        subjectHash: subject.hash,
        subjectKind: subject.kind,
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

      // First thing on the wire: the run's reference, so an interrupted connection can still
      // show the user something to quote to support.
      send({ type: "started", ref: runReference(tracker.id) });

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
              tracker.setAttributes({ itinerary_id: itinerary.id });
            } catch (err) {
              recordIssue("finalize", "PERSIST_FAILED", err);
            }
          } else {
            // Mock/demo output cost nothing, so it doesn't use a quota slot.
            await reservation?.release();
          }

          await countGeneration(tracker, email);
          const savedToAccount = await saveToAccount(tracker, account, itinerary);

          send({
            type: "progress",
            event: { step: "finalize", message: "Done!", progress: 100 },
          });
          send({
            type: "complete",
            itinerary,
            ...(savedToAccount !== undefined ? { savedToAccount } : {}),
          });
        } catch (err) {
          const failure = tracker.fail(err);
          send({
            type: "error",
            message: failure.userMessage,
            code: failure.code,
            retryable: failure.retryable,
            ref: runReference(tracker.id),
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
