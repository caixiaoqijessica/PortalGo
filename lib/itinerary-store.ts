import type { Itinerary } from "./types";
import { fetchWithTimeout } from "./http";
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

export function saveItineraryToLocal(itinerary: Itinerary): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(storageKey(itinerary.id), JSON.stringify(itinerary));
}

export function getItineraryFromLocal(id: string): Itinerary | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(storageKey(id));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Itinerary;
  } catch {
    return null;
  }
}

export function saveItineraryEverywhere(itinerary: Itinerary): void {
  saveItineraryToSession(itinerary);
  saveItineraryToLocal(itinerary);
}

// Persists mock (or future AI-generated) itinerary output locally and optionally to Supabase
export async function saveItinerary(itinerary: Itinerary): Promise<void> {
  saveItineraryEverywhere(itinerary);
  // TODO: When OpenAI/video parsing is wired, save enriched itinerary here before redirect
  try {
    await upsertItineraryToSupabase(itinerary);
  } catch {
    // Supabase is optional for MVP — localStorage is enough for demo share links
  }
}

/** Where a list was found. `server`/`supabase` mean it was NOT in this browser's own storage. */
export type ItinerarySource = "session" | "local" | "server" | "supabase";

export async function getItinerary(id: string): Promise<Itinerary | null> {
  return (await getItineraryWithSource(id))?.itinerary ?? null;
}

export async function getItineraryWithSource(
  id: string
): Promise<{ itinerary: Itinerary; source: ItinerarySource } | null> {
  const fromSession = getItineraryFromSession(id);
  if (fromSession) return { itinerary: fromSession, source: "session" };

  const fromLocal = getItineraryFromLocal(id);
  if (fromLocal) {
    saveItineraryToSession(fromLocal);
    return { itinerary: fromLocal, source: "local" };
  }

  // Server-side copy (Firestore): lets a share link open on another device or browser.
  try {
    const response = await fetchWithTimeout(
      `/api/itineraries/${encodeURIComponent(id)}`,
      undefined,
      { timeoutMs: 8_000 }
    );
    if (response.ok) {
      const fromServer = (await response.json()) as Itinerary;
      saveItineraryEverywhere(fromServer);
      return { itinerary: fromServer, source: "server" };
    }
  } catch {
    // Offline or temporarily unavailable: fall through to the optional Supabase copy.
  }

  try {
    const fromSupabase = await fetchItineraryFromSupabase(id);
    if (fromSupabase) {
      saveItineraryEverywhere(fromSupabase);
      return { itinerary: fromSupabase, source: "supabase" };
    }
  } catch {
    // Fall through to null
  }

  return null;
}
