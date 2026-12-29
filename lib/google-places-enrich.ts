import type { PlaceDetails } from "./types";
import { isGenericWhyVisit, pickBestWhyVisit } from "./place-highlight";
import {
  countApiCall,
  recordIssue,
  runFlag,
  setRunFlag,
} from "./observability/record";
import { fetchWithTimeout } from "./http";
import {
  estimateVisitMinutes,
  formatPriceRange,
  summarizeOpeningHours,
  type GooglePriceRange,
} from "./place-facts";
import { isRightPlace, isService, isWithinReach } from "./place-match";

/** Set for the rest of a run once Google rejects the Places key, so we stop calling it. */
const PLACES_DENIED_FLAG = "google_places_denied";

const PLACES_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
const FOOD_TYPES = new Set([
  "restaurant",
  "bar",
  "cafe",
  "night_club",
  "bakery",
  "meal_takeaway",
]);

type LatLng = { lat: number; lng: number };

type LocalizedText = { text?: string; languageCode?: string };

type GooglePlace = {
  id?: string;
  location?: { latitude?: number; longitude?: number };
  displayName?: { text?: string };
  rating?: number;
  userRatingCount?: number;
  priceLevel?: string;
  priceRange?: GooglePriceRange;
  types?: string[];
  primaryType?: string;
  businessStatus?: string;
  websiteUri?: string;
  regularOpeningHours?: {
    weekdayDescriptions?: string[];
    openNow?: boolean;
  };
  editorialSummary?: { text?: string };
  generativeSummary?: {
    overview?: LocalizedText;
    description?: LocalizedText;
    disclosureText?: LocalizedText;
  };
  reviewSummary?: {
    text?: LocalizedText;
    disclosureText?: LocalizedText;
  };
  reviews?: { text?: { text?: string } }[];
  photos?: { name?: string }[];
};

type WhyVisitResult = {
  whyVisit?: string;
  summarySource?: PlaceDetails["summarySource"];
  summaryAttribution?: string;
};

/** The key for Google calls made from the server. Falls back to the browser key. */
function getPlacesApiKey(): string | null {
  return (
    process.env.GOOGLE_PLACES_API_KEY?.trim() ||
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() ||
    null
  );
}

/**
 * The key put in photo links. Those links are shown in visitors' browsers (and stored with the list),
 * so they carry the public browser key, which is meant to be seen and is locked to the site's
 * address. Never the server key: anyone could copy it from a page and spend the quota.
 */
function getPhotoApiKey(): string | null {
  return process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim() || null;
}

export function isGooglePlacesConfigured(): boolean {
  return Boolean(getPlacesApiKey());
}

