import {
  countApiCall,
  recordIssue,
  runFlag,
  setRunFlag,
} from "./observability/record";
import { fetchWithTimeout } from "./http";

/** Set for the rest of a run once Google rejects us, so we stop paying for doomed calls. */
const GOOGLE_DENIED_FLAG = "google_geocode_denied";

export type GeocodeResult = {
  lat: number;
  lng: number;
} | null;

const NOMINATIM_USER_AGENT = "PortalGo/1.0 (travel place geocoding)";

/** Google Geocoding statuses that mean "we are not allowed / out of quota", not "no match". */
const GOOGLE_DENIED_STATUSES = new Set([
  "REQUEST_DENIED",
  "OVER_QUERY_LIMIT",
  "OVER_DAILY_LIMIT",
]);

/** Build multiple query variants — e.g. "A10 (Ebisu)" → "A10, Ebisu, Tokyo". Never guess a country: videos are from anywhere. */
export function buildGeocodeQueries(
  name: string,
  destination?: string
): string[] {
  const trimmed = name.trim();
  if (!trimmed) return [];

  const queries: string[] = [];
  const parenMatch = trimmed.match(/^(.+?)\s*\(([^)]+)\)\s*$/);

  if (parenMatch) {
    const baseName = parenMatch[1].trim();
    const area = parenMatch[2].trim();
    if (destination) {
      queries.push(`${baseName}, ${area}, ${destination}`);
      queries.push(`${baseName}, ${destination}`);
    } else {
      queries.push(`${baseName}, ${area}`);
    }
  }

  if (destination) {
    queries.push(`${trimmed}, ${destination}`);
  } else {
    queries.push(trimmed);
  }

  return [...new Set(queries.filter(Boolean))];
}

/**
 * Asked for a venue it doesn't know, Google answers with the city or country it could make out, marked as a partial
 * match. Its middle is not where the venue is, so that counts as no match.
 */
function isOnlyTheArea(result: { partial_match?: boolean; types?: string[] }): boolean {
  return Boolean(result.partial_match && result.types?.includes("political"));
}

async function geocodeWithGoogle(
  query: string,
  apiKey: string
): Promise<GeocodeResult> {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", query);
  url.searchParams.set("key", apiKey);

  countApiCall("google_geocode");

  try {
    const response = await fetchWithTimeout(url.toString(), undefined, {
      timeoutMs: 8_000,
      retries: 1,
      backoffMs: 400,
      stage: "geocode",
    });
    if (!response.ok) {
      recordIssue(
        "geocode",
        "GEOCODE_REQUEST_FAILED",
        `google HTTP ${response.status}`
      );
      return null;
    }

    const data = await response.json();
    const status = data?.status as string | undefined;

    if (status !== "OK") {
      // ZERO_RESULTS is a normal miss; everything else is worth knowing about.
      if (status && GOOGLE_DENIED_STATUSES.has(status)) {
        setRunFlag(GOOGLE_DENIED_FLAG);
        recordIssue(
          "geocode",
          "GEOCODE_DENIED",
          `google ${status}: ${data?.error_message ?? "no error_message"}`
        );
      } else if (status && status !== "ZERO_RESULTS") {
        recordIssue(
          "geocode",
          "GEOCODE_REQUEST_FAILED",
          `google ${status}: ${data?.error_message ?? ""}`
        );
      }
      return null;
    }

    const best = data?.results?.[0];
    if (!best || isOnlyTheArea(best)) return null;
    const location = best.geometry?.location;
    if (location?.lat == null || location?.lng == null) return null;

    return { lat: location.lat, lng: location.lng };
  } catch (err) {
    recordIssue(
      "geocode",
      "GEOCODE_REQUEST_FAILED",
      `google: ${err instanceof Error ? err.message : "request failed"}`
    );
    return null;
  }
}

async function geocodeWithNominatim(query: string): Promise<GeocodeResult> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");

  countApiCall("nominatim");

  try {
    const response = await fetchWithTimeout(
      url.toString(),
      {
        headers: { "User-Agent": NOMINATIM_USER_AGENT },
        next: { revalidate: 0 },
      },
      // Nominatim's usage policy is strict (1 req/s): don't retry, just move on.
      { timeoutMs: 10_000, stage: "geocode" }
    );
    if (!response.ok) {
      recordIssue(
        "geocode",
        "GEOCODE_REQUEST_FAILED",
        `nominatim HTTP ${response.status}`
      );
      return null;
    }

    const data = (await response.json()) as { lat?: string; lon?: string }[];
    const hit = data?.[0];
    if (!hit?.lat || !hit?.lon) return null;

    const lat = Number(hit.lat);
    const lng = Number(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    return { lat, lng };
  } catch (err) {
    recordIssue(
      "geocode",
      "GEOCODE_REQUEST_FAILED",
      `nominatim: ${err instanceof Error ? err.message : "request failed"}`
    );
    return null;
  }
}

export async function geocodePlaceName(
  name: string,
  destination?: string
): Promise<GeocodeResult> {
  const queries = buildGeocodeQueries(name, destination);
  if (queries.length === 0) return null;

  // A server call: the server key first. The browser key is usually locked to the site's address,
  // which Google refuses from a server, so it is only the fallback.
  const apiKey =
    process.env.GOOGLE_PLACES_API_KEY?.trim() ||
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim();

  if (apiKey && !runFlag(GOOGLE_DENIED_FLAG)) {
    for (const query of queries) {
      const result = await geocodeWithGoogle(query, apiKey);
      if (result) return result;
      // Denied (API off, key restricted, quota): the other variants would be denied too.
      if (runFlag(GOOGLE_DENIED_FLAG)) break;
    }
  }

  for (let i = 0; i < queries.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1100));
    const result = await geocodeWithNominatim(queries[i]);
    if (result) return result;
  }

  return null;
}

export function canGeocodePlaces(): boolean {
  return true;
}
