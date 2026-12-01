import { isZhipuConfigured, zhipuChatCompletion } from "./zhipu";
import { recordIssue } from "./observability/record";

const GENERIC_TYPE_WORDS =
  /\b(bar|restaurant|cafe|café|night club|nightclub|place|venue|spot|shop|store|museum|park|hotel)\b/i;

/** True when whyVisit is a type-only or name-in-city stub, not a real highlight. */
export function isGenericWhyVisit(
  text: string,
  placeName?: string,
  destination?: string
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length < 20) return true;

  const lower = trimmed.toLowerCase();
  const nameLower = placeName?.toLowerCase().trim() ?? "";

  if (destination) {
    const destLower = destination.toLowerCase();
    if (lower === `${nameLower} in ${destLower}`) return true;
    if (/^.+\s+—\s+\w[\w\s]*\s+in\s+/.test(trimmed) && trimmed.length < 80) {
      return true;
    }
  }

  if (nameLower && lower.startsWith(nameLower)) {
    const rest = trimmed.slice(placeName!.length).trim();
    if (/^—?\s*(a\s+)?\w[\w\s]{0,20}\s+in\s+/i.test(rest)) return true;
  }

  if (
    GENERIC_TYPE_WORDS.test(trimmed) &&
    !/\b(for|because|known|famous|best|hidden|must|vibe|view|signature|special)\b/i.test(
      trimmed
    ) &&
    trimmed.length < 60
  ) {
    return true;
  }

  return false;
}

export function pickBestWhyVisit(
  candidates: (string | undefined)[],
  placeName?: string,
  destination?: string
): string | undefined {
  for (const c of candidates) {
    const t = c?.trim();
    if (t && !isGenericWhyVisit(t, placeName, destination)) return t;
  }
  return undefined;
}

export async function generatePlaceHighlight(
  name: string,
  sourceText: string,
  destination: string,
  evidence?: string
): Promise<string | undefined> {
  if (!isZhipuConfigured() || !sourceText.trim()) return undefined;

  const contextBlock = evidence?.trim()
    ? `Evidence from source:\n${evidence.trim()}\n\nFull source:\n${sourceText.slice(0, 4000)}`
    : sourceText.slice(0, 4000);

  try {
    const raw = await zhipuChatCompletion(
      [
        {
          role: "system",
          content: `You write one compelling sentence (max 35 words) explaining why a traveler should visit a place.
Rules:
- Ground every claim in the SOURCE TEXT only — do not invent dishes, views, or awards not mentioned.
- If the source is a numbered list or roundup, explain why the creator included this spot using caption/hashtag/on-screen context.
- Never say only "a bar in ${destination}" or repeat the venue type without a hook.
- Return plain text only, no JSON, no quotes.`,
        },
        {
          role: "user",
          content: `Place: ${name}\nDestination: ${destination}\n\n${contextBlock}`,
        },
      ],
      { jsonMode: false, temperature: 0.4, stage: "enrich" }
    );

    const highlight = raw.trim().replace(/^["']|["']$/g, "");
    if (!highlight || isGenericWhyVisit(highlight, name, destination)) {
      return undefined;
    }
    return highlight;
  } catch (err) {
    recordIssue("enrich", "HIGHLIGHT_FAILED", err);
    return undefined;
  }
}
