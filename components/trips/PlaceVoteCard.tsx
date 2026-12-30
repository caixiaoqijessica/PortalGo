"use client";

import { useState } from "react";
import { ExternalLink, Heart, HelpCircle, MapPin, Star, X } from "lucide-react";
import type { PlaceDetails } from "@/lib/types";
import { displayPriceLabel } from "@/lib/place-details";
import { formatDuration } from "@/lib/time-estimate";
import type { PlaceRating, TripMember, TripPlace } from "@/lib/trips/types";
import { memberName, tripPlaceMapUrl } from "@/lib/trips/words";

const CHOICES = [
  { rating: "want", label: "Want", Icon: Heart, on: "border-emerald-600 bg-emerald-600 text-white" },
  { rating: "maybe", label: "Maybe", Icon: HelpCircle, on: "border-amber-600 bg-amber-100 text-amber-900" },
  { rating: "skip", label: "Skip", Icon: X, on: "border-violet-800 bg-violet-800 text-white" },
] as const;

/** One place on a trip: what it is, this member's vote, and how everyone else voted. */
export function PlaceVoteCard({
  place,
  destination,
  votes,
  members,
  canVote,
  highlighted,
  onVote,
  onShowOnMap,
  onRemove,
}: {
  place: TripPlace;
  destination: string | null;
  /** Member key -> rating. */
  votes: Record<string, PlaceRating>;
  members: TripMember[];
  canVote: boolean;
  highlighted: boolean;
  onVote: (rating: PlaceRating | null) => void;
  /** Absent when the place has no position. */
  onShowOnMap?: () => void;
  /** Absent when this member can't change the trip. */
  onRemove?: () => void;
}) {
  const details = place.details as PlaceDetails;
  const [photoFailed, setPhotoFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const mine = votes[members.find((m) => m.you)?.key ?? ""];
  const price = displayPriceLabel(details);
  const facts = [
    details.openingHours,
    price !== "—" ? price : null,
    details.typicalDurationMinutes ? `about ${formatDuration(details.typicalDurationMinutes)}` : null,
    place.seenIn > 1 ? `in ${place.seenIn} of your videos` : null,
  ].filter(Boolean);
  const said = members.length > 1
    ? CHOICES.map(({ rating, label }) => ({
        label,
        who: members.filter((m) => votes[m.key] === rating).map((m) => memberName(m)),
      })).filter((c) => c.who.length > 0)
    : [];

  return (
    <li
      id={`place-${place.id}`}
      className={`glass-card-strong scroll-mt-20 rounded-2xl p-4 ${highlighted ? "ring-2 ring-violet-400" : ""}`}
    >
      <div className="flex gap-3">
        {details.photoUrl && !photoFailed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={details.photoUrl}
            alt=""
            loading="lazy"
            onError={() => setPhotoFailed(true)}
            className="h-20 w-20 shrink-0 rounded-xl bg-violet-100 object-cover"
          />
        ) : (
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-xl bg-violet-100">
            <MapPin className="h-6 w-6 text-violet-400" aria-hidden />
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-bold text-violet-950 [overflow-wrap:anywhere]">{place.name}</h3>
          <p className="text-sm text-violet-700">
            {details.rating != null && (
              <span className="mr-2 inline-flex items-center gap-1 font-semibold text-amber-700">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden />
                {details.rating}
              </span>
            )}
            {facts.join(" · ")}
          </p>
          <p className="flex flex-wrap gap-x-4 text-sm font-semibold text-violet-700">
            {onShowOnMap && (
              <button type="button" onClick={onShowOnMap} className="py-1 underline">Show on map</button>
            )}
            <a href={tripPlaceMapUrl(place, destination)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 py-1 underline">
              Google Maps <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
            {onRemove && !asking && (
              <button type="button" onClick={() => setAsking(true)} aria-label={`Remove ${place.name}`} className="py-1 underline">Remove</button>
            )}
          </p>
          {onRemove && asking && (
            <p className="flex flex-wrap items-center gap-x-4 text-sm text-violet-900">
              Remove this place for everyone, with its votes?
              <button type="button" onClick={onRemove} className="py-1 font-semibold text-rose-700 underline">Remove</button>
              <button type="button" onClick={() => setAsking(false)} className="py-1 underline">Cancel</button>
            </p>
          )}
        </div>
      </div>

      {details.whyVisit && <p className="mt-2 text-sm leading-relaxed text-violet-800">{details.whyVisit}</p>}

      {canVote && (
        <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label={`Your vote on ${place.name}`}>
          {CHOICES.map(({ rating, label, Icon, on }) => {
            const chosen = mine === rating;
            return (
              <button
                key={rating}
                type="button"
                aria-pressed={chosen}
                onClick={() => onVote(chosen ? null : rating)}
                className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border-2 px-2 text-sm font-semibold ${
                  chosen ? on : "border-violet-200 bg-white text-violet-800 hover:border-violet-400"
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden /> {label}
              </button>
            );
          })}
        </div>
      )}

      {said.length > 0 && (
        <p className="mt-2 text-sm text-violet-700" data-testid="who-voted">
          {said.map((c, i) => (
            <span key={c.label}>
              {i > 0 && " · "}
              <strong className="font-semibold">{c.label}:</strong> {c.who.join(", ")}
            </span>
          ))}
        </p>
      )}
    </li>
  );
}
