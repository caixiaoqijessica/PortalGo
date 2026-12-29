import { v4 as uuidv4 } from "uuid";
import type { ExtractionResult } from "./extract-places";
import { geocodePlaceName } from "./geocode-place";
import { fetchGooglePlaceDetails, isGenericWhyVisit } from "./google-places-enrich";
import { generatePlaceHighlight } from "./place-highlight";
import { enrichPlaces } from "./place-details";
import {
  formatPlacesListTitle,
  geocodeDestination,
} from "./places-list-title";
import type { DayPlan, GenerationGoal, Itinerary, Place, PlaceDetails } from "./types";
import type { ProgressReporter } from "./generation-progress";
import {
  recordIssue,
  setRunAttributes,
  timeRemainingMs,
  timeStage,
} from "./observability/record";

/** Below this much time left, stop geocoding/enriching and return the remaining names as-is. */
const PLACE_MIN_REMAINING_MS = 25_000;

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}

function findPlaceIdByName(places: Place[], name: string): string | null {
  const lower = name.toLowerCase().trim();
  const match = places.find((p) => p.name.toLowerCase().trim() === lower);
  return match?.id ?? null;
}

async function resolveWhyVisit(
  extracted: ExtractionResult["places"][number],
  destination: string,
  sourceText: string | undefined,
  details: PlaceDetails | undefined,
  onProgress?: ProgressReporter
): Promise<PlaceDetails | undefined> {
  const current = details?.whyVisit;
  if (current && !isGenericWhyVisit(current, extracted.name, destination)) {
    return details;
  }

  const fromExtract =
    extracted.whyVisit &&
    !isGenericWhyVisit(extracted.whyVisit, extracted.name, destination)
      ? extracted.whyVisit
      : undefined;

  if (fromExtract) {
    return {
      ...(details ?? {}),
      whyVisit: fromExtract,
      summarySource: "video",
    };
  }

  if (!sourceText?.trim()) return details;

  onProgress?.({
    step: "enrich",
    message: `Writing highlight for ${extracted.name}…`,
    progress: 88,
    detail: "From video context",
  });

  const highlight = await timeStage("enrich", () =>
    generatePlaceHighlight(
      extracted.name,
      sourceText,
      destination,
      extracted.evidence
    )
  );

  if (!highlight) return details;
  return {
    ...(details ?? {}),
    whyVisit: highlight,
    summarySource: "glm",
  };
}

