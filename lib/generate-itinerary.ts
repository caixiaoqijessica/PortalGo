import { v4 as uuidv4 } from "uuid";
import {
  createItineraryFromTemplate,
  getTemplateForCity,
} from "./mock-data";
import { saveItinerary } from "./itinerary-store";
import type { CityKey, Itinerary } from "./types";
import { detectCityFromUrl, normalizeVideoUrl } from "./url-utils";

// TODO: Integrate OpenAI to extract locations from video transcript/metadata
// TODO: Integrate video parsing service (TikTok/Instagram/YouTube) for real content analysis
// TODO: Enrich extracted places via Google Places API (coords, place IDs, hours)
export async function generateItinerary(videoUrl: string): Promise<Itinerary> {
  const normalizedUrl = normalizeVideoUrl(videoUrl);
  const detectedCity = detectCityFromUrl(normalizedUrl);
  const city: CityKey = detectedCity ?? "tokyo";

  const template = getTemplateForCity(city);
  const id = uuidv4();
  const itinerary = createItineraryFromTemplate(template, normalizedUrl, id);

  await saveItinerary(itinerary);
  return itinerary;
}
