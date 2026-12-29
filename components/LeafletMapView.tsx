"use client";

import { useEffect, useMemo } from "react";
import L from "leaflet";
import {
  MapContainer,
  Marker,
  Polyline,
  TileLayer,
  useMap,
} from "react-leaflet";
import {
  boundsToLeaflet,
  getMapBounds,
  getMapCenter,
  type PlaceWithCoords,
} from "@/lib/map-utils";

type LeafletMapViewProps = {
  places: PlaceWithCoords[];
  destination: string;
  highlightedPlaceId: string | null;
  onPinClick: (placeId: string) => void;
  showRoute: boolean;
};

const defaultIcon = L.icon({
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  iconRetinaUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

function createHighlightIcon() {
  return L.divIcon({
    className: "",
    html: `<div style="
      width: 28px;
      height: 28px;
      background: linear-gradient(135deg, #f43f5e, #ec4899);
      border: 3px solid white;
      border-radius: 50% 50% 50% 0;
      transform: rotate(-45deg);
      box-shadow: 0 4px 12px rgba(244, 63, 94, 0.5);
    "></div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 28],
  });
}

function FitBounds({ places }: { places: PlaceWithCoords[] }) {
  const map = useMap();
  const bounds = useMemo(() => getMapBounds(places), [places]);

  useEffect(() => {
    if (!bounds) return;
    map.fitBounds(boundsToLeaflet(bounds), { padding: [32, 32] });
  }, [map, bounds]);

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
    if (!highlightedPlaceId) return;
    const place = places.find((p) => p.id === highlightedPlaceId);
    if (place) {
      map.panTo([place.lat, place.lng], { animate: true });
    }
  }, [map, places, highlightedPlaceId]);

  return null;
}

export function LeafletMapView({
  places,
  destination,
  highlightedPlaceId,
  onPinClick,
  showRoute,
}: LeafletMapViewProps) {
  const center = getMapCenter(places, destination);
  const routePath = places.map((p) => [p.lat, p.lng] as [number, number]);
  const highlightIcon = useMemo(() => createHighlightIcon(), []);

  return (
    <MapContainer
      center={[center.lat, center.lng]}
      zoom={12}
      className="h-full w-full z-0"
      scrollWheelZoom
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitBounds places={places} />
      <PanToHighlight
        places={places}
        highlightedPlaceId={highlightedPlaceId}
      />

      {showRoute && routePath.length > 1 && (
        <Polyline
          positions={routePath}
          pathOptions={{ color: "#8b5cf6", weight: 3, opacity: 0.7 }}
        />
      )}

      {places.map((place) => {
        const isHighlighted = highlightedPlaceId === place.id;
        return (
          <Marker
            key={place.id}
            position={[place.lat, place.lng]}
            icon={isHighlighted ? highlightIcon : defaultIcon}
            eventHandlers={{
              click: () => onPinClick(place.id),
            }}
          />
        );
      })}
    </MapContainer>
  );
}
