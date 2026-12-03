/**
 * The demo's in-memory stores, created and seeded once per server process.
 *
 * They live on `globalThis` rather than in module scope because a framework may load a module more
 * than once (per route bundle, or after a hot reload); a plain module variable would give every
 * route its own empty copy. Everything is lost when the server stops, which is the point: a demo
 * starts from the same known state every time.
 */
import { MemoryFirestore } from "./memory-firestore";
import { MemorySupabase } from "./memory-supabase";
import { buildDemoData, buildIncident, loadDemoData } from "./seed";

export type DemoStores = { db: MemoryFirestore; supabase: MemorySupabase; seededAt: string };

const KEY = "__portalgoDemoStores";

function holder(): Record<string, DemoStores | undefined> {
  return globalThis as unknown as Record<string, DemoStores | undefined>;
}

export function getDemoStores(): DemoStores {
  let stores = holder()[KEY];
  if (!stores) {
    const now = new Date();
    stores = { db: new MemoryFirestore(), supabase: new MemorySupabase(), seededAt: now.toISOString() };
    loadDemoData(stores.db, stores.supabase, buildDemoData(now));
    holder()[KEY] = stores;
  }
  return stores;
}

/** Back to the starting data (and the quiet, healthy baseline). */
export function resetDemoData(now: Date = new Date()): void {
  const stores = getDemoStores();
  stores.db.clear();
  stores.supabase.clear();
  loadDemoData(stores.db, stores.supabase, buildDemoData(now));
  stores.seededAt = now.toISOString();
}

/** Replay the geocoding outage so the console's banner has something real to show. Returns the runs added. */
export function injectDemoIncident(now: Date = new Date()): number {
  const runs = buildIncident(now);
  getDemoStores().supabase.load("generation_runs", runs);
  return runs.length;
}
