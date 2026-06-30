"use client";

import { useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { Plus } from "lucide-react";
import { EditableDayPlan } from "./EditableDayPlan";
import { PlaceCardOverlay } from "./PlaceCard";
import type { Itinerary, Place } from "@/lib/types";

type ItineraryBoardProps = {
  itinerary: Itinerary;
  highlightedPlaceId: string | null;
  onHighlight: (id: string) => void;
  onNameChange: (placeId: string, name: string) => void;
  onDelete: (day: number, placeId: string) => void;
  onAdd: (day: number, name: string) => void;
  onAddActivity: (day: number, name: string, durationMinutes: number) => void;
  onUpdateDuration: (placeId: string, minutes: number) => void;
  onMovePlaceToDay: (
    placeId: string,
    fromDay: number,
    toDay: number,
    toIndex: number
  ) => void;
  onReorderWithinDay: (day: number, placeIds: string[]) => void;
  onAddDay: () => void;
  onSetHotel: (day: number, name: string) => void;
  onClearHotel: (day: number) => void;
  getPlacesForDay: (day: number) => Place[];
  getHotelForDay: (day: number) => Place | null;
  dragDisabled?: boolean;
};

function findDayForPlace(itinerary: Itinerary, placeId: string): number | null {
  for (const day of itinerary.days) {
    if (day.placeIds.includes(placeId)) return day.day;
  }
  return null;
}

export function ItineraryBoard({
  itinerary,
  highlightedPlaceId,
  onHighlight,
  onNameChange,
  onDelete,
  onAdd,
  onAddActivity,
  onUpdateDuration,
  onMovePlaceToDay,
  onReorderWithinDay,
  onAddDay,
  onSetHotel,
  onClearHotel,
  getPlacesForDay,
  getHotelForDay,
  dragDisabled,
}: ItineraryBoardProps) {
  const [activePlace, setActivePlace] = useState<Place | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    })
  );

  const handleDragStart = (event: DragStartEvent) => {
    const place = itinerary.places.find((p) => p.id === event.active.id);
    setActivePlace(place ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActivePlace(null);
    const { active, over } = event;
    if (!over || dragDisabled) return;

    const activeId = active.id as string;
    const overId = over.id as string;

    const fromDay = findDayForPlace(itinerary, activeId);
    if (fromDay === null) return;

    if (overId.startsWith("day-")) {
      const toDay = parseInt(overId.replace("day-", ""), 10);
      const toPlan = itinerary.days.find((d) => d.day === toDay);
      const toIndex = toPlan?.placeIds.length ?? 0;
      if (fromDay !== toDay || toIndex !== itinerary.days.find((d) => d.day === fromDay)?.placeIds.indexOf(activeId)) {
        onMovePlaceToDay(activeId, fromDay, toDay, toIndex);
      }
      return;
    }

    const toDay = findDayForPlace(itinerary, overId);
    if (toDay === null) return;

    const toPlan = itinerary.days.find((d) => d.day === toDay)!;
    const toIndex = toPlan.placeIds.indexOf(overId);
    if (toIndex === -1) return;

    if (fromDay === toDay) {
      const fromPlan = itinerary.days.find((d) => d.day === fromDay)!;
      const fromIndex = fromPlan.placeIds.indexOf(activeId);
      if (fromIndex !== toIndex) {
        onReorderWithinDay(
          fromDay,
          arrayMove(fromPlan.placeIds, fromIndex, toIndex)
        );
      }
    } else {
      onMovePlaceToDay(activeId, fromDay, toDay, toIndex);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div className="space-y-4">
        {itinerary.days.map((dayPlan) => (
          <EditableDayPlan
            key={dayPlan.day}
            day={dayPlan.day}
            places={getPlacesForDay(dayPlan.day)}
            hotel={getHotelForDay(dayPlan.day)}
            destination={itinerary.destination}
            highlightedPlaceId={highlightedPlaceId}
            onHighlight={onHighlight}
            onNameChange={onNameChange}
            onDelete={(placeId) => onDelete(dayPlan.day, placeId)}
            onAdd={(name) => onAdd(dayPlan.day, name)}
            onAddActivity={(name, mins) =>
              onAddActivity(dayPlan.day, name, mins)
            }
            onUpdateDuration={onUpdateDuration}
            onSetHotel={(name) => onSetHotel(dayPlan.day, name)}
            onClearHotel={() => onClearHotel(dayPlan.day)}
            dragDisabled={dragDisabled}
          />
        ))}

        <button
          type="button"
          onClick={onAddDay}
          className="w-full flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-violet-300 py-4 text-sm font-semibold text-violet-600 hover:text-violet-800 hover:border-violet-400 hover:bg-violet-50/50 transition-colors"
        >
          <Plus className="h-4 w-4" />
          Add another day
        </button>
      </div>

      <DragOverlay>
        {activePlace ? (
          <PlaceCardOverlay
            place={activePlace}
            destination={itinerary.destination}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
