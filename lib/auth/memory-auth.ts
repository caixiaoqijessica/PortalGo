/**
 * An in-memory stand-in for Firebase Authentication, used ONLY in demo mode (which refuses to turn
 * on when real credentials exist, see lib/demo/mode.ts). It lets the demo offer a working "sign in"
 * with nothing to sign up for.
 *
 * It is not security-critical, but it is still not forgeable by accident: tokens and session
 * cookies are signed with a random per-process secret, sessions can be revoked, and deleted users
 * stop verifying, so the demo behaves like the real thing. Like the demo stores it lives on
 * `globalThis`, because a framework may load a module more than once.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AuthBackend, AuthIdentity } from "./server";

type State = {
  secret: Buffer;
  /** Monotonic counter: every session and every revocation gets the next number. */
  seq: number;
  revokedAtSeq: Map<string, number>;
  deleted: Set<string>;
};

const KEY = "__portalgoDemoAuth";

function state(): State {
  const holder = globalThis as unknown as Record<string, State | undefined>;
  let s = holder[KEY];
  if (!s) {
    s = { secret: randomBytes(32), seq: 0, revokedAtSeq: new Map(), deleted: new Set() };
    holder[KEY] = s;
  }
  return s;
}

function sign(kind: string, payload: string): string {
  return createHmac("sha256", state().secret).update(`${kind}.${payload}`).digest("base64url");
}

function pack(kind: string, claims: unknown): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${kind}.${payload}.${sign(kind, payload)}`;
}

function unpack<T>(kind: string, token: string): T {
  const [k, payload, signature] = token.split(".");
  if (k !== kind || !payload || !signature) throw new Error("malformed token");
  const expected = Buffer.from(sign(kind, payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error("bad signature");
  }
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T;
}

/** A demo "ID token" for an identity: what the demo sign-in route hands to the normal exchange. */
export function issueDemoIdToken(identity: AuthIdentity): string {
  return pack("demo-id", identity);
}

/**
 * Let a deleted demo user sign in again. With the real provider, deleting an account and signing up
 * again simply creates a new user; the demo has one fixed identity, so without this "Continue as
 * demo user" would stop working after the first account deletion until the server restarted.
 */
export function reviveDemoUser(uid: string): void {
  state().deleted.delete(uid);
}

type SessionClaims = AuthIdentity & { seq: number; expMs: number };

export const memoryAuth: AuthBackend = {
  async verifyIdToken(idToken) {
    const identity = unpack<AuthIdentity>("demo-id", idToken);
    if (state().deleted.has(identity.uid)) throw new Error("user deleted");
    return identity;
  },

  async createSessionCookie(idToken, expiresInMs) {
    const identity = await this.verifyIdToken(idToken);
    const claims: SessionClaims = { ...identity, seq: ++state().seq, expMs: Date.now() + expiresInMs };
    return pack("demo-session", claims);
  },

  async verifySessionCookie(cookie, checkRevoked) {
    const { seq, expMs, ...identity } = unpack<SessionClaims>("demo-session", cookie);
    if (Date.now() > expMs) throw new Error("session expired");
    const s = state();
    if (s.deleted.has(identity.uid)) throw new Error("user deleted");
    if (checkRevoked && seq <= (s.revokedAtSeq.get(identity.uid) ?? 0)) {
      throw new Error("session revoked");
    }
    return identity;
  },

  async revokeUserSessions(uid) {
    const s = state();
    s.revokedAtSeq.set(uid, ++s.seq);
  },

  async deleteUser(uid) {
    state().deleted.add(uid);
  },
};
