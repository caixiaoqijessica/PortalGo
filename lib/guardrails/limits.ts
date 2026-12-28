/**
 * Per-user, per-IP and global usage limits.
 *
 * The decision logic is pure and talks to a `CounterStore`, so it is tested with an in-memory
 * store; production uses the Firestore-backed store (see firestore-stores.ts), whose
 * transactions make "check all limits, then increment all" atomic across serverless instances.
 */
import type { GuardrailConfig } from "./config";

export type CounterSpec = {
  key: string;
  limit: number;
  /** When the counter is no longer needed; used by a Firestore TTL policy for cleanup. */
  expiresAt: Date;
};

export type ReserveOutcome = { ok: true } | { ok: false; key: string };

export interface CounterStore {
  /** Atomically: if EVERY counter is below its limit, increment all; otherwise change nothing. */
  reserve(specs: CounterSpec[]): Promise<ReserveOutcome>;
  /** Decrement counters (refund). */
  release(keys: string[]): Promise<void>;
  get(key: string): Promise<number>;
}

export type RejectionCode =
  | "RATE_LIMITED"
  | "DAILY_QUOTA_EXCEEDED"
  | "CAPACITY_REACHED";

export type Reservation = {
  /** Give the slot back (idempotent). Used when a run failed for a reason that is not the user's. */
  release(): Promise<void>;
};

export type ReserveResult =
  | { ok: true; reservation: Reservation }
  | { ok: false; code: RejectionCode; retryAfterSec: number };

export type Requester = {
  /** Pseudonymous id of whoever is asking: the email hash, or the visitor hash when anonymous. */
  subjectHash: string;
  /**
   * `visitor` = anonymous (email-after-result experiment): a browser-local id that is easy to
   * rotate, so it gets a smaller daily quota and relies on the IP limit and global budget.
   */
  subjectKind: "email" | "visitor";
  /** Pseudonymous id of the client IP, or null when it can't be determined (e.g. local dev). */
  ipHash: string | null;
};

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export function dayKey(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

export function hourKey(d: Date): string {
  return `${dayKey(d)}${pad(d.getUTCHours())}`;
}

export function secondsUntilNextHour(d: Date): number {
  const next = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours() + 1
  );
  return Math.max(1, Math.ceil((next - d.getTime()) / 1000));
}

export function secondsUntilNextUtcDay(d: Date): number {
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - d.getTime()) / 1000));
}

export function globalDayKey(now: Date): string {
  return `global_${dayKey(now)}`;
}

type Rule = {
  spec: CounterSpec;
  code: RejectionCode;
  retryAfterSec: number;
};

function buildRules(cfg: GuardrailConfig, who: Requester, now: Date): Rule[] {
  const hourlyExpiry = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const dailyExpiry = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const rules: Rule[] = [];

  // Order = precedence when several limits are exceeded at once: the most specific first.
  if (who.ipHash) {
    rules.push({
      spec: {
        key: `ip_${hourKey(now)}_${who.ipHash}`,
        limit: cfg.hourlyRunsPerIp,
        expiresAt: hourlyExpiry,
      },
      code: "RATE_LIMITED",
      retryAfterSec: secondsUntilNextHour(now),
    });
  }
  const anonymous = who.subjectKind === "visitor";
  rules.push({
    spec: {
      key: `${anonymous ? "anon" : "user"}_${dayKey(now)}_${who.subjectHash}`,
      limit: anonymous ? cfg.dailyRunsPerAnonymous : cfg.dailyRunsPerUser,
      expiresAt: dailyExpiry,
    },
    code: "DAILY_QUOTA_EXCEEDED",
    retryAfterSec: secondsUntilNextUtcDay(now),
  });
  rules.push({
    spec: {
      key: globalDayKey(now),
      limit: cfg.dailyRunBudget,
      expiresAt: dailyExpiry,
    },
    code: "CAPACITY_REACHED",
    retryAfterSec: secondsUntilNextUtcDay(now),
  });
  return rules;
}

/**
 * Try to take one run slot from every applicable limit at once.
 * Throws if the store itself fails: callers should fail closed (cost guardrails must not be
 * skipped just because the counter store is down).
 */
export async function reserveRun(
  store: CounterStore,
  cfg: GuardrailConfig,
  who: Requester,
  now: Date = new Date()
): Promise<ReserveResult> {
  const rules = buildRules(cfg, who, now);
  const outcome = await store.reserve(rules.map((r) => r.spec));

  if (!outcome.ok) {
    const violated = rules.find((r) => r.spec.key === outcome.key);
    return {
      ok: false,
      code: violated?.code ?? "CAPACITY_REACHED",
      retryAfterSec: violated?.retryAfterSec ?? secondsUntilNextUtcDay(now),
    };
  }

  return { ok: true, reservation: reservationOf(store, rules.map((r) => r.spec.key)) };
}

function reservationOf(store: CounterStore, keys: string[]): Reservation {
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      try {
        await store.release(keys);
      } catch (err) {
        // A failed refund must never break the response; the counter just stays one high.
        console.error(
          JSON.stringify({
            event: "quota_release_failed",
            message: err instanceof Error ? err.message : String(err),
          })
        );
      }
    },
  };
}

/**
 * Take a slot for one video of a trip: the person's monthly allowance and the app's daily budget
 * (shared with /api/generate). The per-email and per-IP limits don't apply: they are sized for one
 * list at a time, and a trip adds many videos at once. Throws if the store fails, like reserveRun.
 */
export async function reserveTripVideo(
  store: CounterStore,
  cfg: Pick<GuardrailConfig, "dailyRunBudget">,
  who: { person: string; monthlyLimit: number },
  now: Date = new Date()
): Promise<
  { ok: true; reservation: Reservation } | { ok: false; code: "TRIP_ALLOWANCE_REACHED" | "CAPACITY_REACHED" }
> {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const month: CounterSpec = {
    key: `tripv_${dayKey(now).slice(0, 6)}_${who.person}`,
    limit: who.monthlyLimit,
    expiresAt: new Date(now.getTime() + 32 * DAY_MS),
  };
  const day: CounterSpec = {
    key: globalDayKey(now),
    limit: cfg.dailyRunBudget,
    expiresAt: new Date(now.getTime() + 2 * DAY_MS),
  };
  const outcome = await store.reserve([month, day]);
  if (!outcome.ok) {
    return { ok: false, code: outcome.key === month.key ? "TRIP_ALLOWANCE_REACHED" : "CAPACITY_REACHED" };
  }
  return { ok: true, reservation: reservationOf(store, [month.key, day.key]) };
}

/** Runs started so far today across the whole app (for the admin console). */
export async function runsStartedToday(
  store: CounterStore,
  now: Date = new Date()
): Promise<number> {
  return store.get(globalDayKey(now));
}
