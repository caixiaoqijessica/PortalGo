import type { GenerationGoal } from "./types";
import type { VideoContext } from "./video-context";
import { isUnknownLocation } from "./places-list-title";
import { PipelineError } from "./observability/error-codes";
import {
  isZhipuConfigured,
  parseJsonFromModel,
  zhipuChatCompletion,
} from "./zhipu";

export type ExtractedPlace = {
  name: string;
  /** The name Google Maps lists the place under, when the source uses a translation of it. For lookups only. */
  searchName?: string;
  confidence: number;
  whyVisit?: string;
  evidence?: string;
  order?: number;
};

export type ExtractedDay = {
  day: number;
  placeNames: string[];
};

export type ExtractionResult = {
  destination: string;
  country: string;
  title: string;
  places: ExtractedPlace[];
  days: ExtractedDay[];
  sourceText?: string;
};

const PLACEHOLDER_PATTERNS = [
  /^bar\s+[a-z]$/i,
  /^place\s+[a-z0-9]+$/i,
  /^location\s+\d+$/i,
  /^venue\s+[a-z]$/i,
  /^spot\s+\d+$/i,
  /^restaurant\s+[a-z]$/i,
  /^stop\s+\d+$/i,
  /^attraction\s+[a-z0-9]+$/i,
  /^unknown\s+place$/i,
  /^unnamed/i,
];

function buildSystemPrompt(goal: GenerationGoal): string {
  const itineraryRules =
    goal === "itinerary"
      ? `
- All places MUST be in the same country. Set "country" to that country.
- Group places into days only when you have enough named places; use video/caption order when possible.
- "days" placeNames must exactly match names in "places" array.
- Each day should have 2–4 places when possible.`
      : `
- "days" must be an empty array [].`;

  return `You are a strict travel place extractor. You ONLY extract real place names (venues, landmarks, or cities and regions the source recommends) that appear explicitly in the provided SOURCE TEXT.

Return ONLY valid JSON:
{
  "destination": "City or region",
  "country": "Country",
  "title": "Short trip title",
  "places": [
    {
      "name": "Exact real venue name from source text",
      "searchName": "",
      "confidence": 90,
      "whyVisit": "1-2 sentence highlight: why visit this place, grounded in source context",
      "evidence": "Exact quote or phrase from source text that names this place",
      "order": 1
    }
  ],
  "days": [
    { "day": 1, "placeNames": ["Exact Name One", "Exact Name Two"] }
  ]
}

CRITICAL RULES — NO HALLUCINATION:
- ONLY include places whose names (or unmistakable spelling) appear in the SOURCE TEXT.
- NEVER invent placeholder names like "Bar A", "Place 1", "Venue B", or generic labels.
- NEVER guess famous attractions unless they are explicitly named in the source text.
- If the source mentions "5 bars" but only names 3, return ONLY those 3 — do not invent the other 2.
- "searchName" is for looking the place up. Fill it ONLY when the source translates the name into a language that is neither English nor local to the place: then give the place's usual English name (e.g. name "Museu do Louvre", searchName "Louvre Museum"). Otherwise, or if unsure, use "".
- "evidence" must be a direct substring or close quote from the source proving the place name.
- "order" is 1-based position as listed in the source (caption order, numbered list, etc.).
- Set confidence 90+ only when the full name appears clearly; 70–89 for partial but clear mentions; below 70 omit the place.
- "whyVisit" is REQUIRED for every place: write a compelling 1–2 sentence highlight grounded in the SOURCE TEXT.
- Use caption hooks, hashtags, list titles, or on-screen context when the place has no explicit blurb (e.g. "Featured in the creator's hidden bars roundup").
- NEVER write only "a bar in Tokyo" or "Venue Name in City" — include a concrete hook (vibe, dish, view, why the creator picked it).
- Only infer from themes present in the source; do not invent specific dishes, awards, or facts not supported by the text.
- Cities, towns, islands and regions count as places ONLY when they are what the source recommends (e.g. "5 cities to visit": Tokyo, Kyoto, Osaka). Then return each one, and set "destination" to the country or region that contains them all, not to one of them.
- A city that only says where the venues are is the "destination", never a place.
- If no real place names exist in the source, return "places": [] and destination from hashtags/city hints only.
- If the city or region is unclear, set "destination" to "" (empty string). NEVER use the literal word "Unknown".
${itineraryRules}`;
}

