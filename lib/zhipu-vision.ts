import { readFile } from "fs/promises";
import { parseJsonFromModel } from "./zhipu";
import { countApiCall } from "./observability/record";
import { fetchWithTimeout } from "./http";

/** Vision requests carry up to 20 frames, so allow more time than a text completion. */
const VISION_TIMEOUT_MS = 60_000;

const ZHIPU_API_URL =
  "https://open.bigmodel.cn/api/paas/v4/chat/completions";

export function getVisionModel(): string {
  return process.env.ZHIPU_VISION_MODEL?.trim() || "glm-4v";
}

const VISION_MODEL_FALLBACKS = [
  "glm-4v",
  "glm-4.6v",
  "glm-4.6v-flash",
  "glm-4v-plus",
];

function visionModelsToTry(): string[] {
  const primary = getVisionModel();
  return [primary, ...VISION_MODEL_FALLBACKS.filter((m) => m !== primary)];
}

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
List every venue, bar, restaurant, café, hotel, or landmark name visible as ON-SCREEN TEXT overlay.

Rules:
- Copy text exactly as shown on screen.
- Do NOT guess or invent names.
- Do NOT include hashtags, @usernames, "Follow for more", city-only phrases, or generic hooks.
- Skip duplicate names across frames.
- Return JSON only: { "lines": ["exact overlay text", ...] } in video order.
- If no place names appear on screen, return { "lines": [] }.`;

export async function extractOnScreenTextFromFrames(
  framePaths: string[],
  contextHint?: string
): Promise<string> {
  const apiKey = process.env.ZHIPU_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("ZHIPU_API_KEY is not configured.");
  }
  if (framePaths.length === 0) return "";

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

  for (const model of visionModelsToTry()) {
    try {
      countApiCall("zhipu_vision");
      const response = await fetchWithTimeout(
        ZHIPU_API_URL,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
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
        error?: { message?: string };
      };

      if (!response.ok) {
        const message =
          data.error?.message || `Vision API failed (${response.status})`;
        lastError = message;
        if (isRateLimitError(message)) {
          if (process.env.NODE_ENV === "development") {
            console.warn(`[vision] ${model} rate limited, trying fallback…`);
          }
          continue;
        }
        throw new Error(message);
      }

      const raw = data.choices?.[0]?.message?.content;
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
