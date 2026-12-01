/** Browser helpers for the research survey: eligibility, experience bucket and server config. */
import { fetchWithTimeout } from "../http";
import { getVisitorId } from "../visitor";
import type { Experience } from "../feedback/types";

const COUNT_KEY = "portalgo_lists_completed";
const STATE_KEY = "portalgo_survey_state";

/** Once someone has seen the survey (answered or dismissed) they aren't asked again for this long. */
export const SURVEY_COOLDOWN_DAYS = 30;
const DAY_MS = 86_400_000;

/** 1 list = first, 2–3 = few, 4+ = many. Lets answers be read by how much the person has used it. */
export function bucketFor(completedLists: number): Experience {
  if (completedLists <= 1) return "first";
  if (completedLists <= 3) return "few";
  return "many";
}

export function cooldownActive(lastShownAt: number | null, now: number = Date.now()): boolean {
  return lastShownAt != null && now - lastShownAt < SURVEY_COOLDOWN_DAYS * DAY_MS;
}

function readNumber(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** Call when a list was completed in this browser (generated or opened from the cache). */
export function recordListCompleted(): void {
  try {
    localStorage.setItem(COUNT_KEY, String((readNumber(COUNT_KEY) ?? 0) + 1));
  } catch {
    // Storage blocked: the survey just won't know the experience level.
  }
}

export function experienceBucket(): Experience {
  return bucketFor(readNumber(COUNT_KEY) ?? 1);
}

export function surveyOnCooldown(): boolean {
  return cooldownActive(readNumber(STATE_KEY));
}

/** Remember that the survey was shown, so a dismissal also stops it from nagging. */
export function markSurveyShown(): void {
  try {
    localStorage.setItem(STATE_KEY, String(Date.now()));
  } catch {
    // Storage blocked: worst case the survey can appear again next time.
  }
}

export type SurveyConfig = { enabled: boolean; pricePointUsd: number | null };

/** Fails closed: any problem means "no survey". */
export async function fetchSurveyConfig(): Promise<SurveyConfig> {
  try {
    const response = await fetchWithTimeout(
      `/api/survey?vid=${encodeURIComponent(getVisitorId())}`,
      undefined,
      { timeoutMs: 4_000 }
    );
    if (!response.ok) return { enabled: false, pricePointUsd: null };
    const data = (await response.json()) as Partial<SurveyConfig>;
    return {
      enabled: data.enabled === true,
      pricePointUsd:
        typeof data.pricePointUsd === "number" ? data.pricePointUsd : null,
    };
  } catch {
    return { enabled: false, pricePointUsd: null };
  }
}
