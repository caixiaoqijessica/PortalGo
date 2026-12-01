/**
 * fetch with a hard timeout and bounded retries.
 *
 * Why: without a timeout one hung upstream call can hold a request until the platform kills
 * the function (no result, no run record). Retries are limited to transient failures
 * (network errors, timeouts, 408/429/5xx) and use exponential backoff with jitter.
 *
 * Client-safe (uses only fetch and AbortSignal.timeout).
 */
import { recordIssue, type StageId } from "./observability/record";

export type FetchLimits = {
  /** Per-attempt timeout, covering response headers AND body. */
  timeoutMs: number;
  /** Extra attempts after the first (default 0). */
  retries?: number;
  /** Base backoff; attempt n waits ~ backoffMs * 2^n (+ up to 25% jitter). Default 500. */
  backoffMs?: number;
  /** When set, a retry is recorded on the current run as an info issue. */
  stage?: StageId;
};

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status);
}

export function backoffDelayMs(attempt: number, baseMs: number, random = Math.random): number {
  const exp = baseMs * 2 ** attempt;
  return Math.round(exp + exp * 0.25 * random());
}

function hostOf(input: string | URL): string {
  try {
    return new URL(String(input)).host;
  } catch {
    return "unknown-host";
  }
}

function describeFailure(err: unknown, timeoutMs: number): Error {
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return new Error(`request timed out after ${timeoutMs}ms`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit | undefined,
  limits: FetchLimits
): Promise<Response> {
  const retries = limits.retries ?? 0;
  const baseMs = limits.backoffMs ?? 500;

  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(input, {
        ...init,
        signal: AbortSignal.timeout(limits.timeoutMs),
      });

      if (attempt < retries && isRetryableStatus(response.status)) {
        // Free the connection before waiting.
        await response.body?.cancel().catch(() => undefined);
        if (limits.stage) {
          recordIssue(limits.stage, "UPSTREAM_RETRIED", `${hostOf(input)} HTTP ${response.status}`);
        }
        await sleep(backoffDelayMs(attempt, baseMs));
        continue;
      }
      return response;
    } catch (err) {
      const failure = describeFailure(err, limits.timeoutMs);
      if (attempt >= retries) throw failure;
      if (limits.stage) {
        recordIssue(limits.stage, "UPSTREAM_RETRIED", `${hostOf(input)}: ${failure.message}`);
      }
      await sleep(backoffDelayMs(attempt, baseMs));
    }
  }
}
