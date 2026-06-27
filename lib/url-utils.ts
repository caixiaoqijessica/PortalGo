import type { CityKey, Place } from "./types";

const VIDEO_HOSTS = [
  "tiktok.com",
  "instagram.com",
  "youtube.com",
  "youtu.be",
  "www.tiktok.com",
  "www.instagram.com",
  "www.youtube.com",
];

const CITY_KEYWORDS: CityKey[] = ["tokyo", "kyoto", "paris", "bali"];

export function isValidVideoUrl(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;

  try {
    const url = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    const host = url.hostname.replace(/^www\./, "");
    return VIDEO_HOSTS.some(
      (allowed) => host === allowed.replace(/^www\./, "") || host.endsWith(`.${allowed.replace(/^www\./, "")}`)
    );
  } catch {
    return false;
  }
}

export function normalizeVideoUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("http")) return trimmed;
  return `https://${trimmed}`;
}

export function detectCityFromUrl(url: string): CityKey | null {
  const lower = url.toLowerCase();
  for (const city of CITY_KEYWORDS) {
    if (lower.includes(city)) return city;
  }
  return null;
}

// TODO: Replace with Google Places API place IDs when NEXT_PUBLIC_GOOGLE_PLACES_API_KEY is configured
export function buildGoogleMapsDirectionsUrl(places: Place[], destination?: string): string {
  const query = places.map((p) => p.name).join(" to ");
  const dest = destination ?? "travel itinerary";
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(query.split(" to ")[0] ?? dest)}&waypoints=${encodeURIComponent(places.slice(1).map((p) => p.name).join("|"))}`;
}

export function buildGoogleMapsPlaceUrl(place: Place, destination?: string): string {
  if (place.lat != null && place.lng != null) {
    return `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}`;
  }
  const label = destination ? `${place.name}, ${destination}` : place.name;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(label)}`;
}

export function buildGoogleMapsSearchLinks(places: Place[], destination?: string): string {
  return places.map((p) => buildGoogleMapsPlaceUrl(p, destination)).join("\n");
}
