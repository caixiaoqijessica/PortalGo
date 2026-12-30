import type { VideoPlatform } from "./video-context";

const GENERIC_HOOK_PATTERNS = [
  /\b\d+\s+(hidden|best|top|must.?visit)\b/i,
  /\bfollow\s+@/i,
  /\bthings?\s+to\s+do\b/i,
  /\bplaces?\s+to\s+(visit|eat|go)\b/i,
  /\btravel\s+(tips|guide|hacks)\b/i,
];

/** Lines that look like named venues rather than generic hooks */
function countPlaceLikeLines(text: string): number {
  const lines = text
    .split(/\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && l.length <= 120);

  let count = 0;
  for (const line of lines) {
    if (line.startsWith("#") || line.startsWith("@")) continue;
    if (GENERIC_HOOK_PATTERNS.some((p) => p.test(line))) continue;
    if (/^\d+[\.\)]\s/.test(line)) {
      count++;
      continue;
    }
    if (/\([^)]{2,30}\)/.test(line) && line.length >= 6) {
      count++;
      continue;
    }
    const words = line.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && words.length <= 12 && !/^https?:\/\//.test(line)) {
      count++;
    }
  }
  return count;
}

/** Items of a list written in one paragraph: "1. Palace: … 2. Museum: …" or "Day 1 … Day 2 …". */
function countInlineItems(text: string): number {
  const numbered = text.match(/(?:^|\s)\d{1,2}[.)]\s+\p{L}/gu)?.length ?? 0;
  const days = text.match(/\bday\s+\d{1,2}\b/gi)?.length ?? 0;
  return Math.max(numbered, days);
}

/** Lines a YouTube creator uses to list places: "1.", "1️⃣", "📍" or a chapter time. */
function countListedItems(text: string): number {
  return text
    .split("\n")
    .filter((line) => /^\s*(?:\d{1,2}[.)]\s|\d\uFE0F?\u20E3|📍|📌|\(?\d{1,2}:\d{2}\b)/u.test(line)).length;
}

/** Longest YouTube video that is watched for on-screen text: Shorts, not vlogs. */
const MAX_YOUTUBE_SECONDS = 180;

export function needsVisionFallback(
  platform: VideoPlatform,
  caption?: string,
  lengthSeconds?: number
): boolean {
  const text = (caption ?? "").trim();

  if (platform === "youtube") {
    // Descriptions are full of ordinary lines (subscribe, music, links), so only a real list counts.
    if (!lengthSeconds || lengthSeconds > MAX_YOUTUBE_SECONDS) return false;
    return countListedItems(text) < 2 && countInlineItems(text) < 3;
  }
  if (platform !== "tiktok" && platform !== "instagram") return false;

  if (!text) return true;

  if (countPlaceLikeLines(text) >= 2) return false;
  if (countInlineItems(text) >= 3) return false;

  const isGenericOnly = GENERIC_HOOK_PATTERNS.some((p) => p.test(text));
  if (isGenericOnly && text.length < 200) return true;

  return countPlaceLikeLines(text) < 2;
}
