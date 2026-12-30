import type { CityKey, Place } from "./types";

/**
 * The only sites PortalGo reads videos from. A link is accepted when its host is one of these or a
 * subdomain of one (www.tiktok.com, vm.tiktok.com, m.youtube.com, ...).
 *
 * This list is a security boundary, not just a product rule: the server fetches these links and
 * hands them to yt-dlp, so anything not on it must never reach either.
 */
const VIDEO_DOMAINS = ["tiktok.com", "instagram.com", "youtube.com", "youtu.be"] as const;

/** Longest link we accept. Real share links are far shorter. */
const MAX_VIDEO_URL_LENGTH = 2048;

const CITY_KEYWORDS: CityKey[] = ["tokyo", "kyoto", "paris", "bali"];

const HAS_HTTP_SCHEME = /^https?:\/\//i;

/** Is `hostname` the domain itself or one of its subdomains? Exact label match, never a substring. */
function isHostOrSubdomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/** Is this host one of the supported video sites (or a subdomain of one)? */
export function isAllowedVideoHost(hostname: string): boolean {
  return VIDEO_DOMAINS.some((domain) => isHostOrSubdomain(hostname, domain));
}

/**
 * Turn a pasted link into a URL we are willing to fetch, or null. Client-safe.
 *
 * Accepts only http(s) links whose host is on the allow-list, with no embedded credentials and no
 * explicit port. It also refuses characters the WHATWG URL parser forgives but other parsers read
 * differently (backslashes, whitespace, control characters): yt-dlp is Python, and for something
 * like `https://www.tiktok.com\@evil.example/` the two disagree about which host is meant. Callers
 * should use the returned URL's `href` from here on, never the raw string.
 */
export function parseVideoUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_VIDEO_URL_LENGTH) return null;
  // Control characters, spaces and backslashes: exactly what the parsers disagree about.
  if (/[\u0000- \u007f\\]/.test(trimmed)) return null;

  let url: URL;
  try {
    url = new URL(HAS_HTTP_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  // `url.port` is empty for the scheme's default port, so this only refuses unusual ones.
  if (url.port) return null;
  if (!isAllowedVideoHost(url.hostname)) return null;
  return url;
}

/** The normalised, fetch-safe form of a pasted link (`URL.href`), or null if it is not allowed. */
export function safeVideoUrl(input: string): string | null {
  return parseVideoUrl(input)?.href ?? null;
}

export function isValidVideoUrl(input: string): boolean {
  return parseVideoUrl(input) !== null;
}

/**
 * Add a missing scheme. This only tidies what the user typed; it says nothing about whether the
 * link is allowed. Use `safeVideoUrl` before fetching anything.
 */
export function normalizeVideoUrl(input: string): string {
  const trimmed = input.trim();
  if (HAS_HTTP_SCHEME.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export type VideoPlatformId = "youtube" | "tiktok" | "instagram" | "unknown";

/**
 * Coarse platform label for analytics, the run log and choosing a caption reader. Decided from
 * the link's host, never from a substring of the whole string, so `https://evil.example/?tiktok.com`
 * is "unknown". Client-safe; returns no part of the URL.
 */
export function detectVideoPlatform(url: string): VideoPlatformId {
  let host: string;
  try {
    const trimmed = url.trim();
    host = new URL(HAS_HTTP_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`).hostname;
  } catch {
    return "unknown";
  }
  if (isHostOrSubdomain(host, "youtube.com") || isHostOrSubdomain(host, "youtu.be")) {
    return "youtube";
  }
  if (isHostOrSubdomain(host, "tiktok.com")) return "tiktok";
  if (isHostOrSubdomain(host, "instagram.com")) return "instagram";
  return "unknown";
}

export function detectCityFromUrl(url: string): CityKey | null {
  const lower = url.toLowerCase();
  for (const city of CITY_KEYWORDS) {
    if (lower.includes(city)) return city;
  }
  return null;
}

/** The place on Google Maps: its own page when Google's id is known, else its position, else a search. */
export function buildGoogleMapsPlaceUrl(place: Place, destination?: string): string {
  const id = place.details?.googlePlaceId;
  if (id) {
    const query = destination ? `${place.name}, ${destination}` : place.name;
    return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query, query_place_id: id })}`;
  }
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
