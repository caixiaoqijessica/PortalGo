/**
 * Lockout for failed admin sign-ins.
 *
 * The admin token is long (16+ characters) and compared in constant time, so guessing it is not
 * realistic; this is defence in depth, and it makes a guessing attempt visible. After
 * `maxFailures` wrong tokens from one network inside a window, further attempts from it are
 * refused WITHOUT looking at the token, so an attacker learns nothing from them.
 *
 * Pure decision logic over the same `CounterStore` the run limits use, so it is tested with an
 * in-memory store. Fixed windows: a burst straddling a boundary can get up to twice the limit,
 * which is fine for a brute-force brake.
 *
 * Failure policy is the OPPOSITE of the cost guardrails: if the counter store is unreachable the
 * caller lets the attempt through (and logs it). Failing closed here would lock the operator
 * out of the console during exactly the Firestore outage they are trying to diagnose, while the
 * token itself still protects the console.
 */
import type { CounterStore } from "./limits";

export type LoginLimitConfig = {
  /** Wrong tokens allowed per window per network. */
  maxFailures: number;
  windowMinutes: number;
};

export const DEFAULT_LOGIN_LIMIT: LoginLimitConfig = {
  maxFailures: 5,
  windowMinutes: 15,
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

export function getLoginLimitConfig(
  env: Record<string, string | undefined> = process.env
): LoginLimitConfig {
  return {
    maxFailures: positiveInt(env.ADMIN_LOGIN_MAX_FAILURES, DEFAULT_LOGIN_LIMIT.maxFailures),
    windowMinutes: positiveInt(env.ADMIN_LOGIN_WINDOW_MINUTES, DEFAULT_LOGIN_LIMIT.windowMinutes),
  };
}

function windowMs(cfg: LoginLimitConfig): number {
  return cfg.windowMinutes * 60_000;
}

/**
 * Counter key for one network in one window. A network we can't identify shares a single
 * bucket, which is stricter, never looser.
 */
export function loginKey(ipHash: string | null, cfg: LoginLimitConfig, now: Date): string {
  const bucket = Math.floor(now.getTime() / windowMs(cfg));
  return `login_${bucket}_${ipHash ?? "unknown"}`;
}

export type LoginDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSec: number };

/** May this network attempt a sign-in right now? */
export async function checkLoginAllowed(
  store: CounterStore,
  ipHash: string | null,
  cfg: LoginLimitConfig,
  now: Date = new Date()
): Promise<LoginDecision> {
  const failures = await store.get(loginKey(ipHash, cfg, now));
  if (failures < cfg.maxFailures) return { allowed: true };

  const size = windowMs(cfg);
  const windowEnd = (Math.floor(now.getTime() / size) + 1) * size;
  return {
    allowed: false,
    retryAfterSec: Math.max(1, Math.ceil((windowEnd - now.getTime()) / 1000)),
  };
}

/** Count one wrong token against this network. Never goes above the limit. */
export async function recordLoginFailure(
  store: CounterStore,
  ipHash: string | null,
  cfg: LoginLimitConfig,
  now: Date = new Date()
): Promise<void> {
  await store.reserve([
    {
      key: loginKey(ipHash, cfg, now),
      limit: cfg.maxFailures,
      // Keep it a little past the window so a TTL policy can clean it up.
      expiresAt: new Date(now.getTime() + 2 * windowMs(cfg)),
    },
  ]);
}