export function formatPriceLabel(priceLevel?: number): string {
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

function geminiAttribution(place: GooglePlace): string | undefined {
  return (
    place.reviewSummary?.disclosureText?.text?.trim() ||
    place.generativeSummary?.disclosureText?.text?.trim() ||
    undefined
  );
}

function resolveWhyVisitFromGoogle(
  place: GooglePlace,
  fallbackWhyVisit?: string,
  placeName?: string,
  destination?: string
): WhyVisitResult {
  const candidates: {
    text?: string;
    source: PlaceDetails["summarySource"];
    attribution?: string;
  }[] = [
    {
      text: place.reviewSummary?.text?.text?.trim(),
      source: "google_reviews",
      attribution: geminiAttribution(place),
    },
    {
      text: place.generativeSummary?.description?.text?.trim(),
      source: "google_generative",
      attribution: geminiAttribution(place),
    },
    {
      text: place.editorialSummary?.text?.trim(),
      source: "google_editorial",
    },
    {
      text: place.generativeSummary?.overview?.text?.trim(),
      source: "google_generative",
      attribution: geminiAttribution(place),
    },
    {
      text: fallbackWhyVisit,
      source: "video",
    },
  ];

  for (const candidate of candidates) {
    const text = candidate.text?.trim();
    if (!text || isGenericWhyVisit(text, placeName, destination)) continue;

    return {
      whyVisit: text,
      summarySource: candidate.source,
      ...(candidate.attribution
        ? { summaryAttribution: candidate.attribution }
        : {}),
    };
  }

  const reviewSnippet = pickBestWhyVisit(
    [(place.reviews ?? []).map((r) => r.text?.text?.trim()).find(Boolean)],
    placeName,
    destination
  );

  if (reviewSnippet) {
    return { whyVisit: reviewSnippet, summarySource: "google_reviews" };
  }

  return {};
}

function buildPhotoUrl(photoName: string, apiKey: string): string {
  return `https://places.googleapis.com/v1/${photoName}/media?maxHeightPx=800&key=${encodeURIComponent(apiKey)}`;
}

function mapGooglePlaceToDetails(
  place: GooglePlace,
  photoKey: string | null,
  fallbackWhyVisit?: string,
  destination?: string,
  placeName?: string
): PlaceDetails {
  const types = place.types ?? [];
  const priceLevel = parsePriceLevel(place.priceLevel);
  const hours = summarizeOpeningHours(
    place.regularOpeningHours?.weekdayDescriptions,
    place.businessStatus
  );
  const { whyVisit, summarySource, summaryAttribution } =
    resolveWhyVisitFromGoogle(place, fallbackWhyVisit, placeName, destination);

  const photoName = place.photos?.[0]?.name;
  const duration = estimateVisitMinutes(types, place.primaryType);

  return {
    ...(place.rating != null ? { rating: place.rating } : {}),
    ...(place.userRatingCount != null
      ? { reviewCount: place.userRatingCount }
      : {}),
    ...hours,
    ...(priceLevel != null ? { priceLevel } : {}),
    // Amounts say more than "$$"; Google has them for many places that have no price level.
    priceLabel: formatPriceRange(place.priceRange) ?? formatPriceLabel(priceLevel),
    ...(duration != null ? { typicalDurationMinutes: duration } : {}),
    ...(whyVisit ? { whyVisit } : {}),
    ...(summarySource ? { summarySource } : {}),
    ...(summaryAttribution ? { summaryAttribution } : {}),
    ...(place.websiteUri ? { officialWebsite: place.websiteUri } : {}),
    ...(photoName && photoKey ? { photoUrl: buildPhotoUrl(photoName, photoKey) } : {}),
    ...(types.length ? { placeTypes: types } : {}),
    ...(typeof place.id === "string" && place.id.trim()
      ? { googlePlaceId: place.id.trim() }
      : {}),
  };
}

/** One Google search. Null when it failed (already recorded), so callers can tell that from "nothing found". */
async function searchPlaces(
  textQuery: string,
  near: LatLng | null,
  radius: number,
  apiKey: string
): Promise<GooglePlace[] | null> {
  countApiCall("google_places");
  try {
    const response = await fetchWithTimeout(PLACES_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.location,places.displayName,places.businessStatus,places.rating,places.userRatingCount,places.regularOpeningHours,places.priceLevel,places.priceRange,places.primaryType,places.editorialSummary,places.generativeSummary,places.reviewSummary,places.reviews,places.photos,places.websiteUri,places.types",
      },
      body: JSON.stringify({
        textQuery,
        maxResultCount: 3,
        languageCode: "en",
        ...(near
          ? { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius } } }
          : {}),
      }),
    }, { timeoutMs: 10_000, retries: 1, backoffMs: 500, stage: "enrich" });

    if (!response.ok) {
      // Google's error body says why (API not enabled, key restricted, quota…).
      const body = await response.text().catch(() => "");
      // 401/403 = key rejected or API disabled: every later place would fail the same way.
      if (response.status === 401 || response.status === 403) {
        setRunFlag(PLACES_DENIED_FLAG);
      }
      recordIssue(
        "enrich",
        "PLACES_ENRICH_FAILED",
        `HTTP ${response.status}: ${body.slice(0, 200)}`
      );
      return null;
    }
    return ((await response.json()) as { places?: GooglePlace[] }).places ?? [];
  } catch (err) {
    recordIssue("enrich", "PLACES_ENRICH_FAILED", err);
    return null;
  }
}

function positionOf(place?: GooglePlace): LatLng | null {
  const { latitude, longitude } = place?.location ?? {};
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    ? { lat: latitude as number, lng: longitude as number }
    : null;
}

/**
 * Look a place up in Google Places. `near` steers the search when the position is roughly known. The position in the
 * answer belongs to the same place as the details, so prefer it over a geocoded one.
 *
 * Google always answers with something, so the name and type are checked. A day trip ("Nami Island" in a Seoul video)
 * isn't in the destination, and asking for it there finds a ticket office: then the name is searched for on its own.
 */
export async function fetchGooglePlaceDetails(
  name: string,
  near: LatLng | null,
  destination?: string,
  fallbackWhyVisit?: string
): Promise<{ details: PlaceDetails; position: LatLng | null } | null> {
  const apiKey = getPlacesApiKey();
  if (!apiKey) return null;
  if (runFlag(PLACES_DENIED_FLAG)) return null;

  const found = await searchPlaces(destination ? `${name}, ${destination}` : name, near, 800, apiKey);
  if (!found) return null;

  let place = found.find((p) => isRightPlace(name, p, destination));
  const around = positionOf(found[0]) ?? near;
  if (!place && destination && around) {
    const wider = await searchPlaces(name, around, 50_000, apiKey);
    place = wider?.find((p) => isRightPlace(name, p, destination) && isWithinReach(p, around));
  }
  // A translated name fits nothing, and Google's first answer is then usually right. An office never is.
  place ??= found.find((p) => !isService(p));
  if (!place) return null;

  return {
    details: mapGooglePlaceToDetails(place, getPhotoApiKey(), fallbackWhyVisit, destination, name),
    position: positionOf(place),
  };
}

export function isFoodPlace(types?: string[]): boolean {
  return Boolean(types?.some((t) => FOOD_TYPES.has(t)));
}

export { isGenericWhyVisit };
