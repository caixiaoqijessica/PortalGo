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
  URL.revokeObjectURL(url);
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

  for (const url of urls) {
    openUrlInNewTab(url);
  }

  urls.forEach((url, i) => {
    if (i === 0) return;
    setTimeout(() => openUrlInNewTab(url), i * 300);
  });

  return true;
}

export function exportKmlAndMyMaps(
  places: Place[],
  listName: string,
  destination?: string
): string {
  const safeName = listName.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase();
  downloadKml(places, `${safeName || "portalgo-places"}.kml`, listName, destination);
  window.open(MY_MAPS_URL, "_blank", "noopener,noreferrer");
  return KML_IMPORT_INSTRUCTIONS;
}
