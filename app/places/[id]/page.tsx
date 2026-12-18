"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { MapPin } from "lucide-react";
import { PlacesView } from "@/components/places/PlacesView";
import { getItineraryWithSource } from "@/lib/itinerary-store";
import { trackEvent } from "@/lib/analytics";
import type { Itinerary } from "@/lib/types";

/** `/places/{id}`: a list this browser made (or can find: its 30-day server copy, or the account's copy). */
export default function PlacesPage() {
  const params = useParams();
  const id = params.id as string;

  const [loaded, setLoaded] = useState<Itinerary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const found = await getItineraryWithSource(id);
      const data = found?.itinerary ?? null;
      if (cancelled) return;

      if (!data || data.goal !== "places") {
        setLoaded(null);
      } else {
        setLoaded(data);
        // `server` / `supabase` = the list was not in this browser: opened on another device,
        // from a shared link, or after clearing storage. Evidence for needing saved lists.
        trackEvent("list_opened", {
          source: found?.source ?? "unknown",
          is_demo: Boolean(data.isDemo),
        });
      }
      setLoading(false);
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) {
    return (
      <main className="flex-1 flex items-center justify-center min-h-[50vh]">
        <p className="text-violet-600 animate-pulse font-medium">Loading places…</p>
      </main>
    );
  }

  if (!loaded) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
        <MapPin className="h-12 w-12 text-violet-300 mb-4" />
        <h1 className="text-2xl font-bold text-violet-950 mb-2">Places not found</h1>
        <p className="text-violet-600 mb-6 max-w-md">
          This link may have expired or was created as an itinerary instead.
        </p>
        <Link href="/" className="btn-primary rounded-full px-6 py-3">
          Back to home
        </Link>
      </main>
    );
  }

  return <PlacesView key={loaded.id} itinerary={loaded} />;
}
