"use client";

import { useMemo } from "react";
import dynamic from "next/dynamic";
import type { Place } from "@/lib/types";
import { hasGoogleMapsApiKey, getPlacesWithCoords } from "@/lib/map-utils";

const GoogleMapView = dynamic(
  () =>
    import("./GoogleMapView").then((m) => ({ default: m.GoogleMapView })),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center bg-violet-50/50">
        <div className="animate-pulse text-sm text-violet-500 font-medium">
          Loading map…
        </div>
      </div>
    ),
  }
);

const LeafletMapView = dynamic(
  () =>
    import("./LeafletMapView").then((m) => ({ default: m.LeafletMapView })),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center bg-violet-50/50">
        <div className="animate-pulse text-sm text-violet-500 font-medium">
          Loading map…
        </div>
      </div>
    ),
  }
);

type MapPreviewProps = {
  places: Place[];
  destination: string;
  highlightedPlaceId: string | null;
  onPinClick: (placeId: string) => void;
  /** Join the places with a line, in list order. Off when the order means nothing. */
  showRoute?: boolean;
};

export function MapPreview({
  places,
  destination,
  highlightedPlaceId,
  onPinClick,
  showRoute = true,
}: MapPreviewProps) {
  // The same array while the places are the same, or the map would zoom back out on every render.
  const placesWithCoords = useMemo(() => getPlacesWithCoords(places), [places]);
  const useGoogle = hasGoogleMapsApiKey();

  return (
    <div className="glass-card-strong rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-white/60 flex items-center justify-between">
        <h3 className="font-bold text-violet-950">Map</h3>
        <span className="text-xs text-violet-500 font-medium">{destination}</span>
      </div>

      <div className="relative aspect-[4/3] lg:aspect-[5/4] min-h-[280px] lg:min-h-[520px]">
        {placesWithCoords.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center bg-violet-50/50 text-violet-500 text-sm px-4 text-center">
            Places will appear on the map once coordinates are available.
          </div>
        ) : useGoogle ? (
          <GoogleMapView
            places={placesWithCoords}
            destination={destination}
            highlightedPlaceId={highlightedPlaceId}
            onPinClick={onPinClick}
            showRoute={showRoute}
          />
        ) : (
          <LeafletMapView
            places={placesWithCoords}
            destination={destination}
            highlightedPlaceId={highlightedPlaceId}
            onPinClick={onPinClick}
            showRoute={showRoute}
          />
        )}
      </div>

      {!useGoogle && placesWithCoords.length > 0 && (
        <p className="px-4 py-2 text-[11px] text-violet-500/80 text-center border-t border-white/60">
          Using OpenStreetMap — add a Google Maps API key for Google tiles
        </p>
      )}
    </div>
  );
}
