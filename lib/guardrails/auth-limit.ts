/**
 * A brake on session exchanges (the step where a freshly signed-in browser asks us for a session).
 *
 * The expensive, abusable part of signing in happens at the provider, which rate-limits itself.
 * This only stops one network from hammering OUR endpoint. Each attempt counts, success or not,
 * per UTC hour per network. Pure decision logic over the same `CounterStore` the run limits use.
 *
 * Failure policy matches the sign-in lockout (login-limit.ts), the opposite of the cost
 * guardrails: if the counters can't be reached the caller lets the attempt through, because every
 * token is still fully verified and refusing would lock people out during a Firestore outage.
 */
import { hourKey, secondsUntilNextHour, type CounterStore } from "./limits";

export type AuthLimitDecision = { ok: true } | { ok: false; retryAfterSec: number };

export function authExchangeKey(ipHash: string | null, now: Date): string {
  // A network we can't identify shares one bucket, which is stricter, never looser.
  return `authx_${hourKey(now)}_${ipHash ?? "unknown"}`;
}

export async function reserveAuthExchange(
  store: CounterStore,
  ipHash: string | null,
  limitPerHour: number,
  now: Date = new Date()
): Promise<AuthLimitDecision> {
  const outcome = await store.reserve([
    {
      key: authExchangeKey(ipHash, now),
      limit: limitPerHour,
      expiresAt: new Date(now.getTime() + 2 * 60 * 60 * 1000),
    },
  ]);
  return outcome.ok ? { ok: true } : { ok: false, retryAfterSec: secondsUntilNextHour(now) };
}
