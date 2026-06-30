"use client";

import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { Coffee, Plus } from "lucide-react";
import { PlaceCard } from "./PlaceCard";
import { HotelSelector } from "./HotelSelector";
import { DurationChips } from "./DurationChips";
import type { Place } from "@/lib/types";

type EditableDayPlanProps = {
  day: number;
  places: Place[];
  hotel: Place | null;
  destination: string;
  highlightedPlaceId: string | null;
  onHighlight: (id: string) => void;
  onNameChange: (placeId: string, name: string) => void;
  onDelete: (placeId: string) => void;
  onAdd: (name: string) => void;
  onAddActivity: (name: string, durationMinutes: number) => void;
  onUpdateDuration: (placeId: string, minutes: number) => void;
  onSetHotel: (name: string) => void;
  onClearHotel: () => void;
  dragDisabled?: boolean;
};

export function EditableDayPlan({
  day,
  places,
  hotel,
  destination,
  highlightedPlaceId,
  onHighlight,
  onNameChange,
  onDelete,
  onAdd,
  onAddActivity,
  onUpdateDuration,
  onSetHotel,
  onClearHotel,
  dragDisabled,
}: EditableDayPlanProps) {
  const [newPlace, setNewPlace] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [showAddActivity, setShowAddActivity] = useState(false);
  const [activityName, setActivityName] = useState("");
  const [activityDuration, setActivityDuration] = useState(60);

  const { setNodeRef, isOver } = useDroppable({
    id: `day-${day}`,
  });

  const handleAdd = () => {
    if (newPlace.trim()) {
      onAdd(newPlace);
      setNewPlace("");
      setShowAdd(false);
    }
  };

  const handleAddActivity = () => {
    if (activityName.trim()) {
      onAddActivity(activityName, activityDuration);
      setActivityName("");
      setActivityDuration(60);
      setShowAddActivity(false);
    }
  };

  const placeIds = places.map((p) => p.id);

  return (
    <div
      ref={setNodeRef}
      className={`rounded-2xl p-4 transition-colors min-h-[120px] ${
        isOver
          ? "bg-violet-100/60 ring-2 ring-violet-300 ring-dashed"
          : "bg-white/30"
      }`}
    >
      <h3 className="font-bold text-violet-950 flex items-center gap-2 mb-3">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-violet-400 to-pink-400 text-white text-sm">
          {day}
        </span>
        Day {day}
      </h3>

      <div className="mb-3">
        <HotelSelector
          day={day}
          hotel={hotel}
          onSetHotel={onSetHotel}
          onClearHotel={onClearHotel}
        />
      </div>

      <SortableContext items={placeIds} strategy={verticalListSortingStrategy}>
        <div className="space-y-2 min-h-[60px]">
          {places.length === 0 ? (
            <p className="text-sm text-violet-400 text-center py-6 border-2 border-dashed border-violet-200 rounded-xl">
              Drag places here or add new ones
            </p>
          ) : (
            places.map((place) => (
              <PlaceCard
                key={place.id}
                place={place}
                destination={destination}
                onNameChange={(name) => onNameChange(place.id, name)}
                onDelete={() => onDelete(place.id)}
                onUpdateDuration={
                  place.isActivity
                    ? (mins) => onUpdateDuration(place.id, mins)
                    : undefined
                }
                highlighted={highlightedPlaceId === place.id}
                onHighlight={() => onHighlight(place.id)}
                dragDisabled={dragDisabled}
              />
            ))
          )}
        </div>
      </SortableContext>

      {showAdd ? (
        <div className="flex gap-2 mt-3">
          <input
            type="text"
            value={newPlace}
            onChange={(e) => setNewPlace(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            placeholder="Place name…"
            className="flex-1 glass-card rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-violet-300"
            autoFocus
          />
          <button
            type="button"
            onClick={handleAdd}
            className="btn-primary rounded-xl px-4 py-2 text-sm"
          >
            Add
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAdd(false);
              setNewPlace("");
            }}
            className="btn-secondary rounded-xl px-3 py-2 text-sm"
          >
            Cancel
          </button>
        </div>
      ) : showAddActivity ? (
        <div className="mt-3 space-y-3 glass-card rounded-xl p-3">
          <input
            type="text"
            value={activityName}
            onChange={(e) => setActivityName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAddActivity()}
            placeholder="Lunch, Coffee break…"
            className="w-full glass-card rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-orange-300"
            autoFocus
          />
          <DurationChips
            value={activityDuration}
            onChange={setActivityDuration}
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleAddActivity}
              className="btn-primary rounded-xl px-4 py-2 text-sm"
            >
              Add activity
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddActivity(false);
                setActivityName("");
                setActivityDuration(60);
              }}
              className="btn-secondary rounded-xl px-3 py-2 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-4 mt-3">
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="flex items-center gap-2 text-sm font-medium text-violet-600 hover:text-violet-800 transition-colors"
          >
            <Plus className="h-4 w-4" />
            Add a place
          </button>
          <button
            type="button"
            onClick={() => setShowAddActivity(true)}
            className="flex items-center gap-2 text-sm font-medium text-orange-600 hover:text-orange-800 transition-colors"
          >
            <Coffee className="h-4 w-4" />
            Add activity
          </button>
        </div>
      )}
    </div>
  );
}
