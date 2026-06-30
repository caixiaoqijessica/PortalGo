import type { GenerationProgressEvent, StreamLine } from "./generation-progress";
import type { GenerationGoal, Itinerary } from "./types";

export type StreamGenerateResult =
  | { ok: true; itinerary: Itinerary }
  | { ok: false; message: string };

export async function streamGenerate(
  videoUrl: string,
  goal: GenerationGoal,
  onProgress: (event: GenerationProgressEvent) => void
): Promise<StreamGenerateResult> {
  const response = await fetch("/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videoUrl, goal }),
  });

  if (!response.body) {
    try {
      const data = (await response.json()) as { error?: string };
      return { ok: false, message: data.error ?? "Generation failed" };
    } catch {
      return { ok: false, message: "Generation failed" };
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let itinerary: Itinerary | null = null;
  let errorMessage: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: StreamLine;
      try {
        parsed = JSON.parse(line) as StreamLine;
      } catch {
        continue;
      }

      if (parsed.type === "progress") {
        onProgress(parsed.event);
      } else if (parsed.type === "complete") {
        itinerary = parsed.itinerary;
      } else if (parsed.type === "error") {
        errorMessage = parsed.message;
      }
    }
  }

  if (errorMessage) {
    return { ok: false, message: errorMessage };
  }

  if (!itinerary) {
    return { ok: false, message: "Generation finished without a result" };
  }

  return { ok: true, itinerary };
}
