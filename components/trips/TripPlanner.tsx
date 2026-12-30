"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, Map as MapIcon, Pencil } from "lucide-react";
import { GoogleMapsExportModal } from "@/components/GoogleMapsExportModal";
import { MapPreview } from "@/components/MapPreview";
import { Toast, useToast } from "@/components/ui/Toast";
import { refreshSession } from "@/hooks/useSession";
import { trackEvent } from "@/lib/analytics";
import { changeTrip, fetchTrip, ratePlace, removeMember, removePlace, removeTrip } from "@/lib/trips/client";
import { tripDates } from "@/lib/trips/dates";
import { can } from "@/lib/trips/rules";
import type { PlaceRating, TripFields, TripView } from "@/lib/trips/types";
import { placeOrder, withVote, type PlaceView } from "@/lib/trips/votes";
import type { Place } from "@/lib/types";
import { PeoplePanel } from "./PeoplePanel";
import { PlaceVoteCard } from "./PlaceVoteCard";
import { TripForm } from "./TripForm";
import { TripGate, Working } from "./TripGate";
import { VideosPanel } from "./VideosPanel";

/** How often the page looks again: quickly while videos are processing, slowly for friends' votes. */
const IMPORTING_MS = 4_000;
const TOGETHER_MS = 20_000;

export function TripPlanner({ id }: { id: string }) {
  return (
    <TripGate>
      <LoadTrip id={id} />
    </TripGate>
  );
}

const signedOut = () => void refreshSession();

