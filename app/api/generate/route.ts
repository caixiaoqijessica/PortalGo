import { generateFromVideo } from "@/lib/generate-itinerary";
import { saveItinerary } from "@/lib/itinerary-store";
import type { StreamLine } from "@/lib/generation-progress";
import { normalizeVideoUrl } from "@/lib/url-utils";
import type { GenerationGoal } from "@/lib/types";

export const maxDuration = 300;

function encodeLine(line: StreamLine): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`);
}

export async function POST(request: Request) {
  const body = await request.json();
  const videoUrl = body?.videoUrl as string | undefined;

  if (!videoUrl || typeof videoUrl !== "string") {
    return new Response(
      JSON.stringify({ error: "videoUrl is required" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const normalizedUrl = normalizeVideoUrl(videoUrl);
  const rawGoal = body?.goal as string | undefined;
  const goal: GenerationGoal =
    rawGoal === "places" ? "places" : "itinerary";

  const stream = new ReadableStream({
    async start(controller) {
      const send = (line: StreamLine) => {
        controller.enqueue(encodeLine(line));
      };

      try {
        const itinerary = await generateFromVideo(
          normalizedUrl,
          goal,
          (event) => {
            send({ type: "progress", event });
          }
        );

        try {
          await saveItinerary(itinerary);
        } catch {
          // Supabase optional
        }

        send({ type: "progress", event: {
          step: "finalize",
          message: "Done!",
          progress: 100,
        }});
        send({ type: "complete", itinerary });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to generate itinerary";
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
