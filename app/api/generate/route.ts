import { generateFromVideo } from "@/lib/generate-itinerary";
import { saveItinerary } from "@/lib/itinerary-store";
import type { StreamLine } from "@/lib/generation-progress";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import {
  isFirebaseConfigured,
  saveLeadEmail,
} from "@/lib/firebase-admin";
import { normalizeVideoUrl } from "@/lib/url-utils";

export const maxDuration = 300;

function encodeLine(line: StreamLine): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`);
}

export async function POST(request: Request) {
  const body = await request.json();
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

  const stream = new ReadableStream({
    async start(controller) {
      const send = (line: StreamLine) => {
        controller.enqueue(encodeLine(line));
      };

      try {
        await saveLeadEmail(email, { incrementGeneration: true });

        const itinerary = await generateFromVideo(
          normalizedUrl,
          "places",
          (event) => {
            send({ type: "progress", event });
          }
        );

        try {
          await saveItinerary(itinerary);
        } catch {
          // Supabase optional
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
        const message =
          err instanceof Error ? err.message : "Failed to extract places";
        send({ type: "error", message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache",
    },
  });
}
