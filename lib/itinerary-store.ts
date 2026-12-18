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

/**
 * Ids of the lists this browser has saved itself (the ones a person may want to add to an account).
 * Reads only the keys, not the lists.
 */
export function listLocalItineraryIds(): string[] {
  if (typeof window === "undefined") return [];
  const ids: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) ids.push(key.slice(STORAGE_PREFIX.length));
    }
  } catch {
    // Storage blocked: nothing to offer.
  }
  return ids;
}

const SHARED_FROM_KEY = "portalgo:shared-from";

/**
 * Remember that this browser's copy of a list came from a share link, so that signing in later can
 * add it to the account through the link (which lasts as long as it is shared), not the list's own
 * 30-day copy.
 */
export function rememberSharedFrom(listId: string, shareId: string): void {
  if (typeof window === "undefined") return;
  try {
    const map = readSharedFrom();
    map[listId] = shareId;
    localStorage.setItem(SHARED_FROM_KEY, JSON.stringify(map));
  } catch {
    // Storage blocked: the list can still be saved from the link itself.
  }
}

/** listId -> shareId for lists this browser opened from a share link. */
export function readSharedFrom(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SHARED_FROM_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (e): e is [string, string] => typeof e[1] === "string"
      )
    );
  } catch {
    return {};
  }
}

/** Where a list was found. `server`/`supabase` mean it was NOT in this browser's own storage; `account` means the signed-in person's own copy; `shared` means opened from someone's share link. */
export type ItinerarySource = "session" | "local" | "server" | "supabase" | "account" | "shared";

/** The cookie the server sets while a session exists: cheap to check before asking the account route. */
function maybeSignedIn(): boolean {
  return typeof document !== "undefined" && document.cookie.split("; ").includes("pg_signed_in=1");
}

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

  // A signed-in person's own saved copy: lets a list made on another device open here, and outlives
  // the 30-day share link. Only asked when there is a session, so anonymous visitors cost nothing.
  if (maybeSignedIn()) {
    try {
      const response = await fetchWithTimeout(
        `/api/account/lists/${encodeURIComponent(id)}`,
        undefined,
        { timeoutMs: 8_000 }
      );
      if (response.ok) {
        const fromAccount = (await response.json()) as Itinerary;
        saveItineraryEverywhere(fromAccount);
        return { itinerary: fromAccount, source: "account" };
      }
    } catch {
      // Fall through to the optional Supabase copy.
    }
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
