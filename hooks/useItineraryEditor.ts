"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Itinerary, Place } from "@/lib/types";
import { saveItineraryEverywhere } from "@/lib/itinerary-store";
import { canGeocodePlaces, geocodePlaceName } from "@/lib/geocode-place";
import { enrichPlace, getPlaceDetails } from "@/lib/place-details";

function cloneItinerary(itinerary: Itinerary): Itinerary {
  return {
    ...itinerary,
    places: itinerary.places.map((p) => ({ ...p })),
    days: itinerary.days.map((d) => ({
      ...d,
      placeIds: [...d.placeIds],
      hotelPlaceId: d.hotelPlaceId ?? null,
    })),
  };
}

function updateTitleForDays(itinerary: Itinerary): Itinerary {
  const dayCount = itinerary.days.length;
  const base = itinerary.destination;
  const title = `${base} ${dayCount}-Day Itinerary`;
  return { ...itinerary, title };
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
      saveItineraryEverywhere(data);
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

  const getHotelForDay = (day: number): Place | null => {
    const dayPlan = itinerary.days.find((d) => d.day === day);
    if (!dayPlan?.hotelPlaceId) return null;
    return itinerary.places.find((p) => p.id === dayPlan.hotelPlaceId) ?? null;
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

    const id = `custom-${Date.now()}`;

    setItinerary((prev) => {
      const newPlace = enrichPlace(
        { id, name: trimmed, confidence: 75 },
        prev.destination
      );
      const next = {
        ...prev,
        places: [...prev.places, newPlace],
        days: prev.days.map((d) =>
          d.day === day ? { ...d, placeIds: [...d.placeIds, id] } : d
        ),
      };

      if (canGeocodePlaces()) {
        geocodePlaceName(trimmed, prev.destination).then((coords) => {
          if (!coords) return;
          setItinerary((current) => ({
            ...current,
            places: current.places.map((p) =>
              p.id === id ? { ...p, lat: coords.lat, lng: coords.lng } : p
            ),
          }));
        });
      }

      return next;
    });
  };

  const addActivity = (day: number, name: string, durationMinutes: number) => {
    const trimmed = name.trim();
    if (!trimmed) return;

    const id = `activity-${Date.now()}`;

    setItinerary((prev) => {
      const newActivity = enrichPlace(
        {
          id,
          name: trimmed,
          confidence: 100,
          isActivity: true,
          customDurationMinutes: durationMinutes,
        },
        prev.destination
      );
      return {
        ...prev,
        places: [...prev.places, newActivity],
        days: prev.days.map((d) =>
          d.day === day ? { ...d, placeIds: [...d.placeIds, id] } : d
        ),
      };
    });
  };

  const updateActivityDuration = (placeId: string, durationMinutes: number) => {
    setItinerary((prev) => ({
      ...prev,
      places: prev.places.map((p) =>
        p.id === placeId ? { ...p, customDurationMinutes: durationMinutes } : p
      ),
    }));
  };

  const movePlaceToDay = (
    placeId: string,
    fromDay: number,
    toDay: number,
    toIndex: number
  ) => {
    setItinerary((prev) => {
      const days = prev.days.map((d) => ({ ...d, placeIds: [...d.placeIds] }));

      const fromPlan = days.find((d) => d.day === fromDay);
      const toPlan = days.find((d) => d.day === toDay);
      if (!fromPlan || !toPlan) return prev;

      const fromIndex = fromPlan.placeIds.indexOf(placeId);
      if (fromIndex === -1) return prev;

      fromPlan.placeIds.splice(fromIndex, 1);

      let insertIndex = toIndex;
      if (fromDay === toDay && fromIndex < toIndex) {
        insertIndex = Math.max(0, toIndex - 1);
      }
      insertIndex = Math.min(insertIndex, toPlan.placeIds.length);
      toPlan.placeIds.splice(insertIndex, 0, placeId);

      return { ...prev, days };
    });
  };

  const reorderWithinDay = (day: number, placeIds: string[]) => {
    setItinerary((prev) => ({
      ...prev,
      days: prev.days.map((d) =>
        d.day === day ? { ...d, placeIds } : d
      ),
    }));
  };

  const addDay = () => {
    setItinerary((prev) => {
      const maxDay = Math.max(...prev.days.map((d) => d.day), 0);
      const next = {
        ...prev,
        days: [
          ...prev.days,
          { day: maxDay + 1, placeIds: [], hotelPlaceId: null },
        ],
      };
      return updateTitleForDays(next);
    });
  };

  const setDayHotel = (day: number, hotelName: string | null) => {
    setItinerary((prev) => {
      const trimmed = hotelName?.trim();
      if (!trimmed) {
        return {
          ...prev,
          days: prev.days.map((d) =>
            d.day === day ? { ...d, hotelPlaceId: null } : d
          ),
        };
      }

      const dayPlan = prev.days.find((d) => d.day === day);
      const existingHotelId = dayPlan?.hotelPlaceId;
      const existingHotel = existingHotelId
        ? prev.places.find((p) => p.id === existingHotelId)
        : null;

      let hotelId: string;
      let places = [...prev.places];

      if (existingHotel) {
        hotelId = existingHotel.id;
        places = places.map((p) =>
          p.id === hotelId
            ? enrichPlace(
                {
                  ...p,
                  name: trimmed,
                  isHotel: true,
                  details: getPlaceDetails(
                    { ...p, name: trimmed, isHotel: true },
                    prev.destination
                  ),
                },
                prev.destination
              )
            : p
        );
      } else {
        hotelId = `hotel-${day}-${Date.now()}`;
        const hotelPlace = enrichPlace(
          {
            id: hotelId,
            name: trimmed,
            confidence: 100,
            isHotel: true,
          },
          prev.destination
        );
        places = [...places, hotelPlace];

        if (canGeocodePlaces()) {
          geocodePlaceName(trimmed, prev.destination).then((coords) => {
            if (!coords) return;
            setItinerary((current) => ({
              ...current,
              places: current.places.map((p) =>
                p.id === hotelId ? { ...p, lat: coords.lat, lng: coords.lng } : p
              ),
            }));
          });
        }
      }

      return {
        ...prev,
        places,
        days: prev.days.map((d) =>
          d.day === day ? { ...d, hotelPlaceId: hotelId } : d
        ),
      };
    });
  };

  return {
    itinerary,
    highlightedPlaceId,
    setHighlightedPlaceId,
    getPlacesForDay,
    getHotelForDay,
    updatePlaceName,
    deletePlace,
    addPlace,
    addActivity,
    updateActivityDuration,
    movePlaceToDay,
    reorderWithinDay,
    addDay,
    setDayHotel,
  };
}
