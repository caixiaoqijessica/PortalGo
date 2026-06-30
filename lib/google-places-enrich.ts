import type { PlaceDetails } from "./types";
import { isGenericWhyVisit, pickBestWhyVisit } from "./place-highlight";

const PLACES_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
const FOOD_TYPES = new Set([
  "restaurant",
  "bar",
  "cafe",
  "night_club",
  "bakery",
  "meal_takeaway",
]);

const DURATION_BY_TYPE: Record<string, number> = {
  bar: 60,
  night_club: 90,
  cafe: 45,
  restaurant: 90,
  museum: 120,
  tourist_attraction: 90,
  park: 60,
  shopping_mall: 120,
};

type GooglePlace = {
  id?: string;
  displayName?: { text?: string };
  rating?: number;
  userRatingCount?: number;
  priceLevel?: string;
  types?: string[];
  websiteUri?: string;
  regularOpeningHours?: {
    weekdayDescriptions?: string[];
    openNow?: boolean;
  };
  editorialSummary?: { text?: string };
  generativeSummary?: { overview?: { text?: string } };
  reviews?: { text?: { text?: string } }[];
  photos?: { name?: string }[];
};

function getPlacesApiKey(): string | null {
  return (
    process.env.GOOGLE_PLACES_API_KEY?.trim() ||
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() ||
    null
  );
}

export function isGooglePlacesConfigured(): boolean {
  return Boolean(getPlacesApiKey());
}

export function formatPriceLabel(
  priceLevel?: number,
  types?: string[]
): string {
  if (priceLevel == null) return "—";
  if (priceLevel === 0) return "Free";
  if (priceLevel === 1) return "$";
  if (priceLevel === 2) return "$$";
  if (priceLevel === 3) return "$$$";
  if (priceLevel >= 4) return "$$$$";
  return "—";
}

function parsePriceLevel(raw?: string): number | undefined {
  if (!raw) return undefined;
  const map: Record<string, number> = {
    PRICE_LEVEL_FREE: 0,
    PRICE_LEVEL_INEXPENSIVE: 1,
    PRICE_LEVEL_MODERATE: 2,
    PRICE_LEVEL_EXPENSIVE: 3,
    PRICE_LEVEL_VERY_EXPENSIVE: 4,
  };
  if (map[raw] != null) return map[raw];
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function formatOpeningHours(place: GooglePlace): {
  openingHours?: string;
  openingDays?: string;
} {
  const days = place.regularOpeningHours?.weekdayDescriptions;
  if (!days?.length) return {};
  return {
    openingHours: days[0]?.replace(/^[^:]+:\s*/, "") ?? days[0],
    openingDays: days.map((d) => d.split(":")[0]).join(", "),
  };
}

function estimateDuration(types?: string[]): number | undefined {
  if (!types?.length) return undefined;
  for (const t of types) {
    if (DURATION_BY_TYPE[t] != null) return DURATION_BY_TYPE[t];
  }
  return undefined;
}

function reviewHighlight(place: GooglePlace): string | undefined {
  for (const review of place.reviews ?? []) {
    const text = review.text?.text?.trim();
    if (text && text.length >= 40 && text.length <= 280) return text;
  }
  return undefined;
}

function buildPhotoUrl(photoName: string, apiKey: string): string {
  return `https://places.googleapis.com/v1/${photoName}/media?maxHeightPx=800&key=${encodeURIComponent(apiKey)}`;
}

function mapGooglePlaceToDetails(
  place: GooglePlace,
  apiKey: string,
  fallbackWhyVisit?: string,
  destination?: string,
  placeName?: string
): PlaceDetails {
  const types = place.types ?? [];
  const priceLevel = parsePriceLevel(place.priceLevel);
  const hours = formatOpeningHours(place);
  const editorial =
    place.editorialSummary?.text?.trim() ||
    place.generativeSummary?.overview?.text?.trim();

  const whyVisit = pickBestWhyVisit(
    [editorial, fallbackWhyVisit, reviewHighlight(place)],
    placeName,
    destination
  );

  const photoName = place.photos?.[0]?.name;
  const duration = estimateDuration(types);

  return {
    ...(place.rating != null ? { rating: place.rating } : {}),
    ...(place.userRatingCount != null
      ? { reviewCount: place.userRatingCount }
      : {}),
    ...hours,
    ...(priceLevel != null
      ? {
          priceLevel,
          priceLabel: formatPriceLabel(priceLevel, types),
        }
      : { priceLabel: "—" }),
    ...(duration != null ? { typicalDurationMinutes: duration } : {}),
    ...(whyVisit ? { whyVisit } : {}),
    ...(place.websiteUri ? { officialWebsite: place.websiteUri } : {}),
    ...(photoName ? { photoUrl: buildPhotoUrl(photoName, apiKey) } : {}),
    ...(types.length ? { placeTypes: types } : {}),
  };
}

export async function fetchGooglePlaceDetails(
  name: string,
  lat: number,
  lng: number,
  destination?: string,
  fallbackWhyVisit?: string
): Promise<PlaceDetails | null> {
  const apiKey = getPlacesApiKey();
  if (!apiKey) return null;

  const textQuery = destination ? `${name}, ${destination}` : name;

  try {
    const response = await fetch(PLACES_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.rating,places.userRatingCount,places.regularOpeningHours,places.priceLevel,places.editorialSummary,places.generativeSummary,places.reviews,places.photos,places.websiteUri,places.types",
      },
      body: JSON.stringify({
        textQuery,
        maxResultCount: 1,
        locationBias: {
          circle: {
            center: { latitude: lat, longitude: lng },
            radius: 800,
          },
        },
      }),
    });

    if (!response.ok) return null;

    const data = (await response.json()) as { places?: GooglePlace[] };
    const place = data.places?.[0];
    if (!place) return null;

    return mapGooglePlaceToDetails(
      place,
      apiKey,
      fallbackWhyVisit,
      destination,
      name
    );
  } catch {
    return null;
  }
}

export function isFoodPlace(types?: string[]): boolean {
  return Boolean(types?.some((t) => FOOD_TYPES.has(t)));
}

export { isGenericWhyVisit };
