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

export type VideoPlatformId = "youtube" | "tiktok" | "instagram" | "unknown";

/** Coarse platform label for analytics and the run log. Client-safe; returns no part of the URL. */
export function detectVideoPlatform(url: string): VideoPlatformId {
  const lower = url.toLowerCase();
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) {
    return "youtube";
  }
  if (lower.includes("tiktok.com")) return "tiktok";
  if (lower.includes("instagram.com")) return "instagram";
  return "unknown";
}

export function detectCityFromUrl(url: string): CityKey | null {
  const lower = url.toLowerCase();
  for (const city of CITY_KEYWORDS) {
    if (lower.includes(city)) return city;
  }
  return null;
}

export function buildGoogleMapsPlaceUrl(place: Place, destination?: string): string {
  if (place.lat != null && place.lng != null) {
    return `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}`;
  }
  const label = destination ? `${place.name}, ${destination}` : place.name;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(label)}`;
}

export function buildGoogleMapsLegUrl(
  from: Place,
  to: Place,
  destination?: string
): string {
  const origin =
    from.lat != null && from.lng != null
      ? `${from.lat},${from.lng}`
      : encodeURIComponent(
          destination ? `${from.name}, ${destination}` : from.name
        );
  const dest =
    to.lat != null && to.lng != null
      ? `${to.lat},${to.lng}`
      : encodeURIComponent(
          destination ? `${to.name}, ${destination}` : to.name
        );
  return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}`;
}

export function formatGoogleMapsPlaceLinks(
  places: Place[],
  destination?: string
): string {
  return places
    .map((p) => `${p.name}\n${buildGoogleMapsPlaceUrl(p, destination)}`)
    .join("\n\n");
}
