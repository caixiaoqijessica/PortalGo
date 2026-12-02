/**
 * Server-only admin gate for the ops console and the deep health check.
 *
 * Secure by default: with no admin user configured (ADMIN_USERS or ADMIN_TOKEN), everything
 * guarded by this module is disabled (pages 404, API returns 404). The browser never holds a
 * token itself, only a per-user HMAC-derived session value in an httpOnly cookie.
 *
 * Users, roles and what each role may do live in admin-users.ts.
 *
 * Session cookie value: `<name>.<hmac>`, where the HMAC is keyed by THAT user's token. So:
 *  - a forged or edited cookie fails (the name and signature must match),
 *  - changing a user's token, or removing them from ADMIN_USERS, signs them out everywhere,
 *  - a role is never read from the cookie; it is looked up from the configuration on every request,
 *    so demoting someone takes effect immediately.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import {
  atLeast,
  parseAdminUsers,
  type AdminUser,
  type ConfiguredUser,
  type Role,
} from "./admin-users";

export const ADMIN_COOKIE = "pg_admin";
const SESSION_LABEL = "portalgo-admin-session-v2";
export const ADMIN_SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

function configuredUsers(): ConfiguredUser[] {
  return parseAdminUsers().users;
}

/** Entries of ADMIN_USERS that were ignored and why (never contains a token). */
export function adminUserProblems(): string[] {
  return parseAdminUsers().problems;
}

export function isAdminConfigured(): boolean {
  return configuredUsers().length > 0;
}

function publicUser(user: ConfiguredUser): AdminUser {
  return { name: user.name, role: user.role };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  // Compare fixed-length digests so length differences don't leak through timing.
  const l = createHmac("sha256", "cmp").update(left).digest();
  const r = createHmac("sha256", "cmp").update(right).digest();
  return timingSafeEqual(l, r);
}

/**
 * Whose token is this? Compares against EVERY configured token (no early exit), so timing
 * doesn't reveal which user a near-miss was close to.
 */
export function authenticateToken(submitted: string): AdminUser | null {
  let match: AdminUser | null = null;
  for (const user of configuredUsers()) {
    const equal = safeEqual(submitted, user.token);
    if (equal && !match) match = publicUser(user);
  }
  return match;
}

/** Does the submitted token belong to any configured user? */
export function verifyAdminToken(submitted: string): boolean {
  return authenticateToken(submitted) !== null;
}

function sessionSignature(user: ConfiguredUser): string {
  return createHmac("sha256", user.token)
    .update(`${SESSION_LABEL}:${user.name}`)
    .digest("hex");
}

/** Cookie value for a user (the first configured user when no name is given); null if none. */
export function adminSessionValue(name?: string): string | null {
  const users = configuredUsers();
  const user = name ? users.find((u) => u.name === name) : users[0];
  return user ? `${user.name}.${sessionSignature(user)}` : null;
}

/** Who is signed in on this request, or null. The role comes from configuration, not the cookie. */
export async function getAdminSession(): Promise<AdminUser | null> {
  const store = await cookies();
  const value = store.get(ADMIN_COOKIE)?.value;
  if (!value) return null;

  const dot = value.indexOf(".");
  if (dot < 1) return null;
  const name = value.slice(0, dot);
  const signature = value.slice(dot + 1);

  const user = configuredUsers().find((u) => u.name === name);
  if (!user) return null;
  return safeEqual(signature, sessionSignature(user)) ? publicUser(user) : null;
}

/** True when the request carries a valid admin session cookie. */
export async function hasAdminSession(): Promise<boolean> {
  return (await getAdminSession()) !== null;
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/** The user behind `Authorization: Bearer <token>` (for monitors and scripts), or null. */
export function adminFromBearer(request: Request): AdminUser | null {
  const token = bearerToken(request);
  return token ? authenticateToken(token) : null;
}

/**
 * True when the request carries a bearer token of a user with at least `minimum` role. The
 * default is "operator": these endpoints can spend money (debug extract) or send messages.
 * Read-only checks pass "viewer".
 */
export function hasAdminBearer(request: Request, minimum: Role = "operator"): boolean {
  const user = adminFromBearer(request);
  return user !== null && atLeast(user.role, minimum);
}

function cronSecret(): string | null {
  const secret = process.env.CRON_SECRET?.trim();
  // Same rule as the admin tokens: refuse trivially guessable values.
  return secret && secret.length >= 16 ? secret : null;
}

/**
 * The alert check endpoint is disabled (404) unless something can authorise it: an admin user,
 * or a CRON_SECRET (Vercel Cron sends `Authorization: Bearer $CRON_SECRET` by itself).
 */
export function isAlertCheckConfigured(): boolean {
  return isAdminConfigured() || cronSecret() !== null;
}

/** Bearer for the scheduled alert check: an operator or owner token, or CRON_SECRET. */
export function hasAlertCheckBearer(request: Request): boolean {
  const submitted = bearerToken(request);
  if (!submitted) return false;
  const user = authenticateToken(submitted);
  const cron = cronSecret();
  // Evaluate both so timing doesn't reveal which secret exists.
  const cronOk = cron ? safeEqual(submitted, cron) : false;
  return (user !== null && atLeast(user.role, "operator")) || cronOk;
}
