"use client";

import { useEffect } from "react";
import { PlacesView } from "@/components/places/PlacesView";
import { trackEvent } from "@/lib/analytics";
import { rememberSharedFrom, saveItineraryEverywhere } from "@/lib/itinerary-store";
import type { SavedPlan } from "@/lib/plan-store";
import type { Itinerary } from "@/lib/types";

/**
 * A list someone shared, as `/s/{shareId}` shows it. The list is kept in this browser (so it is there
 * next time, and signing in can offer to add it to an account), together with the link it came from.
 */
export function SharedListView({
  shareId,
  itinerary,
  sharedBy,
  plan,
}: {
  shareId: string;
  itinerary: Itinerary;
  sharedBy: string | null;
  plan: SavedPlan | null;
}) {
  useEffect(() => {
    try {
      saveItineraryEverywhere(itinerary);
      rememberSharedFrom(itinerary.id, shareId);
    } catch {
      // Storage full or blocked: the link itself still works.
    }
    trackEvent("list_opened", { source: "shared", is_demo: Boolean(itinerary.isDemo), named: Boolean(sharedBy) });
  }, [itinerary, shareId, sharedBy]);

  return <PlacesView key={itinerary.id} itinerary={itinerary} shared={{ shareId, sharedBy, plan }} />;
}
