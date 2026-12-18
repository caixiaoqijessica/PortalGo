/**
 * The Data Access Layer for identity (the pattern Next.js recommends: one place that reads the
 * session, so no route ever reads or trusts the cookie on its own).
 *
 * `getSession()` is how server code learns who is asking. It returns null for everyone else,
 * including when accounts are switched off, so callers need no special cases.
 *
 * Server only.
 */
import { cookies } from "next/headers";
import {
  SESSION_COOKIE,
  SIGNED_IN_HINT_COOKIE,
  accountsEnabled,
} from "./config";
import { getAuthBackend, type AuthIdentity } from "./server";

export type Session = AuthIdentity;

const secure = () => process.env.NODE_ENV === "production";

/**
 * Who is signed in on this request, or null.
 *
 * `checkRevoked: true` also asks the provider whether the session was cancelled ("sign out of all
 * devices", account deleted). It costs a network round trip, so use it for anything that changes
 * or reveals account data, and leave it off for cheap, optimistic uses such as showing the
 * person's name.
 */
export async function getSession(options?: { checkRevoked?: boolean }): Promise<Session | null> {
  if (!accountsEnabled()) return null;

  let value: string | undefined;
  try {
    value = (await cookies()).get(SESSION_COOKIE)?.value;
  } catch {
    // No request scope (for example a build step): nobody is signed in.
    return null;
  }
  if (!value) return null;

  try {
    return await getAuthBackend().verifySessionCookie(value, options?.checkRevoked ?? false);
  } catch {
    // Expired, forged, revoked, or the user was deleted: all mean "not signed in".
    return null;
  }
}

/** Set the session cookie and its companion hint cookie. */
export async function setSessionCookies(sessionCookie: string, maxAgeMs: number): Promise<void> {
  const store = await cookies();
  const maxAge = Math.floor(maxAgeMs / 1000);
  // Lax, not Strict: Strict would drop the cookie when someone arrives from an emailed or shared
  // link, so they would look signed out on the first page they open.
  store.set(SESSION_COOKIE, sessionCookie, {
    httpOnly: true,
    secure: secure(),
    sameSite: "lax",
    path: "/",
    maxAge,
  });
  store.set(SIGNED_IN_HINT_COOKIE, "1", {
    httpOnly: false,
    secure: secure(),
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

export async function clearSessionCookies(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  store.delete(SIGNED_IN_HINT_COOKIE);
}
