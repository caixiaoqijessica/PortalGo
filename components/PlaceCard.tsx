"use client";

import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import type { Place } from "@/lib/types";

type PlaceCardProps = {
  place: Place;
  onNameChange: (name: string) => void;
  onDelete: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  highlighted?: boolean;
  onHighlight?: () => void;
};

function confidenceColor(confidence: number): string {
  if (confidence >= 90) return "bg-emerald-100 text-emerald-700";
  if (confidence >= 85) return "bg-amber-100 text-amber-700";
  return "bg-violet-100 text-violet-600";
}

export function PlaceCard({
  place,
  onNameChange,
  onDelete,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
  highlighted,
  onHighlight,
}: PlaceCardProps) {
  return (
    <div
      className={`glass-card rounded-xl p-3 flex items-center gap-2 transition-all ${
        highlighted ? "ring-2 ring-violet-400 shadow-md" : ""
      }`}
      onMouseEnter={onHighlight}
    >
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          onClick={onMoveUp}
          disabled={!canMoveUp}
          className="p-0.5 text-violet-400 hover:text-violet-700 disabled:opacity-30 disabled:cursor-not-allowed"
          aria-label="Move up"
        >
          <ChevronUp className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={!canMoveDown}
          className="p-0.5 text-violet-400 hover:text-violet-700 disabled:opacity-30 disabled:cursor-not-allowed"
          aria-label="Move down"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>

      <input
        type="text"
        value={place.name}
        onChange={(e) => onNameChange(e.target.value)}
        className="flex-1 bg-transparent text-violet-950 font-medium outline-none border-b border-transparent focus:border-violet-300 transition-colors min-w-0"
      />

      <span
        className={`shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full ${confidenceColor(place.confidence)}`}
      >
        {place.confidence}%
      </span>

      <button
        type="button"
        onClick={onDelete}
        className="p-1.5 text-rose-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
        aria-label="Delete place"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}