async function buildPlaces(
  extraction: ExtractionResult,
  destination: string | undefined,
  onProgress?: ProgressReporter
): Promise<Place[]> {
  const places: Place[] = [];
  let geocodedCount = 0;
  let enrichedCount = 0;
  let outOfTime = false;
  const total = extraction.places.length;
  const sourceText = extraction.sourceText;
  const destLabel = destination ?? "";

  for (let i = 0; i < extraction.places.length; i++) {
    const extracted = extraction.places[i];
    const id = `glm-${slugify(extracted.name)}-${i}`;

    if (timeRemainingMs() < PLACE_MIN_REMAINING_MS) {
      // Out of time budget: keep the name (and the video's own blurb) so the user still gets
      // the list, but skip the map and details lookups.
      if (!outOfTime) {
        outOfTime = true;
        recordIssue(
          "geocode",
          "DEADLINE_EXCEEDED",
          `stopped looking up places at ${i + 1} of ${total}`
        );
      }
      places.push({
        id,
        name: extracted.name,
        confidence: extracted.confidence,
        ...(extracted.whyVisit
          ? { details: { whyVisit: extracted.whyVisit } }
          : {}),
      });
      continue;
    }

    onProgress?.({
      step: "geocode",
      message: `Locating ${extracted.name}…`,
      progress: 72 + Math.round((8 * (i + 1)) / Math.max(total, 1)),
      detail: `${i + 1} of ${total}`,
      subProgress: { current: i + 1, total },
    });

    // The list keeps the creator's name; Google finds a translated one better by its usual name.
    const lookupName = extracted.searchName ?? extracted.name;
    let coords = await timeStage("geocode", () =>
      geocodePlaceName(lookupName, destination)
    );

    const videoWhyVisit =
      extracted.whyVisit &&
      !isGenericWhyVisit(extracted.whyVisit, extracted.name, destLabel)
        ? extracted.whyVisit
        : undefined;

    let details: PlaceDetails | undefined = videoWhyVisit
      ? { whyVisit: videoWhyVisit }
      : undefined;

    onProgress?.({
      step: "enrich",
      message: `Fetching details for ${extracted.name}…`,
      progress: 82 + Math.round((10 * (i + 1)) / Math.max(total, 1)),
      detail: `${i + 1} of ${total}`,
      subProgress: { current: i + 1, total },
    });

    // Without a position or a destination, a bare name could match a place anywhere in the world.
    const near = coords;
    const found =
      near || destLabel
        ? await timeStage("enrich", () =>
            fetchGooglePlaceDetails(lookupName, near, destLabel, videoWhyVisit)
          )
        : null;

    if (found) {
      details = found.details;
      coords = found.position ?? coords;
      enrichedCount += 1;
    }
    if (coords) geocodedCount += 1;

    details = await resolveWhyVisit(
      extracted,
      destLabel,
      sourceText,
      details,
      onProgress
    );

    places.push({
      id,
      name: extracted.name,
      confidence: extracted.confidence,
      ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
      ...(details ? { details } : {}),
    });
  }

  setRunAttributes({
    places_geocoded: geocodedCount,
    places_enriched: enrichedCount,
  });
  if (geocodedCount < total) {
    recordIssue(
      "geocode",
      "GEOCODE_NO_RESULT",
      `${total - geocodedCount} of ${total} place(s) have no coordinates`
    );
  }

  return enrichPlaces(places, destLabel);
}

function buildDays(
  extraction: ExtractionResult,
  places: Place[],
  goal: GenerationGoal
): DayPlan[] {
  if (goal === "places") return [];

  const days: DayPlan[] = [];
  const usedIds = new Set<string>();

  for (const dayPlan of extraction.days) {
    const placeIds: string[] = [];

    for (const placeName of dayPlan.placeNames) {
      const id = findPlaceIdByName(places, placeName);
      if (id && !usedIds.has(id)) {
        placeIds.push(id);
        usedIds.add(id);
      }
    }

    if (placeIds.length > 0) {
      days.push({
        day: dayPlan.day,
        placeIds,
        hotelPlaceId: null,
      });
    }
  }

  const unassigned = places
    .map((p) => p.id)
    .filter((id) => !usedIds.has(id));

  if (unassigned.length > 0) {
    if (days.length === 0) {
      days.push({ day: 1, placeIds: unassigned, hotelPlaceId: null });
    } else {
      const last = days[days.length - 1];
      last.placeIds = [...last.placeIds, ...unassigned];
    }
  }

  return days.sort((a, b) => a.day - b.day);
}

export async function buildItineraryFromExtraction(
  extraction: ExtractionResult,
  videoUrl: string,
  goal: GenerationGoal,
  onProgress?: ProgressReporter,
  videoTitle?: string
): Promise<Itinerary> {
  const destination = extraction.destination;
  const geocodeHint = geocodeDestination(destination);
  const places = await buildPlaces(extraction, geocodeHint, onProgress);
  const days = buildDays(extraction, places, goal);

  const title =
    goal === "places"
      ? formatPlacesListTitle({
          placeCount: places.length,
          destination,
          videoTitle,
          extractionTitle: extraction.title,
        })
      : extraction.title;

  return {
    id: uuidv4(),
    destination,
    title,
    videoUrl,
    places,
    days,
    createdAt: new Date().toISOString(),
    goal,
  };
}
