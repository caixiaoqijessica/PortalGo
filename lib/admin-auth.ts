/**
 * Server-only admin gate for the ops console and the deep health check.
 *
 * Secure by default: with no ADMIN_TOKEN configured, everything guarded by this module is
 * disabled (pages 404, API returns 404). The browser never holds the token itself, only an
 * HMAC-derived session value in an httpOnly cookie.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const ADMIN_COOKIE = "pg_admin";
const SESSION_LABEL = "portalgo-admin-session-v1";
export const ADMIN_SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

function adminToken(): string | null {
  const token = process.env.ADMIN_TOKEN?.trim();
  // Refuse trivially guessable tokens so a copy-pasted placeholder can't open the console.
  return token && token.length >= 16 ? token : null;
}

export function isAdminConfigured(): boolean {
  return adminToken() !== null;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  // Compare fixed-length digests so length differences don't leak through timing.
  const l = createHmac("sha256", "cmp").update(left).digest();
  const r = createHmac("sha256", "cmp").update(right).digest();
  return timingSafeEqual(l, r);
}

/** Does the submitted token match ADMIN_TOKEN? */
export function verifyAdminToken(submitted: string): boolean {
  const token = adminToken();
  if (!token) return false;
  return safeEqual(submitted, token);
}

/** Value stored in the cookie after a successful login. */
export function adminSessionValue(): string | null {
  const token = adminToken();
  if (!token) return null;
  return createHmac("sha256", token).update(SESSION_LABEL).digest("hex");
}

/** True when the request carries a valid admin session cookie. */
export async function hasAdminSession(): Promise<boolean> {
  const expected = adminSessionValue();
  if (!expected) return false;
  const store = await cookies();
  const value = store.get(ADMIN_COOKIE)?.value;
  return Boolean(value) && safeEqual(value as string, expected);
}

/** True when the request carries `Authorization: Bearer <ADMIN_TOKEN>` (for monitors/scripts). */
export function hasAdminBearer(request: Request): boolean {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? verifyAdminToken(match[1].trim()) : false;
}

function cronSecret(): string | null {
  const secret = process.env.CRON_SECRET?.trim();
  // Same rule as the admin token: refuse trivially guessable values.
  return secret && secret.length >= 16 ? secret : null;
}

/**
 * The alert check endpoint is disabled (404) unless something can authorise it: the admin
 * token, or a CRON_SECRET (Vercel Cron sends `Authorization: Bearer $CRON_SECRET` by itself).
 */
export function isAlertCheckConfigured(): boolean {
  return adminToken() !== null || cronSecret() !== null;
}

/** Bearer token for the scheduled alert check: ADMIN_TOKEN or CRON_SECRET, compared in constant time. */
export function hasAlertCheckBearer(request: Request): boolean {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const submitted = match[1].trim();
  const admin = adminToken();
  const cron = cronSecret();
  // Evaluate both so timing doesn't reveal which secret exists.
  const adminOk = admin ? safeEqual(submitted, admin) : false;
  const cronOk = cron ? safeEqual(submitted, cron) : false;
  return adminOk || cronOk;
}
