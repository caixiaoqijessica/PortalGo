"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Clock,
  DollarSign,
  ExternalLink,
  GripVertical,
  MapPin,
  Star,
  Trash2,
  Utensils,
} from "lucide-react";
import type { Place } from "@/lib/types";
import { displayPriceLabel, getPlaceDetails, hasVisitFacts } from "@/lib/place-details";
import { formatDuration } from "@/lib/time-estimate";
import { DurationChips } from "./DurationChips";

type PlaceCardProps = {
  place: Place;
  destination: string;
  onNameChange: (name: string) => void;
  onDelete: () => void;
  onUpdateDuration?: (minutes: number) => void;
  highlighted?: boolean;
  onHighlight?: () => void;
  dragDisabled?: boolean;
};

function confidenceColor(confidence: number): string {
  if (confidence >= 90) return "bg-emerald-100 text-emerald-700";
  if (confidence >= 85) return "bg-amber-100 text-amber-700";
  return "bg-violet-100 text-violet-600";
}

export function PlaceCard({
  place,
  destination,
  onNameChange,
  onDelete,
  onUpdateDuration,
  highlighted,
  onHighlight,
  dragDisabled,
}: PlaceCardProps) {
  const details = place.details ?? getPlaceDetails(place, destination);
  const priceLabel = displayPriceLabel(details);
  const isSearchLink =
    place.id.startsWith("custom") || place.id.startsWith("hotel");

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: place.id,
    disabled: dragDisabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const duration =
    place.customDurationMinutes ?? details.typicalDurationMinutes ?? 60;

  if (place.isActivity) {
    return (
      <div
        ref={setNodeRef}
        style={style}
        className={`glass-card rounded-xl p-4 border border-orange-100/80 transition-all ${
          highlighted ? "ring-2 ring-orange-300 shadow-md" : ""
        } ${isDragging ? "z-50 shadow-xl" : ""}`}
        onMouseEnter={onHighlight}
      >
        <div className="flex gap-3">
          {!dragDisabled && (
            <button
              type="button"
              className="mt-1 shrink-0 cursor-grab active:cursor-grabbing text-orange-400 hover:text-orange-600 touch-none"
              aria-label="Drag to reorder"
              {...attributes}
              {...listeners}
            >
              <GripVertical className="h-5 w-5" />
            </button>
          )}
          <div className="flex-1 min-w-0 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <input
                  type="text"
                  value={place.name}
                  onChange={(e) => onNameChange(e.target.value)}
                  className="w-full bg-transparent text-violet-950 font-bold text-base outline-none border-b border-transparent focus:border-orange-300 transition-colors"
                />
                <span className="inline-flex items-center gap-1 mt-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">
                  <Utensils className="h-3 w-3" />
                  Activity
                </span>
              </div>
              <button
                type="button"
                onClick={onDelete}
                className="p-1.5 text-rose-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors shrink-0"
                aria-label="Delete activity"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <div>
              <p className="text-xs text-violet-500 font-medium mb-2 flex items-center gap-1">
                <Clock className="h-3 w-3" />
                Duration
              </p>
              {onUpdateDuration && (
                <DurationChips value={duration} onChange={onUpdateDuration} />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`glass-card rounded-xl p-4 transition-all ${
        highlighted ? "ring-2 ring-violet-400 shadow-md" : ""
      } ${isDragging ? "z-50 shadow-xl" : ""}`}
      onMouseEnter={onHighlight}
    >
      <div className="flex gap-3">
        {!dragDisabled && (
          <button
            type="button"
            className="mt-1 shrink-0 cursor-grab active:cursor-grabbing text-violet-400 hover:text-violet-600 touch-none"
            aria-label="Drag to reorder"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="h-5 w-5" />
          </button>
        )}

        {details.photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={details.photoUrl}
            alt=""
            className="aspect-video w-20 shrink-0 rounded-lg object-cover bg-violet-100 hidden sm:block"
          />
        ) : (
          !place.isHotel && (
            <div className="aspect-video w-20 shrink-0 rounded-lg bg-gradient-to-br from-violet-100 to-violet-200 flex items-center justify-center hidden sm:flex">
              <MapPin className="h-4 w-4 text-violet-400" />
            </div>
          )
        )}

        <div className="flex-1 min-w-0 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0">
              <input
                type="text"
                value={place.name}
                onChange={(e) => onNameChange(e.target.value)}
                className="w-full bg-transparent text-violet-950 font-bold text-base outline-none border-b border-transparent focus:border-violet-300 transition-colors"
              />
              <div className="flex flex-wrap items-center gap-2 mt-1">
                {details.rating != null && (
                  <span className="inline-flex items-center gap-1 text-sm font-semibold text-amber-600">
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                    {details.rating}
                    {details.reviewCount != null && (
                      <span className="text-violet-400 font-normal text-xs">
                        ({details.reviewCount.toLocaleString()})
                      </span>
                    )}
                  </span>
                )}
                <span
                  className={`text-xs font-semibold px-2 py-0.5 rounded-full ${confidenceColor(place.confidence)}`}
                >
                  AI {place.confidence}%
                </span>
                {place.isHotel && (
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                    Hotel
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onDelete}
              className="p-1.5 text-rose-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors shrink-0"
              aria-label="Delete place"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>

          {!place.isHotel && hasVisitFacts(details) && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="glass-card rounded-lg px-2.5 py-2">
                <p className="text-violet-400 font-medium">Hours</p>
                <p className="text-violet-900 font-semibold">
                  {details.openingHours ?? "—"}
                </p>
                {details.openingDays && (
                  <p className="text-violet-500">{details.openingDays}</p>
                )}
              </div>
              <div className="glass-card rounded-lg px-2.5 py-2">
                <p className="text-violet-400 font-medium flex items-center gap-1">
                  <DollarSign className="h-3 w-3" /> Price
                </p>
                <p className="text-violet-900 font-semibold">{priceLabel}</p>
              </div>
              <div className="glass-card rounded-lg px-2.5 py-2">
                <p className="text-violet-400 font-medium flex items-center gap-1">
                  <Clock className="h-3 w-3" /> Typical visit
                </p>
                <p className="text-violet-900 font-semibold">
                  {details.typicalDurationMinutes != null
                    ? `About ${formatDuration(details.typicalDurationMinutes)}`
                    : "—"}
                </p>
              </div>
            </div>
          )}

          {details.whyVisit && (
            <p className="text-sm text-violet-600/90 leading-relaxed">
              {details.whyVisit}
            </p>
          )}

          {details.officialWebsite && (
            <a
              href={details.officialWebsite}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-violet-600 hover:text-violet-800 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {isSearchLink ? "Search official site" : "Official website"}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

export function PlaceCardOverlay({
  place,
  destination,
}: {
  place: Place;
  destination: string;
}) {
  if (place.isActivity) {
    return (
      <div className="glass-card-strong rounded-xl p-4 shadow-2xl ring-2 ring-orange-300 w-full max-w-md">
        <p className="font-bold text-violet-950">{place.name}</p>
        <p className="text-sm text-orange-600 mt-1">Activity</p>
      </div>
    );
  }

  const details = place.details ?? getPlaceDetails(place, destination);
  return (
    <div className="glass-card-strong rounded-xl p-4 shadow-2xl ring-2 ring-violet-300 w-full max-w-md">
      <p className="font-bold text-violet-950">{place.name}</p>
      <p className="text-sm text-violet-500 mt-1 flex items-center gap-1">
        <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
        {details.rating}
      </p>
    </div>
  );
}
