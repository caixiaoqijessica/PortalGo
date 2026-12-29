/**
 * Server-side switches for trips (decision 0003).
 *
 * Trips ship dark, as accounts did: no trips route answers until NEXT_PUBLIC_TRIPS_ENABLED is on
 * (public because pages will need to know whether to show trips; the server checks the same value).
 * They also need accounts, since every trip belongs to one, and trip storage: Supabase, or demo
 * mode's in-memory stand-in. Server only.
 */
import { accountsEnabled } from "../auth/config";
import { isSupabaseAdminConfigured } from "../supabase/admin";

/** "preview": everything works for whoever has the address, but nothing links to it (lib/trips/client-config.ts). */
const ON_VALUES = new Set(["1", "true", "yes", "on", "preview"]);

type Env = Record<string, string | undefined>;

export function tripsEnabled(env: Env = process.env): boolean {
  const flag = ON_VALUES.has((env.NEXT_PUBLIC_TRIPS_ENABLED ?? "").trim().toLowerCase());
  return flag && accountsEnabled(env) && isSupabaseAdminConfigured();
}

/**
 * Trips one account may start, plus batches of videos it may add, per UTC hour. A brake on
 * scripts, far above what a person planning a trip does.
 */
export function tripWritesPerHour(env: Env = process.env): number {
  return positiveInt(env.TRIPS_WRITES_PER_HOUR, 60);
}

/**
 * Trip videos processed for one account per UTC month; saved results don't count. A placeholder
 * until the cost per video is measured (decision 0003).
 */
export function tripVideosPerMonth(env: Env = process.env): number {
  return positiveInt(env.TRIP_VIDEOS_PER_MONTH, 60);
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}