function LoadTrip({ id }: { id: string }) {
  const [trip, setTrip] = useState<TripView | null>(null);
  const [problem, setProblem] = useState<{ status: number; message: string } | null>(null);
  /** Counts this person's own changes, so an answer from before one never overwrites it. */
  const changes = useRef(0);

  const load = useCallback(async () => {
    const before = changes.current;
    const r = await fetchTrip(id);
    if (r.ok) {
      if (changes.current !== before) return;
      setProblem(null);
      // Keep the same object when nothing changed, so the map and the list stay still.
      setTrip((old) => (old && JSON.stringify(old) === JSON.stringify(r.trip) ? old : r.trip));
      return;
    }
    if (r.unauthenticated) return signedOut();
    setProblem({ status: r.status, message: r.message });
    // Deleted, or this person was taken off it: stop showing what they may no longer see.
    if (r.status === 404) setTrip(null);
  }, [id]);

  useEffect(() => {
    void (async () => load())();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const importing = trip?.sources.some((s) => s.status === "queued" || s.status === "processing") ?? false;
  const every = importing ? IMPORTING_MS : (trip?.members.length ?? 0) > 1 ? TOGETHER_MS : null;
  useEffect(() => {
    if (!every) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, every);
    return () => clearInterval(timer);
  }, [every, load]);

  const vote = useCallback(
    async (placeId: string, rating: PlaceRating | null): Promise<string | null> => {
      const show = (value: PlaceRating | null) =>
        setTrip((old) => {
          const me = old?.members.find((m) => m.you)?.key;
          return old && me ? { ...old, votes: withVote(old.votes, placeId, me, value) } : old;
        });
      changes.current++;
      show(rating);
      const r = await ratePlace(id, placeId, rating);
      changes.current++;
      if (r.ok) {
        if (rating) trackEvent("trip_place_voted", { rating });
        return null;
      }
      if (r.unauthenticated) signedOut();
      // Show what the server has, whatever else was tapped meanwhile.
      void load();
      return r.message;
    },
    [id, load]
  );

  if (!trip) {
    return (
      <main className="flex min-h-[50vh] flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
        {problem ? (
          <>
            <h1 className="text-2xl font-bold text-violet-950">
              {problem.status === 404 ? "We can't find this trip" : "We couldn't open this trip"}
            </h1>
            <p className="max-w-md text-violet-700">
              {problem.status === 404 ? "It may have been deleted, or you're no longer on it." : problem.message}
            </p>
            {problem.status === 404 ? (
              <Link href="/trips" className="btn-primary rounded-full px-6 py-3">My trips</Link>
            ) : (
              <button type="button" onClick={() => void load()} className="btn-primary rounded-full px-6 py-3">Try again</button>
            )}
          </>
        ) : (
          <Working>Opening your trip…</Working>
        )}
      </main>
    );
  }
  return <Planner trip={trip} reload={() => void load()} onVote={vote} />;
}

function Planner({
  trip,
  reload,
  onVote,
}: {
  trip: TripView;
  reload: () => void;
  onVote: (placeId: string, rating: PlaceRating | null) => Promise<string | null>;
}) {
  const me = trip.members.find((m) => m.you)?.key ?? "";
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<PlaceView>("all");
  // The order a view had when it was opened. Voting must not move or hide cards under a finger, so
  // the list is only put in order again when a view is chosen or the trip's places change.
  const ids = trip.places.map((p) => p.id).join();
  const [listed, setListed] = useState(() => ({ ids, order: placeOrder(trip.places, trip.votes, "all", me) }));
  if (listed.ids !== ids) setListed({ ids, order: placeOrder(trip.places, trip.votes, view, me) });

  const [selected, setSelected] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const toast = useToast();
  const mapRef = useRef<HTMLDivElement>(null);

  const byId = useMemo(() => new Map(trip.places.map((p) => [p.id, p])), [trip.places]);
  const pins = useMemo<Place[]>(
    () =>
      trip.places.map((p) => ({
        id: p.id,
        name: p.name,
        confidence: 100,
        lat: p.lat ?? undefined,
        lng: p.lng ?? undefined,
        details: { ...p.details, googlePlaceId: p.googlePlaceId ?? undefined },
      })),
    [trip.places]
  );
  const shown = pins.filter((p) => listed.order.includes(p.id));
  const hasPins = pins.some((p) => p.lat !== undefined);
  const todo = trip.places.filter((p) => !trip.votes[p.id]?.[me]).length;
  const canVote = can(trip.role, "rate");
  const canEdit = can(trip.role, "edit");

  function choose(next: PlaceView) {
    setView(next);
    setListed({ ids, order: placeOrder(trip.places, trip.votes, next, me) });
  }

  async function vote(placeId: string, rating: PlaceRating | null) {
    const problem = await onVote(placeId, rating);
    setVoteError(problem && `Your vote wasn't saved. ${problem}`);
  }

  async function remove(placeId: string) {
    setVoteError(null);
    const r = await removePlace(trip.id, placeId);
    if (!r.ok) {
      if (r.unauthenticated) signedOut();
      // Someone else already removed it: the reload below shows that.
      if (r.status !== 404) setVoteError(`The place wasn't removed. ${r.message}`);
    }
    reload();
  }

  function showOnMap(placeId: string) {
    setSelected(placeId);
    setMapOpen(true);
    requestAnimationFrame(() => mapRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }

  function showInList(placeId: string) {
    setSelected(placeId);
    if (!listed.order.includes(placeId)) choose("all");
    requestAnimationFrame(() => document.getElementById(`place-${placeId}`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  }

  async function save(fields: Partial<TripFields>): Promise<string | null> {
    const r = await changeTrip(trip.id, fields);
    if (!r.ok) {
      if (r.unauthenticated) signedOut();
      return r.message;
    }
    setEditing(false);
    reload();
    return null;
  }

  const views: Array<{ value: PlaceView; label: string }> = [
    { value: "all", label: `All (${trip.places.length})` },
    ...(canVote ? [{ value: "todo" as const, label: `To vote on (${todo})` }] : []),
    { value: "top", label: "Top picks" },
  ];

  return (
    <main className="flex-1 px-4 py-6 md:py-10">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="space-y-2 pr-12">
          <Link href="/trips" className="inline-flex items-center gap-1 py-1 text-sm font-semibold text-violet-700 underline">
            <ArrowLeft className="h-4 w-4" aria-hidden /> My trips
          </Link>
          <h1 className="text-3xl font-bold text-violet-950 [overflow-wrap:anywhere]">{trip.name}</h1>
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-violet-700">
            {[trip.destination, tripDates(trip.startDate, trip.dayCount)].filter(Boolean).join(" · ") || "No dates yet"}
            {canEdit && !editing && (
              <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 py-1 font-semibold underline">
                <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
              </button>
            )}
          </p>
          <p className="flex gap-4 text-sm font-semibold text-violet-800 lg:hidden">
            <a href="#videos" className="py-1 underline">{canEdit ? "Add videos" : "Videos"}</a>
            <a href="#people" className="py-1 underline">{trip.role === "owner" ? "Invite friends" : "People"}</a>
          </p>
        </header>

        {editing && (
          <section className="glass-card-strong max-w-3xl rounded-2xl p-5" aria-label="Edit trip">
            <TripForm initial={trip} submitLabel="Save" onSubmit={save} onCancel={() => setEditing(false)} />
          </section>
        )}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
          <section className="min-w-0 space-y-4" aria-labelledby="places-heading">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="places-heading" className="text-xl font-bold text-violet-950">Places</h2>
              <div className="flex flex-wrap gap-2">
                {hasPins && (
                  <button type="button" aria-expanded={mapOpen} onClick={() => setMapOpen((v) => !v)} className="btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm">
                    <MapIcon className="h-4 w-4" aria-hidden /> {mapOpen ? "Hide map" : "Show map"}
                  </button>
                )}
                {shown.length > 0 && (
                  <button type="button" onClick={() => setExportOpen(true)} className="btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm">
                    <Download className="h-4 w-4" aria-hidden /> Save {view === "all" ? "all" : `these ${shown.length}`} to Google Maps
                  </button>
                )}
              </div>
            </div>

            {mapOpen && hasPins && (
              <div ref={mapRef} className="scroll-mt-4">
                <MapPreview places={pins} destination={trip.destination ?? ""} highlightedPlaceId={selected} onPinClick={showInList} showRoute={false} />
              </div>
            )}

            {trip.places.length === 0 ? (
              <p className="glass-card-strong rounded-2xl p-6 text-center text-violet-800">
                {trip.sources.length === 0
                  ? "Add videos and every place they mention appears here, ready to vote on."
                  : "No places yet. They appear here as each video finishes."}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Which places to show">
                  {views.map(({ value, label }) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={view === value}
                      onClick={() => choose(value)}
                      className={`min-h-10 rounded-full border px-4 text-sm font-semibold ${
                        view === value ? "border-violet-800 bg-violet-800 text-white" : "border-violet-200 bg-white text-violet-800"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {voteError && <p className="text-sm font-medium text-rose-600" role="alert">{voteError}</p>}
                {listed.order.length === 0 ? (
                  <p className="glass-card-strong rounded-2xl p-6 text-center text-violet-800">
                    {view === "top" ? "No picks yet. Places more people want than skip appear here." : "You've voted on everything."}
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {listed.order.map((placeId) => {
                      const place = byId.get(placeId);
                      return place ? (
                        <PlaceVoteCard
                          key={placeId}
                          place={place}
                          destination={trip.destination}
                          votes={trip.votes[placeId] ?? {}}
                          members={trip.members}
                          canVote={canVote}
                          highlighted={selected === placeId}
                          onVote={(rating) => void vote(placeId, rating)}
                          onRemove={canEdit ? () => void remove(placeId) : undefined}
                          onShowOnMap={place.lat != null && place.lng != null ? () => showOnMap(placeId) : undefined}
                        />
                      ) : null;
                    })}
                  </ul>
                )}
              </>
            )}
          </section>

          <div className="space-y-5">
            <VideosPanel tripId={trip.id} sources={trip.sources} canEdit={canEdit} onChanged={reload} onSignedOut={signedOut} />
            <PeoplePanel trip={trip} onChanged={reload} onSignedOut={signedOut} />
          </div>
        </div>

        <EndTrip trip={trip} />
      </div>

      <GoogleMapsExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        places={shown}
        destination={trip.destination ?? ""}
        listName={trip.name}
        onSuccess={(message) => toast.show(message)}
      />
      <Toast message={toast.message} visible={toast.visible} onHide={toast.hide} />
    </main>
  );
}

/** Deleting the trip (its owner) or leaving it (everyone else). */
function EndTrip({ trip }: { trip: TripView }) {
  const router = useRouter();
  const owner = trip.role === "owner";
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function end() {
    setBusy(true);
    const r = owner ? await removeTrip(trip.id) : await removeMember(trip.id, "me");
    if (r.ok) return router.push("/trips");
    setBusy(false);
    if (r.unauthenticated) signedOut();
    setError(r.message);
  }

  return (
    <footer className="border-t border-violet-200 pt-4 text-sm text-violet-800">
      {asking ? (
        <p className="flex flex-wrap items-center gap-3">
          {owner
            ? "Delete this trip for everyone, with its places and votes? This can't be undone."
            : "Leave this trip? Your votes are removed."}
          <button type="button" disabled={busy} onClick={() => void end()} className="rounded-full bg-rose-600 px-5 py-2 font-semibold text-white disabled:opacity-60">
            {owner ? "Delete trip" : "Leave trip"}
          </button>
          <button type="button" onClick={() => setAsking(false)} className="py-2 underline">Cancel</button>
        </p>
      ) : (
        <button type="button" onClick={() => setAsking(true)} className="py-2 text-rose-700 underline">
          {owner ? "Delete trip" : "Leave trip"}
        </button>
      )}
      {error && <p className="font-medium text-rose-600" role="alert">{error}</p>}
    </footer>
  );
}
