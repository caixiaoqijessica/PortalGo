"use client";

import { useEffect } from "react";
import {
  APIProvider,
  Map,
  Marker,
  Polyline,
  useMap,
} from "@vis.gl/react-google-maps";
import {
  getMapBounds,
  getMapCenter,
  type PlaceWithCoords,
} from "@/lib/map-utils";

type GoogleMapViewProps = {
  places: PlaceWithCoords[];
  destination: string;
  highlightedPlaceId: string | null;
  onPinClick: (placeId: string) => void;
  showRoute: boolean;
};

function FitBounds({ places }: { places: PlaceWithCoords[] }) {
  const map = useMap();

  useEffect(() => {
    if (!map || places.length === 0) return;

    if (places.length === 1) {
      map.setCenter({ lat: places[0].lat, lng: places[0].lng });
      map.setZoom(14);
      return;
    }

    const bounds = getMapBounds(places);
    if (!bounds) return;

    map.fitBounds(
      {
        north: bounds.north,
        south: bounds.south,
        east: bounds.east,
        west: bounds.west,
      },
      { top: 40, right: 40, bottom: 40, left: 40 }
    );
  }, [map, places]);

  return null;
}

function PanToHighlight({
  places,
  highlightedPlaceId,
}: {
  places: PlaceWithCoords[];
  highlightedPlaceId: string | null;
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || !highlightedPlaceId) return;
    const place = places.find((p) => p.id === highlightedPlaceId);
    if (place) {
      map.panTo({ lat: place.lat, lng: place.lng });
      map.setZoom(15);
    }
  }, [map, places, highlightedPlaceId]);

  return null;
}

function MapContent({
  places,
  destination,
  highlightedPlaceId,
  onPinClick,
  showRoute,
}: GoogleMapViewProps) {
  const center = getMapCenter(places, destination);
  const routePath = places.map((p) => ({ lat: p.lat, lng: p.lng }));

  return (
    <Map
      defaultCenter={center}
      defaultZoom={12}
      gestureHandling="cooperative"
      fullscreenControl={false}
      mapTypeControl={false}
      streetViewControl={false}
      className="h-full w-full"
    >
      <FitBounds places={places} />
      <PanToHighlight
        places={places}
        highlightedPlaceId={highlightedPlaceId}
      />

      {showRoute && routePath.length > 1 && (
        <Polyline
          path={routePath}
          strokeColor="#8b5cf6"
          strokeOpacity={0.7}
          strokeWeight={3}
        />
      )}

      {places.map((place) => {
        const isHighlighted = highlightedPlaceId === place.id;
        return (
          <Marker
            key={place.id}
            position={{ lat: place.lat, lng: place.lng }}
            title={place.name}
            onClick={() => onPinClick(place.id)}
            icon={
              isHighlighted
                ? "http://maps.google.com/mapfiles/ms/icons/red-dot.png"
                : "http://maps.google.com/mapfiles/ms/icons/purple-dot.png"
            }
          />
        );
      })}
    </Map>
  );
}

export function GoogleMapView(props: GoogleMapViewProps) {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY!;

  return (
    <APIProvider apiKey={apiKey}>
      <MapContent {...props} />
    </APIProvider>
  );
}
