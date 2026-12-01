import { v4 as uuidv4 } from "uuid";
import {
  createItineraryFromTemplate,
  getTemplateForCity,
  isDemoVideoUrl,
} from "./mock-data";
import { buildItineraryFromExtraction } from "./build-from-extraction";
import { extractPlacesFromVideo } from "./extract-places";
import { formatPlacesListTitle } from "./places-list-title";
import type { ProgressReporter } from "./generation-progress";
import type { CityKey, GenerationGoal, Itinerary } from "./types";
import { detectCityFromUrl, normalizeVideoUrl } from "./url-utils";
import { isZhipuConfigured } from "./zhipu";
import { fetchVideoContext, toExtractionDebug } from "./video-context";
import { setRunAttributes, timeStage } from "./observability/record";

async function generateFromMock(
  videoUrl: string,
  goal: GenerationGoal,
  onProgress?: ProgressReporter
): Promise<Itinerary> {
  // Demo/mock output must never be mistaken for real extraction in the run log.
  setRunAttributes({ mode: "mock" });

  onProgress?.({
    step: "caption",
    message: "Loading demo data…",
    progress: 30,
  });

  const normalizedUrl = normalizeVideoUrl(videoUrl);
  const detectedCity = detectCityFromUrl(normalizedUrl);
  const city: CityKey = detectedCity ?? "tokyo";
  const template = getTemplateForCity(city);

  onProgress?.({
    step: "finalize",
    message: "Preparing demo…",
    progress: 90,
  });

  if (goal === "places") {
    const mockPlaces = template.places.map((p) => ({ ...p }));
    const id = uuidv4();
    return {
      id,
      destination: template.destination,
      title: formatPlacesListTitle({
        placeCount: mockPlaces.length,
        destination: template.destination,
      }),
      videoUrl: normalizedUrl,
      places: mockPlaces,
      days: [],
      createdAt: new Date().toISOString(),
      goal: "places",
    };
  }

  const id = uuidv4();
  return {
    ...createItineraryFromTemplate(template, normalizedUrl, id),
    goal: "itinerary",
  };
}

export async function generateFromVideo(
  videoUrl: string,
  goal: GenerationGoal,
  onProgress?: ProgressReporter
): Promise<Itinerary> {
  const normalizedUrl = normalizeVideoUrl(videoUrl);

  if (!isZhipuConfigured() || isDemoVideoUrl(normalizedUrl)) {
    return generateFromMock(normalizedUrl, goal, onProgress);
  }

  const context = await timeStage("caption", () =>
    fetchVideoContext(normalizedUrl, onProgress)
  );
  setRunAttributes({
    platform: context.platform,
    content_richness: context.contentRichness,
  });

  onProgress?.({
    step: "extract",
    message: "Extracting place names with AI…",
    progress: 70,
    detail: "Names from caption or on-screen text",
  });

  const extraction = await timeStage("extract", () =>
    extractPlacesFromVideo(context, goal)
  );
  setRunAttributes({ places_extracted: extraction.places.length });

  onProgress?.({
    step: "geocode",
    message: "Locating places on the map…",
    progress: 82,
    detail: `${extraction.places.length} place(s) to geocode`,
  });

  const itinerary = await buildItineraryFromExtraction(
    extraction,
    normalizedUrl,
    goal,
    onProgress,
    context.title
  );

  onProgress?.({
    step: "finalize",
    message:
      goal === "places"
        ? "Preparing your places list…"
        : "Building your itinerary…",
    progress: 96,
  });

  return {
    ...itinerary,
    extractionDebug: toExtractionDebug(context),
  };
}

export async function generateItinerary(videoUrl: string): Promise<Itinerary> {
  return generateFromVideo(videoUrl, "itinerary");
}
