import type { Itinerary } from "./types";
import { fetchItineraryFromSupabase, upsertItineraryToSupabase } from "./supabase/client";

const STORAGE_PREFIX = "portalgGo:itinerary:";

function storageKey(id: string): string {
  return `${STORAGE_PREFIX}${id}`;
}

export function saveItineraryToSession(itinerary: Itinerary): void {
  if (typeof window === "undefined") return;
  sessionStorage.setItem(storageKey(itinerary.id), JSON.stringify(itinerary));
}

export function getItineraryFromSession(id: string): Itinerary | null {
  if (typeof window === "undefined") return null;
  const raw = sessionStorage.getItem(storageKey(id));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Itinerary;
  } catch {
    return null;
  }
}

// Persists mock (or future AI-generated) itinerary output locally and optionally to Supabase
export async function saveItinerary(itinerary: Itinerary): Promise<void> {
  saveItineraryToSession(itinerary);
  // TODO: When OpenAI/video parsing is wired, save enriched itinerary here before redirect
  try {
    await upsertItineraryToSupabase(itinerary);
  } catch {
    // Supabase is optional for MVP — sessionStorage is enough for demo
  }
}

export async function getItinerary(id: string): Promise<Itinerary | null> {
  const fromSession = getItineraryFromSession(id);
  if (fromSession) return fromSession;

  try {
    const fromSupabase = await fetchItineraryFromSupabase(id);
    if (fromSupabase) {
      saveItineraryToSession(fromSupabase);
      return fromSupabase;
    }
  } catch {
    // Fall through to null
  }

  return null;
}
