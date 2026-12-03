/**
 * Demo mode: the real app running on in-memory stores with synthetic data, so it can be shown
 * with no accounts, no keys and no cost (`npm run demo`).
 *
 * Safety rules, because the failure mode here is "a real deployment quietly shows fake numbers":
 *  - it must be asked for explicitly (DEMO_MODE=true);
 *  - it REFUSES to turn on if real Firebase or Supabase credentials are present, so it can never
 *    shadow a real backend. `npm run demo` blanks those variables for its own process;
 *  - everything it shows is labelled as demo data in the UI.
 *
 * Pure and client-safe: no Node imports.
 */
import type { Role } from "../admin-users";

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

type Env = Record<string, string | undefined>;

export function demoRequested(env: Env = process.env): boolean {
  return TRUE_VALUES.has((env.DEMO_MODE ?? "").trim().toLowerCase());
}

/** Are real backend credentials configured? */
export function hasRealBackends(env: Env = process.env): boolean {
  const firebase = Boolean(
    env.FIREBASE_PROJECT_ID?.trim() &&
      env.FIREBASE_CLIENT_EMAIL?.trim() &&
      env.FIREBASE_PRIVATE_KEY?.trim()
  );
  const supabase = Boolean(env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  return firebase || supabase;
}

export function isDemoMode(env: Env = process.env): boolean {
  return demoRequested(env) && !hasRealBackends(env);
}

/** Why demo mode was asked for but is off (null when there is nothing to explain). */
export function demoModeConflict(env: Env = process.env): string | null {
  if (demoRequested(env) && hasRealBackends(env)) {
    return "DEMO_MODE is set, but real Firebase or Supabase credentials are also configured. Demo mode stays off so it can't hide your real data.";
  }
  return null;
}

/**
 * Sign-in details shown on the demo's login page. They are public on purpose: demo mode only exists
 * with no real backend, and everything behind them is in-memory synthetic data.
 */
export const DEMO_USERS: ReadonlyArray<{ name: string; role: Role; token: string }> = [
  { name: "alice", role: "owner", token: "demo-owner-token-0001" },
  { name: "bob", role: "operator", token: "demo-operator-token-0002" },
  { name: "carol", role: "viewer", token: "demo-viewer-token-0003" },
];
