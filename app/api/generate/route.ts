import { after } from "next/server";
import { generateFromVideo } from "@/lib/generate-itinerary";
import { saveItinerary } from "@/lib/itinerary-store";
import type { StreamLine } from "@/lib/generation-progress";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import {
  isFirebaseConfigured,
  saveLeadEmail,
} from "@/lib/firebase-admin";
import { normalizeVideoUrl } from "@/lib/url-utils";
import { detectPlatform } from "@/lib/video-context";
import { PipelineError } from "@/lib/observability/error-codes";
import { recordIssue } from "@/lib/observability/record";
import { persistRun } from "@/lib/observability/run-store";
import {
  RunTracker,
  hashEmail,
  runWithTracker,
} from "@/lib/observability/run-tracker";

export const maxDuration = 300;

function encodeLine(line: StreamLine): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`);
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const videoUrl = body?.videoUrl as string | undefined;
  const rawEmail = body?.email as string | undefined;

  if (!videoUrl || typeof videoUrl !== "string") {
    return new Response(
      JSON.stringify({ error: "videoUrl is required" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  if (!rawEmail || typeof rawEmail !== "string") {
    return new Response(
      JSON.stringify({ error: "email is required" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return new Response(
      JSON.stringify({ error: "Please enter a valid email address" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  if (!isFirebaseConfigured()) {
    return new Response(
      JSON.stringify({
        error:
          "Email storage is not configured. Set Firebase env vars on the server.",
      }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  }

  const normalizedUrl = normalizeVideoUrl(videoUrl);

  // One tracker per run: timings, API call counts, issues and the final outcome.
  const tracker = new RunTracker({
    goal: "places",
    platform: detectPlatform(normalizedUrl),
    emailHash: hashEmail(email),
    videoUrl: normalizedUrl,
  });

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
          try {
            await saveLeadEmail(email, { incrementGeneration: true });
          } catch (err) {
            throw new PipelineError(
              "LEAD_STORE_FAILED",
              "caption",
              err instanceof Error ? err.message : "lead save failed",
              { cause: err }
            );
          }

          const itinerary = await generateFromVideo(
            normalizedUrl,
            "places",
            (event) => {
              tracker.noteStage(event.step);
              send({ type: "progress", event });
            }
          );

          try {
            await saveItinerary(itinerary);
          } catch (err) {
            // Optional store: the user still gets their result, but we want to know.
            recordIssue("finalize", "PERSIST_FAILED", err);
          }

          send({
            type: "progress",
            event: {
              step: "finalize",
              message: "Done!",
              progress: 100,
            },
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
