import type { Place } from "./types";

export type PlaceWithCoords = Place & { lat: number; lng: number };

export type MapBounds = {
  north: number;
  south: number;
  east: number;
  west: number;
};

const DESTINATION_CENTERS: Record<string, { lat: number; lng: number }> = {
  Tokyo: { lat: 35.6762, lng: 139.6503 },
  Kyoto: { lat: 35.0116, lng: 135.7681 },
  Paris: { lat: 48.8566, lng: 2.3522 },
  Bali: { lat: -8.4095, lng: 115.1889 },
};

const DEFAULT_CENTER = { lat: 35.6762, lng: 139.6503 };

export function hasGoogleMapsApiKey(): boolean {
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  return Boolean(key && key.trim().length > 0);
}

export function getPlacesWithCoords(places: Place[]): PlaceWithCoords[] {
  return places.filter(
    (p): p is PlaceWithCoords => p.lat != null && p.lng != null
  );
}

export function getMapBounds(places: PlaceWithCoords[]): MapBounds | null {
  if (places.length === 0) return null;

  const lats = places.map((p) => p.lat);
  const lngs = places.map((p) => p.lng);
  const padding = 0.015;

  return {
    north: Math.max(...lats) + padding,
    south: Math.min(...lats) - padding,
    east: Math.max(...lngs) + padding,
    west: Math.min(...lngs) - padding,
  };
}

export function getMapCenter(
  places: PlaceWithCoords[],
  destination?: string
): { lat: number; lng: number } {
  if (places.length === 0) {
    if (destination && DESTINATION_CENTERS[destination]) {
      return DESTINATION_CENTERS[destination];
    }
    return DEFAULT_CENTER;
  }

  if (places.length === 1) {
    return { lat: places[0].lat, lng: places[0].lng };
  }

  const bounds = getMapBounds(places)!;
  return {
    lat: (bounds.north + bounds.south) / 2,
    lng: (bounds.east + bounds.west) / 2,
  };
}

export function boundsToLeaflet(
  bounds: MapBounds
): [[number, number], [number, number]] {
  return [
    [bounds.south, bounds.west],
    [bounds.north, bounds.east],
  ];
}
