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

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

type Env = Record<string, string | undefined>;

export function tripsEnabled(env: Env = process.env): boolean {
  const flag = TRUE_VALUES.has((env.NEXT_PUBLIC_TRIPS_ENABLED ?? "").trim().toLowerCase());
  return flag && accountsEnabled(env) && isSupabaseAdminConfigured();
}

/**
 * Trips one account may start, plus batches of videos it may add, per UTC hour. A brake on
 * scripts, far above what a person planning a trip does.
 */
export function tripWritesPerHour(env: Env = process.env): number {
  const n = Number(env.TRIPS_WRITES_PER_HOUR);
  return Number.isInteger(n) && n >= 1 ? n : 60;
}
