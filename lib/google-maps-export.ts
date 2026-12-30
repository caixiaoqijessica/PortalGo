import type { Place } from "./types";
import {
  buildGoogleMapsPlaceUrl,
  formatGoogleMapsPlaceLinks,
} from "./url-utils";

const MY_MAPS_URL = "https://www.google.com/maps/d/";

export function buildKmlForPlaces(
  places: Place[],
  listName: string,
  destination?: string
): string {
  const placemarks = places
    .map((place) => {
      const name = escapeXml(place.name);
      if (place.lat != null && place.lng != null) {
        return `    <Placemark>
      <name>${name}</name>
      <Point>
        <coordinates>${place.lng},${place.lat},0</coordinates>
      </Point>
    </Placemark>`;
      }
      const label = destination
        ? `${place.name}, ${destination}`
        : place.name;
      return `    <Placemark>
      <name>${name}</name>
      <address>${escapeXml(label)}</address>
    </Placemark>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(listName)}</name>
${placemarks}
  </Document>
</kml>`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function downloadKml(
  places: Place[],
  filename: string,
  listName: string,
  destination?: string
): void {
  const kml = buildKmlForPlaces(places, listName, destination);
  const blob = new Blob([kml], {
    type: "application/vnd.google-earth.kml+xml",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Some browsers start reading the file only after this returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const KML_IMPORT_INSTRUCTIONS =
  "1. In My Maps, click Create new map\n2. Click Import → upload the downloaded KML file\n3. Your map will appear under Google Maps → Saved → Maps";

function openUrlInNewTab(url: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export async function exportCopyPlaceLinks(
  places: Place[],
  destination?: string
): Promise<void> {
  const links = formatGoogleMapsPlaceLinks(places, destination);
  await navigator.clipboard.writeText(links);
}

export function exportOpenPlaceTabs(
  places: Place[],
  destination?: string
): boolean {
  if (places.length > 5) {
    const confirmed = window.confirm(
      `This will open ${places.length} new tabs in Google Maps. Continue?`
    );
    if (!confirmed) return false;
  }

  const urls = places.map((place) => buildGoogleMapsPlaceUrl(place, destination));

  // All within the click, or the browser treats them as unwanted pop-ups.
  urls.forEach(openUrlInNewTab);

  return true;
}

/** A file name from the list's title, in any alphabet. */
export function kmlFileName(listName: string): string {
  const safe = listName
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}_]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `${Array.from(safe).slice(0, 80).join("") || "portalgo-places"}.kml`;
}

export function exportKmlAndMyMaps(
  places: Place[],
  listName: string,
  destination?: string
): string {
  downloadKml(places, kmlFileName(listName), listName, destination);
  window.open(MY_MAPS_URL, "_blank", "noopener,noreferrer");
  return KML_IMPORT_INSTRUCTIONS;
}
