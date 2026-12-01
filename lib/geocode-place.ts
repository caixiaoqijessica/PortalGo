import { countApiCall, recordIssue } from "./observability/record";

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

/** Build multiple query variants — e.g. "A10 (Ebisu)" → "A10, Ebisu, Tokyo" */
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
      queries.push(`${baseName} bar, ${area}, ${destination}, Japan`);
      queries.push(`${baseName}, ${area}, ${destination}, Japan`);
      queries.push(`${baseName}, ${area}, ${destination}`);
      queries.push(`${baseName}, ${destination}`);
    } else {
      queries.push(`${baseName}, ${area}`);
    }
  }

  if (destination) {
    queries.push(`${trimmed}, ${destination}, Japan`);
    queries.push(`${trimmed}, ${destination}`);
  } else {
    queries.push(trimmed);
  }

  return [...new Set(queries.filter(Boolean))];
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
    const response = await fetch(url.toString());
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

    const location = data?.results?.[0]?.geometry?.location;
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
    const response = await fetch(url.toString(), {
      headers: { "User-Agent": NOMINATIM_USER_AGENT },
      next: { revalidate: 0 },
    });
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

  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim();

  if (apiKey) {
    for (const query of queries) {
      const result = await geocodeWithGoogle(query, apiKey);
      if (result) return result;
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
