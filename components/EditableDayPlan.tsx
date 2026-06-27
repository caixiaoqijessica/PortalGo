"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { PlaceCard } from "./PlaceCard";
import type { Place } from "@/lib/types";

type EditableDayPlanProps = {
  day: number;
  places: Place[];
  highlightedPlaceId: string | null;
  onHighlight: (id: string) => void;
  onNameChange: (placeId: string, name: string) => void;
  onDelete: (placeId: string) => void;
  onMove: (placeId: string, direction: "up" | "down") => void;
  onAdd: (name: string) => void;
};

export function EditableDayPlan({
  day,
  places,
  highlightedPlaceId,
  onHighlight,
  onNameChange,
  onDelete,
  onMove,
  onAdd,
}: EditableDayPlanProps) {
  const [newPlace, setNewPlace] = useState("");
  const [showAdd, setShowAdd] = useState(false);

  const handleAdd = () => {
    if (newPlace.trim()) {
      onAdd(newPlace);
      setNewPlace("");
      setShowAdd(false);
    }
  };

  return (
    <div className="space-y-3">
      <h3 className="font-bold text-violet-950 flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-violet-400 to-pink-400 text-white text-sm">
          {day}
        </span>
        Day {day}
      </h3>

      <div className="space-y-2">
        {places.map((place, idx) => (
          <PlaceCard
            key={place.id}
            place={place}
            onNameChange={(name) => onNameChange(place.id, name)}
            onDelete={() => onDelete(place.id)}
            onMoveUp={() => onMove(place.id, "up")}
            onMoveDown={() => onMove(place.id, "down")}
            canMoveUp={idx > 0}
            canMoveDown={idx < places.length - 1}
            highlighted={highlightedPlaceId === place.id}
            onHighlight={() => onHighlight(place.id)}
          />
        ))}
      </div>

      {showAdd ? (
        <div className="flex gap-2">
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
      ) : (
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-2 text-sm font-medium text-violet-600 hover:text-violet-800 transition-colors px-1"
        >
          <Plus className="h-4 w-4" />
          Add a place
        </button>
      )}
    </div>
  );
}
