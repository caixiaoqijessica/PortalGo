"use client";

import {
  Clock,
  DollarSign,
  ExternalLink,
  Flag,
  MapPin,
  Star,
} from "lucide-react";
import type { Place } from "@/lib/types";
import { displayPriceLabel, getPlaceDetails, hasVisitFacts } from "@/lib/place-details";
import { formatDuration } from "@/lib/time-estimate";
import { formatPlaceListLabel } from "@/lib/place-type-label";

type ExtractedPlaceRowProps = {
  place: Place;
  index: number;
  destination: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  onSelect?: () => void;
  /** When set, shows a "wrong place?" button on the photo. Omitted for demo data. */
  onReport?: () => void;
};

export function ExtractedPlaceRow({
  place,
  index,
  destination,
  checked,
  onCheckedChange,
  onSelect,
  onReport,
}: ExtractedPlaceRowProps) {
  const details = place.details ?? getPlaceDetails(place, destination);
  const isSearchLink = !details.officialWebsite;
  const priceLabel = displayPriceLabel(details);
  const listLabel = formatPlaceListLabel(index, details.placeTypes);

  return (
    <div
      className={`glass-card rounded-xl overflow-hidden transition-all ${
        checked ? "ring-2 ring-violet-300 shadow-sm" : "opacity-80 hover:opacity-100"
      }`}
    >
      <div className="relative">
        <button
          type="button"
          onClick={onSelect}
          className="block w-full text-left cursor-pointer"
        >
          {details.photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={details.photoUrl}
              alt=""
              className="w-full aspect-[16/9] min-h-[180px] object-cover bg-violet-100"
            />
          ) : (
            <div className="w-full aspect-[16/9] min-h-[180px] bg-gradient-to-br from-violet-100 to-violet-200 flex items-center justify-center">
              <MapPin className="h-10 w-10 text-violet-400" />
            </div>
          )}
        </button>

        <label className="absolute top-3 left-3 flex items-center gap-2 rounded-lg bg-white/90 backdrop-blur-sm px-2.5 py-1.5 shadow-sm cursor-pointer">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onCheckedChange(e.target.checked)}
            onClick={(e) => e.stopPropagation()}
            className="h-4 w-4 rounded border-violet-300 text-violet-600 focus:ring-violet-500"
            aria-label={`Include ${place.name}`}
          />
          <span className="text-xs font-semibold text-violet-700">Export</span>
        </label>

        {onReport && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReport();
            }}
            className="absolute top-3 right-3 inline-flex items-center gap-1 rounded-lg bg-white/90 backdrop-blur-sm px-2.5 py-1.5 text-xs font-semibold text-violet-600 shadow-sm hover:text-violet-900"
            aria-label={`Report ${place.name} as a wrong place`}
          >
            <Flag className="h-3.5 w-3.5" />
            Wrong place?
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={onSelect}
        className="w-full p-4 space-y-3 cursor-pointer text-left"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-violet-500 tracking-wide uppercase mb-1">
              {listLabel}
            </p>
            <h3 className="font-bold text-violet-950 text-lg">{place.name}</h3>
          </div>
          {details.rating != null && (
            <span className="flex items-center gap-1 text-sm text-amber-600 font-medium shrink-0">
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
              {details.rating}
              {details.reviewCount != null && (
                <span className="text-violet-500 font-normal">
                  ({details.reviewCount.toLocaleString()})
                </span>
              )}
            </span>
          )}
        </div>

        {hasVisitFacts(details) && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="rounded-lg bg-violet-50/80 px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-violet-400">
              Hours
            </p>
            <p className="text-sm font-medium text-violet-900">
              {details.openingHours ?? "—"}
            </p>
            {details.openingDays && (
              <p className="text-xs text-violet-600">{details.openingDays}</p>
            )}
          </div>
          <div className="rounded-lg bg-violet-50/80 px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-violet-400 flex items-center gap-1">
              <DollarSign className="h-3 w-3" />
              Price
            </p>
            <p className="text-sm font-medium text-violet-900">{priceLabel}</p>
          </div>
          <div className="rounded-lg bg-violet-50/80 px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-violet-400 flex items-center gap-1">
              <Clock className="h-3 w-3" />
              Typical visit
            </p>
            <p className="text-sm font-medium text-violet-900">
              {details.typicalDurationMinutes != null
                ? `About ${formatDuration(details.typicalDurationMinutes)}`
                : "—"}
            </p>
          </div>
        </div>
        )}

        {details.whyVisit && (
          <div className="space-y-1">
            <p className="text-base text-violet-800 leading-relaxed">
              {details.whyVisit}
            </p>
            {details.summaryAttribution && (
              <p className="text-[11px] text-violet-400">
                {details.summaryAttribution}
              </p>
            )}
          </div>
        )}

        {details.officialWebsite && (
          <a
            href={details.officialWebsite}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1.5 text-sm text-violet-600 hover:text-violet-800 transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {isSearchLink ? "Search official site" : "Official website"}
          </a>
        )}
      </button>
    </div>
  );
}
