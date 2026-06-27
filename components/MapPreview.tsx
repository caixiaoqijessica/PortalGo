"use client";

import { MapPin } from "lucide-react";
import type { Place } from "@/lib/types";

type MapPreviewProps = {
  places: Place[];
  destination: string;
  highlightedPlaceId: string | null;
  onPinClick: (placeId: string) => void;
};

/*
 * TODO: Replace with @react-google-maps/api when NEXT_PUBLIC_GOOGLE_MAPS_API_KEY is configured
 *
 * interface GoogleMapContainerProps {
 *   places: Place[];
 *   apiKey: string;
 * }
 *
 * Future implementation:
 * - Load Google Maps JS API
 * - Render Map with markers at place.lat/lng
 * - Use Places API for enriched marker info windows
 */

function latLngToPercent(
  lat: number,
  lng: number,
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number }
): { x: number; y: number } {
  const x = ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * 100;
  const y = ((bounds.maxLat - lat) / (bounds.maxLat - bounds.minLat)) * 100;
  return {
    x: Math.min(92, Math.max(8, x)),
    y: Math.min(88, Math.max(12, y)),
  };
}

export function MapPreview({
  places,
  destination,
  highlightedPlaceId,
  onPinClick,
}: MapPreviewProps) {
  const withCoords = places.filter(
    (p) => p.lat != null && p.lng != null
  ) as (Place & { lat: number; lng: number })[];

  const bounds =
    withCoords.length > 0
      ? {
          minLat: Math.min(...withCoords.map((p) => p.lat)) - 0.02,
          maxLat: Math.max(...withCoords.map((p) => p.lat)) + 0.02,
          minLng: Math.min(...withCoords.map((p) => p.lng)) - 0.02,
          maxLng: Math.max(...withCoords.map((p) => p.lng)) + 0.02,
        }
      : { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 };

  return (
    <div className="glass-card-strong rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-white/60 flex items-center justify-between">
        <h3 className="font-bold text-violet-950">Map preview</h3>
        <span className="text-xs text-violet-500 font-medium">{destination}</span>
      </div>

      <div className="relative aspect-[4/3] md:aspect-square bg-gradient-to-br from-emerald-100 via-sky-100 to-violet-100 map-grid">
        <div className="absolute inset-4 rounded-xl border-2 border-dashed border-violet-200/60" />

        {withCoords.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center text-violet-500 text-sm px-4 text-center">
            {/* TODO: Google Places API will provide coordinates for custom-added places */}
            Add places with coordinates to see pins
          </div>
        ) : (
          withCoords.map((place) => {
            const { x, y } = latLngToPercent(place.lat, place.lng, bounds);
            const isHighlighted = highlightedPlaceId === place.id;

            return (
              <button
                key={place.id}
                type="button"
                onClick={() => onPinClick(place.id)}
                className="absolute transform -translate-x-1/2 -translate-y-full transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-violet-400 rounded-full"
                style={{ left: `${x}%`, top: `${y}%` }}
                aria-label={`Pin: ${place.name}`}
              >
                <div
                  className={`flex flex-col items-center ${isHighlighted ? "scale-125" : ""} transition-transform`}
                >
                  <MapPin
                    className={`h-8 w-8 drop-shadow-md ${
                      isHighlighted
                        ? "text-rose-500 fill-rose-200"
                        : "text-violet-600 fill-violet-200"
                    }`}
                  />
                  <span
                    className={`mt-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full whitespace-nowrap max-w-[80px] truncate ${
                      isHighlighted
                        ? "bg-rose-500 text-white"
                        : "bg-white/90 text-violet-800"
                    }`}
                  >
                    {place.name.split(" ")[0]}
                  </span>
                </div>
              </button>
            );
          })
        )}

        <div className="absolute bottom-3 left-3 right-3 glass-card rounded-lg px-3 py-2 text-xs text-violet-600/80 text-center">
          Interactive map preview — connect Google Maps API for live tiles
        </div>
      </div>
    </div>
  );
}
