/**
 * Turn a freshly signed-in browser's ID token into a session. The one path both the real sign-in
 * route and the demo sign-in route go through, so the checks cannot differ between them.
 *
 * Checks, in order: the token is valid and its user is not revoked; the person really signed in a
 * moment ago (a stolen token from last week must not buy a 7-day session); there is an email at
 * all. Then the session cookie is minted and, for a verified email, the account record is created.
 *
 * Server only. HTTP concerns (origin check, rate limit, cookies) belong to the route.
 */
import { saveLeadEmail } from "../firebase-admin";
import { ensureUser } from "../accounts/store";
import { bumpMetric } from "../metrics/counters";
import { RECENT_SIGN_IN_WINDOW_SEC, sessionMaxAgeMs } from "./config";
import { getAuthBackend, type AuthIdentity } from "./server";

export type EstablishResult =
  | { ok: true; identity: AuthIdentity; sessionCookie: string; maxAgeMs: number }
  | { ok: false; status: 401 | 403; code: string; message: string };

const GENERIC_FAILURE = {
  ok: false,
  status: 401,
  code: "SIGN_IN_FAILED",
  message: "We couldn't sign you in. Please try again.",
} as const;

export async function establishSession(
  idToken: string,
  now: Date = new Date()
): Promise<EstablishResult> {
  const backend = getAuthBackend();

  let identity: AuthIdentity;
  try {
    identity = await backend.verifyIdToken(idToken);
  } catch {
    return GENERIC_FAILURE;
  }

  const ageSec = Math.floor(now.getTime() / 1000) - identity.authTimeSec;
  if (ageSec > RECENT_SIGN_IN_WINDOW_SEC) {
    return {
      ok: false,
      status: 401,
      code: "STALE_SIGN_IN",
      message: "That sign-in has expired. Please sign in again.",
    };
  }

  if (!identity.email) {
    return {
      ok: false,
      status: 403,
      code: "NO_EMAIL",
      message: "We need an email address to create your account, and this sign-in did not share one.",
    };
  }

  const maxAgeMs = sessionMaxAgeMs();
  let sessionCookie: string;
  try {
    sessionCookie = await backend.createSessionCookie(idToken, maxAgeMs);
  } catch {
    return GENERIC_FAILURE;
  }

  // An account record (and the personal data that goes with it) exists only for a verified email.
  if (identity.emailVerified) {
    try {
      const { created } = await ensureUser(identity, now);
      if (created) {
        // Keep the lead list and its counters consistent with email sign-ups; never block sign-in.
        await Promise.allSettled([
          saveLeadEmail(identity.email, { source: "account" }),
          bumpMetric("account_created", now),
        ]);
      }
    } catch {
      // The session is valid regardless; the record is created on first use if this failed.
    }
  }

  return { ok: true, identity, sessionCookie, maxAgeMs };
}
