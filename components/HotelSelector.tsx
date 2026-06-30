"use client";

import { useState } from "react";
import { Bed, ChevronDown, ChevronUp, X } from "lucide-react";
import type { Place } from "@/lib/types";

type HotelSelectorProps = {
  day: number;
  hotel: Place | null;
  onSetHotel: (name: string) => void;
  onClearHotel: () => void;
};

export function HotelSelector({
  day,
  hotel,
  onSetHotel,
  onClearHotel,
}: HotelSelectorProps) {
  const [expanded, setExpanded] = useState(false);
  const [hotelName, setHotelName] = useState(hotel?.name ?? "");

  const handleSet = () => {
    if (hotelName.trim()) {
      onSetHotel(hotelName.trim());
      setExpanded(false);
    }
  };

  return (
    <div className="glass-card rounded-xl p-3 border border-indigo-100/80">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between gap-2 text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600">
            <Bed className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-violet-400">Day {day} hotel</p>
            <p className="text-sm font-semibold text-violet-950 truncate">
              {hotel
                ? hotel.name
                : "No hotel — route starts at first attraction"}
            </p>
          </div>
        </div>
        {expanded ? (
          <ChevronUp className="h-4 w-4 text-violet-400 shrink-0" />
        ) : (
          <ChevronDown className="h-4 w-4 text-violet-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="mt-3 flex gap-2">
          <input
            type="text"
            value={hotelName}
            onChange={(e) => setHotelName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSet()}
            placeholder="Hotel name…"
            className="flex-1 glass-card rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-indigo-300"
          />
          <button
            type="button"
            onClick={handleSet}
            className="btn-primary rounded-lg px-3 py-2 text-sm shrink-0"
          >
            Set
          </button>
          {hotel && (
            <button
              type="button"
              onClick={() => {
                onClearHotel();
                setHotelName("");
                setExpanded(false);
              }}
              className="p-2 text-rose-400 hover:bg-rose-50 rounded-lg"
              aria-label="Clear hotel"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
