import type { Itinerary } from "./types";

const MAX_VIDEO_TITLE_LENGTH = 100;

const UNKNOWN_LOCATION_PATTERN =
  /^(unknown|n\/a|na|not specified|unspecified|none)$/i;

const BAD_TITLE_PATTERN = /unknown/i;

export function isUnknownLocation(value?: string): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return true;
  return UNKNOWN_LOCATION_PATTERN.test(trimmed);
}

function truncateTitle(title: string, maxLength: number): string {
  const trimmed = title.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

function isUsableTitle(title?: string): boolean {
  const trimmed = title?.trim();
  if (!trimmed) return false;
  if (BAD_TITLE_PATTERN.test(trimmed)) return false;
  if (/^places from\s/i.test(trimmed) && isUnknownLocation(trimmed.replace(/^places from\s/i, ""))) {
    return false;
  }
  return true;
}

function formatCountTitle(placeCount: number, destination?: string): string {
  const label = placeCount === 1 ? "place" : "places";
  if (isUnknownLocation(destination)) {
    return `${placeCount} ${label} extracted`;
  }
  return `${placeCount} ${label} extracted in ${destination!.trim()}`;
}

export type PlacesListTitleInput = {
  placeCount: number;
  destination?: string;
  videoTitle?: string;
  extractionTitle?: string;
};

export function formatPlacesListTitle({
  placeCount,
  destination,
  videoTitle,
  extractionTitle,
}: PlacesListTitleInput): string {
  if (isUsableTitle(videoTitle)) {
    return truncateTitle(videoTitle!, MAX_VIDEO_TITLE_LENGTH);
  }

  if (isUsableTitle(extractionTitle)) {
    return truncateTitle(extractionTitle!, MAX_VIDEO_TITLE_LENGTH);
  }

  return formatCountTitle(placeCount, destination);
}

function attractionPlaceCount(itinerary: Itinerary): number {
  return itinerary.places.filter((p) => !p.isHotel && !p.isActivity).length;
}

function captionAsVideoTitle(itinerary: Itinerary): string | undefined {
  const caption = itinerary.extractionDebug?.caption?.trim();
  if (!caption) return undefined;
  const firstLine = caption.split("\n")[0]?.trim();
  return firstLine || undefined;
}

function storedTitleNeedsRepair(title: string): boolean {
  if (!title.trim()) return true;
  if (BAD_TITLE_PATTERN.test(title)) return true;
  if (/^places from\s/i.test(title)) {
    const location = title.replace(/^places from\s/i, "").trim();
    return isUnknownLocation(location);
  }
  return false;
}

export function resolvePlacesPageTitle(itinerary: Itinerary): string {
  const placeCount = attractionPlaceCount(itinerary);

  if (!storedTitleNeedsRepair(itinerary.title)) {
    return itinerary.title;
  }

  return formatPlacesListTitle({
    placeCount,
    destination: itinerary.destination,
    videoTitle: captionAsVideoTitle(itinerary),
    extractionTitle: itinerary.title,
  });
}

/** Normalize destination for geocoding — omit unknown placeholders. */
export function geocodeDestination(destination?: string): string | undefined {
  if (isUnknownLocation(destination)) return undefined;
  return destination?.trim();
}