function buildUserPrompt(context: VideoContext, goal: GenerationGoal): string {
  const lines = [
    `Mode: ${goal === "itinerary" ? "itinerary (same country)" : "places list only"}`,
    `Platform: ${context.platform}`,
    "",
    "=== SOURCE TEXT (extract places ONLY from this) ===",
    context.sourceText,
    "=== END SOURCE TEXT ===",
    "",
    "Extract every real place/venue name explicitly mentioned above. Return JSON only.",
  ];

  if (context.contentRichness === "minimal") {
    lines.push(
      "",
      "WARNING: Source text is very short. Return only places explicitly named — do not invent any."
    );
  }

  return lines.join("\n");
}

function isPlaceholderName(name: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(name.trim()));
}

/**
 * Lower-case, collapse whitespace and unify typographic quotes with straight ones. Phone keyboards
 * turn ' into ’ in captions, while the model usually answers with a straight apostrophe, so
 * "L’Ami Jean" in the source must match "L'Ami Jean" from the model.
 */
function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ´`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function nameAppearsInSource(name: string, sourceText: string): boolean {
  const normalizedName = normalizeForMatch(name);
  const normalizedSource = normalizeForMatch(sourceText);

  if (normalizedName.length < 2) return false;
  if (normalizedSource.includes(normalizedName)) return true;

  const tokens = normalizedName.split(/\s+/).filter((t) => t.length >= 3);
  if (tokens.length > 0) {
    const matched = tokens.filter((token) => normalizedSource.includes(token));
    if (tokens.length === 1 && matched.length === 1) return true;
    if (matched.length >= Math.ceil(tokens.length * 0.7)) return true;
  }

  return false;
}

function evidenceMatchesSource(
  evidence: string | undefined,
  sourceText: string
): boolean {
  if (!evidence?.trim()) return false;
  const normalizedEvidence = normalizeForMatch(evidence);
  const normalizedSource = normalizeForMatch(sourceText);
  if (normalizedEvidence.length < 3) return false;
  return normalizedSource.includes(normalizedEvidence);
}

function filterHallucinatedPlaces(
  places: ExtractedPlace[],
  sourceText: string
): ExtractedPlace[] {
  return places.filter((place) => {
    if (isPlaceholderName(place.name)) return false;

    // Keep a place only if its name is in the source, or the model quoted source text as proof.
    // A place with NO evidence is not "unchallenged": without a quote there is nothing to verify
    // it against, so it must stand on the name alone.
    const inSource = nameAppearsInSource(place.name, sourceText);
    const evidenceOk = evidenceMatchesSource(place.evidence, sourceText);

    if (!inSource && !evidenceOk) return false;
    if (place.confidence < 70) return false;

    return true;
  });
}

function sortByOrder(places: ExtractedPlace[]): ExtractedPlace[] {
  return [...places].sort((a, b) => {
    const orderA = a.order ?? 999;
    const orderB = b.order ?? 999;
    return orderA - orderB;
  });
}

function normalizeExtraction(
  raw: unknown,
  goal: GenerationGoal,
  sourceText: string
): ExtractionResult {
  const data = raw as Partial<ExtractionResult> & {
    places?: Partial<ExtractedPlace>[];
  };

  let places: ExtractedPlace[] = (Array.isArray(data.places) ? data.places : [])
    .map((p, index) => {
      const item = p as Partial<ExtractedPlace>;
      const name = String(item.name ?? "").trim();
      if (!name) return null;
      const place: ExtractedPlace = {
        name,
        confidence: Math.min(
          100,
          Math.max(0, Number(item.confidence) || 75)
        ),
        order: Number(item.order) || index + 1,
      };
      if (typeof item.searchName === "string" && item.searchName.trim()) {
        place.searchName = item.searchName.trim();
      }
      if (item.whyVisit?.trim()) place.whyVisit = item.whyVisit.trim();
      if (item.evidence?.trim()) place.evidence = item.evidence.trim();
      return place;
    })
    .filter((p): p is ExtractedPlace => p !== null);

  const candidateCount = places.length;
  places = sortByOrder(filterHallucinatedPlaces(places, sourceText));

  // Deduplicate by normalized name, keep first (lowest order)
  const seen = new Set<string>();
  places = places.filter((p) => {
    const key = normalizeForMatch(p.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (places.length === 0) {
    // Distinguish "the model found nothing" from "everything it found was filtered out".
    throw new PipelineError(
      "NO_PLACES_FOUND",
      "extract",
      `${candidateCount} candidate(s) from the model, 0 kept after hallucination filter`
    );
  }

  const rawDestination = String(data.destination ?? "").trim();
  const destination = isUnknownLocation(rawDestination) ? "" : rawDestination;
  const country = String(data.country ?? destination).trim() || destination;
  const rawTitle = String(data.title ?? "").trim();
  const title =
    rawTitle && !/unknown/i.test(rawTitle)
      ? rawTitle
      : destination
        ? `${destination} trip`
        : "Trip";

  let days: ExtractedDay[] = [];

  if (goal === "itinerary" && Array.isArray(data.days) && data.days.length > 0) {
    const validNames = new Set(places.map((p) => normalizeForMatch(p.name)));

    days = data.days
      .map((d) => {
        const item = d as Partial<ExtractedDay>;
        const day = Number(item.day);
        const placeNames = (Array.isArray(item.placeNames) ? item.placeNames : [])
          .map((n) => String(n).trim())
          .filter((n) => validNames.has(normalizeForMatch(n)));
        if (!day || placeNames.length === 0) return null;
        return { day, placeNames };
      })
      .filter((d): d is ExtractedDay => d !== null);
  }

  if (goal === "itinerary" && days.length === 0) {
    days = buildDefaultDays(places.map((p) => p.name));
  }

  return { destination, country, title, places, days, sourceText };
}

function buildDefaultDays(placeNames: string[]): ExtractedDay[] {
  if (placeNames.length <= 4) {
    return [{ day: 1, placeNames: [...placeNames] }];
  }

  const chunkSize = Math.max(2, Math.ceil(placeNames.length / 3));
  const days: ExtractedDay[] = [];

  for (let i = 0; i < placeNames.length; i += chunkSize) {
    days.push({
      day: days.length + 1,
      placeNames: placeNames.slice(i, i + chunkSize),
    });
  }

  return days.slice(0, 4);
}

export async function extractPlacesFromVideo(
  context: VideoContext,
  goal: GenerationGoal
): Promise<ExtractionResult> {
  if (!isZhipuConfigured()) {
    throw new PipelineError(
      "LLM_NOT_CONFIGURED",
      "extract",
      "No AI service is configured."
    );
  }

  // Say so, rather than telling the person their video has no text: we never saw it.
  if (context.unreadable) {
    throw new PipelineError("VIDEO_UNREADABLE", "extract", `platform=${context.platform}`);
  }

  if (context.contentRichness === "minimal" && !context.hasOnScreenText) {
    throw new PipelineError(
      "INSUFFICIENT_SOURCE_TEXT",
      "extract",
      `platform=${context.platform}, source text ${context.sourceText.trim().length} chars`
    );
  }

  const content = await zhipuChatCompletion(
    [
      { role: "system", content: buildSystemPrompt(goal) },
      { role: "user", content: buildUserPrompt(context, goal) },
    ],
    { temperature: 0.1, jsonMode: true }
  );

  let parsed: unknown;
  try {
    parsed = parseJsonFromModel(content);
  } catch (err) {
    throw new PipelineError(
      "LLM_BAD_JSON",
      "extract",
      err instanceof Error ? err.message : "unparseable model output",
      { cause: err }
    );
  }
  return normalizeExtraction(parsed, goal, context.sourceText);
}
