"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Users } from "lucide-react";
import { refreshSession } from "@/hooks/useSession";
import { trackEvent } from "@/lib/analytics";
import { fetchTrips, startTrip } from "@/lib/trips/client";
import { tripDates } from "@/lib/trips/dates";
import type { TripFields, TripSummary } from "@/lib/trips/types";
import { TripForm } from "./TripForm";
import { TripGate, Working } from "./TripGate";

export function TripsHome() {
  return (
    <TripGate>
      <Trips />
    </TripGate>
  );
}

type Loaded = { status: "loading" } | { status: "ready"; trips: TripSummary[] } | { status: "error"; message: string };

function Trips() {
  const router = useRouter();
  const [data, setData] = useState<Loaded>({ status: "loading" });
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    const r = await fetchTrips();
    if (r.ok) return setData({ status: "ready", trips: r.trips });
    if (r.unauthenticated) return void refreshSession();
    setData({ status: "error", message: r.message });
  }, []);

  useEffect(() => {
    void (async () => load())();
  }, [load]);

  async function start(fields: Partial<TripFields>): Promise<string | null> {
    const r = await startTrip(fields);
    if (!r.ok) {
      if (r.unauthenticated) void refreshSession();
      return r.message;
    }
    trackEvent("trip_started");
    router.push(`/trips/${r.trip.id}`);
    return null;
  }

  const none = data.status === "ready" && data.trips.length === 0;
  return (
    <main className="flex-1 px-4 py-10 md:py-16">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3 pr-12 md:pr-0">
          <h1 className="text-3xl font-bold text-violet-950">My trips</h1>
          {data.status === "ready" && !none && !starting && (
            <button type="button" onClick={() => setStarting(true)} className="btn-primary inline-flex items-center gap-2 rounded-full px-5 py-2.5">
              <Plus className="h-4 w-4" aria-hidden /> New trip
            </button>
          )}
        </header>

        {data.status === "loading" && <Working>Loading your trips…</Working>}
        {data.status === "error" && (
          <p className="text-sm text-rose-600" role="alert">
            {data.message}{" "}
            <button type="button" className="underline" onClick={() => void load()}>Try again</button>
          </p>
        )}

        {(none || starting) && (
          <section className="glass-card-strong space-y-4 rounded-2xl p-5" aria-labelledby="new-trip">
            <div className="space-y-1">
              <h2 id="new-trip" className="text-lg font-bold text-violet-950">{none ? "Start your first trip" : "New trip"}</h2>
              <p className="text-sm text-violet-700">
                Add all the videos you saved, see every place in one list, and vote on them with your friends.
              </p>
            </div>
            <TripForm submitLabel="Start trip" onSubmit={start} onCancel={none ? undefined : () => setStarting(false)} />
          </section>
        )}

        {data.status === "ready" && data.trips.length > 0 && (
          <ul className="space-y-3">
            {data.trips.map((trip) => (
              <li key={trip.id}>
                <Link href={`/trips/${trip.id}`} className="glass-card-strong block rounded-2xl p-4 hover:bg-white">
                  <p className="truncate font-semibold text-violet-950">{trip.name}</p>
                  <p className="truncate text-sm text-violet-600">
                    {[trip.destination, tripDates(trip.startDate, trip.dayCount)].filter(Boolean).join(" · ") || "No dates yet"}
                  </p>
                  {trip.role !== "owner" && (
                    <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">
                      <Users className="h-3 w-3" aria-hidden /> A friend&apos;s trip
                    </p>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
