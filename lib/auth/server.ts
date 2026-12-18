/**
 * The one door to the authentication provider. Everything else in the app talks to `AuthBackend`,
 * never to Firebase directly, so (a) the provider can be replaced by changing this file, and
 * (b) demo mode and the tests run on an in-memory stand-in, the same trick as getFirestoreDb().
 *
 * Server only.
 */
import { getAuth } from "firebase-admin/auth";
import type { DecodedIdToken } from "firebase-admin/auth";
import { getFirebaseApp } from "../firebase-admin";
import { isDemoMode } from "../demo/mode";
import { memoryAuth } from "./memory-auth";

/** Who a verified token or session cookie belongs to. */
export type AuthIdentity = {
  /** The provider's stable user id. Our own records are keyed by it. */
  uid: string;
  /** Lower-cased; null when the provider gave none (we refuse such sign-ins). */
  email: string | null;
  /**
   * Has this person proved they own `email`? Google, Apple and email-link sign-ins are verified by
   * construction; a password sign-up is not until the person clicks the link we send. Anything that
   * stores or shares personal data requires true.
   */
  emailVerified: boolean;
  /** How they signed in: "password" (also email link), "google.com", "apple.com", ... */
  provider: string;
  /** When they last actually signed in, in seconds since the epoch (not when the token was minted). */
  authTimeSec: number;
};

export interface AuthBackend {
  /** Verify a freshly issued ID token (also rejects revoked users). Throws when it is not valid. */
  verifyIdToken(idToken: string): Promise<AuthIdentity>;
  /** Trade a verified ID token for a session cookie value lasting `expiresInMs`. */
  createSessionCookie(idToken: string, expiresInMs: number): Promise<string>;
  /** Verify a session cookie. `checkRevoked` adds a round trip but honours sign-out-everywhere. */
  verifySessionCookie(cookie: string, checkRevoked: boolean): Promise<AuthIdentity>;
  /** Invalidate every session of this user, on every device. */
  revokeUserSessions(uid: string): Promise<void>;
  /** Delete the user from the provider. */
  deleteUser(uid: string): Promise<void>;
}

function toIdentity(decoded: DecodedIdToken): AuthIdentity {
  return {
    uid: decoded.uid,
    email: decoded.email ? decoded.email.trim().toLowerCase() : null,
    emailVerified: decoded.email_verified === true,
    provider: decoded.firebase?.sign_in_provider ?? "unknown",
    authTimeSec: decoded.auth_time,
  };
}

const firebaseAuth: AuthBackend = {
  async verifyIdToken(idToken) {
    // `true`: a user whose sessions were revoked (or who was deleted) cannot start a new one.
    return toIdentity(await getAuth(getFirebaseApp()).verifyIdToken(idToken, true));
  },
  createSessionCookie(idToken, expiresInMs) {
    return getAuth(getFirebaseApp()).createSessionCookie(idToken, { expiresIn: expiresInMs });
  },
  async verifySessionCookie(cookie, checkRevoked) {
    return toIdentity(await getAuth(getFirebaseApp()).verifySessionCookie(cookie, checkRevoked));
  },
  async revokeUserSessions(uid) {
    await getAuth(getFirebaseApp()).revokeRefreshTokens(uid);
  },
  async deleteUser(uid) {
    await getAuth(getFirebaseApp()).deleteUser(uid);
  },
};

export function getAuthBackend(): AuthBackend {
  return isDemoMode() ? memoryAuth : firebaseAuth;
}
