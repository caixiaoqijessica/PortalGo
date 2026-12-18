/**
 * Server-side switches and constants for user accounts.
 *
 * Accounts ship dark: nothing about them is reachable until NEXT_PUBLIC_ACCOUNTS_ENABLED is on
 * (the variable is public because the browser needs to know whether to show a sign-in button; the
 * server checks the same value). They also need a backend: real Firebase credentials, or demo
 * mode's in-memory stand-in.
 */
import { isFirebaseConfigured } from "../firebase-admin";

/** httpOnly session cookie (a Firebase session cookie). Never readable by page scripts. */
export const SESSION_COOKIE = "pg_session";

/**
 * Plain companion cookie, "1" while a session exists. It carries nothing sensitive; it only lets
 * the browser skip the `/api/auth/me` call when nobody is signed in, so the landing page can stay
 * statically rendered and anonymous visitors cost nothing.
 */
export const SIGNED_IN_HINT_COOKIE = "pg_signed_in";

/** A sign-in older than this cannot be exchanged for a session (stolen-token replay guard). */
export const RECENT_SIGN_IN_WINDOW_SEC = 5 * 60;

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

type Env = Record<string, string | undefined>;

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

export function accountsEnabled(env: Env = process.env): boolean {
  const flag = TRUE_VALUES.has((env.NEXT_PUBLIC_ACCOUNTS_ENABLED ?? "").trim().toLowerCase());
  // isFirebaseConfigured() is also true in demo mode, which brings its own in-memory backend.
  return flag && isFirebaseConfigured();
}

/** How long a sign-in lasts. Firebase allows 5 minutes to 14 days; default one week. */
export function sessionMaxAgeMs(env: Env = process.env): number {
  const days = Math.min(14, positiveInt(env.AUTH_SESSION_DAYS, 7));
  return days * 24 * 60 * 60 * 1000;
}

/** Session exchanges one network may attempt per UTC hour (a brake on scripted sign-in abuse). */
export function exchangesPerIpPerHour(env: Env = process.env): number {
  return positiveInt(env.AUTH_EXCHANGES_PER_IP_HOUR, 30);
}
