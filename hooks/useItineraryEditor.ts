"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Itinerary, Place } from "@/lib/types";
import { saveItineraryToSession } from "@/lib/itinerary-store";

function cloneItinerary(itinerary: Itinerary): Itinerary {
  return {
    ...itinerary,
    places: itinerary.places.map((p) => ({ ...p })),
    days: itinerary.days.map((d) => ({ ...d, placeIds: [...d.placeIds] })),
  };
}

export function useItineraryEditor(initial: Itinerary) {
  const [itinerary, setItinerary] = useState<Itinerary>(() =>
    cloneItinerary(initial)
  );
  const [highlightedPlaceId, setHighlightedPlaceId] = useState<string | null>(
    null
  );
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleSave = useCallback((data: Itinerary) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveItineraryToSession(data);
    }, 300);
  }, []);

  useEffect(() => {
    scheduleSave(itinerary);
  }, [itinerary, scheduleSave]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const getPlacesForDay = (day: number): Place[] => {
    const dayPlan = itinerary.days.find((d) => d.day === day);
    if (!dayPlan) return [];
    return dayPlan.placeIds
      .map((id) => itinerary.places.find((p) => p.id === id))
      .filter((p): p is Place => Boolean(p));
  };

  const updatePlaceName = (placeId: string, name: string) => {
    setItinerary((prev) => ({
      ...prev,
      places: prev.places.map((p) =>
        p.id === placeId ? { ...p, name } : p
      ),
    }));
  };

  const deletePlace = (day: number, placeId: string) => {
    setItinerary((prev) => ({
      ...prev,
      days: prev.days.map((d) =>
        d.day === day
          ? { ...d, placeIds: d.placeIds.filter((id) => id !== placeId) }
          : d
      ),
    }));
  };

  const addPlace = (day: number, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;

    setItinerary((prev) => {
      const id = `custom-${Date.now()}`;
      const newPlace: Place = {
        id,
        name: trimmed,
        confidence: 75,
      };
      return {
        ...prev,
        places: [...prev.places, newPlace],
        days: prev.days.map((d) =>
          d.day === day ? { ...d, placeIds: [...d.placeIds, id] } : d
        ),
      };
    });
  };

  const movePlace = (day: number, placeId: string, direction: "up" | "down") => {
    setItinerary((prev) => ({
      ...prev,
      days: prev.days.map((d) => {
        if (d.day !== day) return d;
        const idx = d.placeIds.indexOf(placeId);
        if (idx === -1) return d;
        const target = direction === "up" ? idx - 1 : idx + 1;
        if (target < 0 || target >= d.placeIds.length) return d;
        const next = [...d.placeIds];
        [next[idx], next[target]] = [next[target], next[idx]];
        return { ...d, placeIds: next };
      }),
    }));
  };

  return {
    itinerary,
    highlightedPlaceId,
    setHighlightedPlaceId,
    getPlacesForDay,
    updatePlaceName,
    deletePlace,
    addPlace,
    movePlace,
  };
}
