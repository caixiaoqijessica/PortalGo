import { readFile } from "fs/promises";
import { parseJsonFromModel } from "./zhipu";
import { countApiCall, recordIssue } from "./observability/record";
import { fetchWithTimeout } from "./http";
import { aiProvider, type AiProvider } from "./ai-provider";

/** Requests sent at the same time when a video needs several. */
const PARALLEL_REQUESTS = 3;

/** Vision requests carry up to 20 frames, so allow more time than a text completion. */
const VISION_TIMEOUT_MS = 60_000;

function isRateLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("访问量过大") ||
    lower.includes("rate") ||
    lower.includes("429") ||
    lower.includes("too many")
  );
}

type VisionContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

async function frameToDataUrl(framePath: string): Promise<string> {
  const buffer = await readFile(framePath);
  const base64 = buffer.toString("base64");
  return `data:image/jpeg;base64,${base64}`;
}

function dedupeLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length < 2) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }

  return result;
}

const OVERLAY_PROMPT = `These are consecutive frames from a short travel video (e.g. TikTok).
List every place the video presents, as named in the TEXT THE CREATOR ADDED on top of the video: venues, bars, restaurants, cafés, hotels, landmarks, and also cities, towns, islands or regions when those are what it recommends (e.g. "5 cities to visit").

Rules:
- Copy text exactly as shown on screen.
- Do NOT guess or invent names.
- Do NOT include hashtags, @usernames, "Follow for more", or generic hooks and titles (e.g. "5 cities you must visit in Japan").
- Leave out emojis.
- Ignore shop signs, billboards and adverts that are part of the scene. Use a sign only if the creator added no text at all and it names the place being shown.
- Skip duplicate names across frames.
- Return JSON only: { "lines": ["exact overlay text", ...] } in video order.
- If no place names appear on screen, return { "lines": [] }.`;

export async function extractOnScreenTextFromFrames(
  framePaths: string[],
  contextHint?: string
): Promise<string> {
  const provider = aiProvider();
  if (!provider) {
    throw new Error("No AI service is configured.");
  }

  const batches: string[][] = [];
  for (let i = 0; i < framePaths.length; i += provider.maxImages) {
    batches.push(framePaths.slice(i, i + provider.maxImages));
  }

  const texts: string[] = [];
  const failures: unknown[] = [];
  for (let i = 0; i < batches.length; i += PARALLEL_REQUESTS) {
    const settled = await Promise.allSettled(
      batches.slice(i, i + PARALLEL_REQUESTS).map((batch) => readFrames(provider, batch, contextHint))
    );
    for (const result of settled) {
      if (result.status === "fulfilled") texts.push(result.value);
      else failures.push(result.reason);
    }
    // Everything refused so far: the rest would be too.
    if (texts.length === 0 && failures.length > 0) throw failures[0];
  }
  // Part of the video could not be read: keep what the rest showed.
  if (failures.length > 0) recordIssue("vision", "VISION_FAILED", failures[0]);

  return dedupeLines(texts.join("\n").split("\n")).join("\n");
}

/** One request: the text shown in these frames, one name per line. */
async function readFrames(
  provider: AiProvider,
  framePaths: string[],
  contextHint?: string
): Promise<string> {
  const content: VisionContentPart[] = [
    {
      type: "text",
      text: contextHint?.trim()
        ? `${OVERLAY_PROMPT}\n\nVideo context (for disambiguation only): ${contextHint.trim()}`
        : OVERLAY_PROMPT,
    },
  ];

  for (const framePath of framePaths) {
    content.push({
      type: "image_url",
      image_url: { url: await frameToDataUrl(framePath) },
    });
  }

  let lastError = "Vision API failed";

  for (const model of provider.visionModels) {
    try {
      countApiCall("zhipu_vision");
      const response = await fetchWithTimeout(
        provider.chatUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content }],
            temperature: 0.1,
            response_format: { type: "json_object" },
          }),
        },
        // No retry here: the loop already falls back across vision models on rate limits.
        { timeoutMs: VISION_TIMEOUT_MS, stage: "vision" }
      );

      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
        error?: { message?: string } | string;
      };

      if (!response.ok) {
        const message =
          (typeof data.error === "string" ? data.error : data.error?.message) || `Vision API failed (${response.status})`;
        lastError = message;
        if (isRateLimitError(message)) {
          if (process.env.NODE_ENV === "development") {
            console.warn(`[vision] ${model} rate limited, trying fallback…`);
          }
          continue;
        }
        throw new Error(message);
      }

      const raw = data.choices?.[0]?.message?.content?.replace(/^\s*<think>[\s\S]*?<\/think>/, "");
      if (!raw?.trim()) return "";

      try {
        const parsed = parseJsonFromModel(raw) as { lines?: unknown };
        const lines = Array.isArray(parsed.lines)
          ? parsed.lines.map((l) => String(l).trim()).filter(Boolean)
          : [];
        return dedupeLines(lines).join("\n");
      } catch {
        return raw.trim();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastError = message;
      if (isRateLimitError(message)) continue;
      throw err instanceof Error ? err : new Error(message);
    }
  }

  throw new Error(lastError);
}
