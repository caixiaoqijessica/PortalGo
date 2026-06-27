"use client";

import { ExternalLink, Sparkles } from "lucide-react";
import type { Itinerary } from "@/lib/types";

type ItineraryCardProps = {
  itinerary: Itinerary;
};

function confidenceColor(confidence: number): string {
  if (confidence >= 90) return "text-emerald-600";
  if (confidence >= 85) return "text-amber-600";
  return "text-violet-600";
}

export function ItineraryCard({ itinerary }: ItineraryCardProps) {
  const sortedPlaces = [...itinerary.places].sort(
    (a, b) => b.confidence - a.confidence
  );

  return (
    <div className="glass-card-strong rounded-2xl p-5 md:p-6 space-y-5">
      <div>
        <div className="flex items-center gap-2 text-violet-500 text-sm font-semibold mb-1">
          <Sparkles className="h-4 w-4" />
          Your itinerary
        </div>
        <h1 className="text-2xl md:text-3xl font-bold text-violet-950">
          {itinerary.title}
        </h1>
        <a
          href={itinerary.videoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1.5 text-sm text-violet-600 hover:text-violet-800 transition-colors truncate max-w-full"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{itinerary.videoUrl}</span>
        </a>
      </div>

      <div>
        <h2 className="text-sm font-bold uppercase tracking-wider text-violet-500 mb-3">
          Extracted places
        </h2>
        <ul className="space-y-2">
          {sortedPlaces.map((place) => (
            <li
              key={place.id}
              className="flex items-center justify-between text-sm glass-card rounded-lg px-3 py-2"
            >
              <span className="font-medium text-violet-950">{place.name}</span>
              <span className={`font-semibold ${confidenceColor(place.confidence)}`}>
                {place.confidence}%
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
