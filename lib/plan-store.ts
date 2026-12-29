/**
 * A list's day plan: its shape, the checks every copy goes through, and the copy in this browser, so a
 * refresh doesn't lose it. A list in an account also keeps its plan there (lib/accounts/plans.ts).
 */
import { MAX_PLAN_DAYS, PACES, dateOfDay, type PlanOptions } from "./day-planner";
import type { DayNote } from "./plan-notes";
import { truncateText } from "./truncate-text";

export type SavedPlan = {
  options: PlanOptions;
  days: string[][];
  notes: (DayNote | null)[];
  /** When it last changed (ISO), so the newest copy wins between devices. */
  updatedAt?: string;
};

const MAX_TITLE = 60;
const MAX_NOTE = 220;

/** Words on a plan: one line, limited in length, and never a link. */
export function cleanPlanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string" || /https?:|www\./i.test(value)) return "";
  return truncateText(value.replace(/\s+/g, " "), maxLength);
}

export function cleanDayNote(title: unknown, note: unknown): DayNote | null {
  const text = cleanPlanText(title, MAX_TITLE);
  return text ? { title: text, note: cleanPlanText(note, MAX_NOTE) } : null;
}

const key = (listId: string) => `portalgo:plan:${listId}`;

/** Anything could be in storage or in a request, including a plan from an older version: check it all. */
export function cleanPlan(value: unknown, placeIds: Set<string>): SavedPlan | null {
  try {
    const { options, days, notes, updatedAt } = value as SavedPlan;
    if (!Array.isArray(days) || days.length < 1 || days.length > MAX_PLAN_DAYS) return null;
    if (!Object.hasOwn(PACES, options.pace)) return null;
    const seen = new Set<string>();
    return {
      options: {
        days: days.length,
        pace: options.pace,
        startDate: dateOfDay(options.startDate, 0) ? options.startDate : null,
      },
      days: days.map((day) => day.filter((id) => placeIds.has(id) && !seen.has(id) && seen.add(id))),
      notes: days.map((_, i) => {
        const n = notes?.[i];
        return n ? cleanDayNote(n.title, n.note) : null;
      }),
      ...(typeof updatedAt === "string" && !Number.isNaN(Date.parse(updatedAt))
        ? { updatedAt: new Date(updatedAt).toISOString() }
        : {}),
    };
  } catch {
    return null;
  }
}

export function parsePlan(raw: string | null, placeIds: Set<string>): SavedPlan | null {
  try {
    return cleanPlan(JSON.parse(raw ?? ""), placeIds);
  } catch {
    return null;
  }
}

export function loadPlan(listId: string, placeIds: Set<string>): SavedPlan | null {
  try {
    return parsePlan(localStorage.getItem(key(listId)), placeIds);
  } catch {
    return null; // storage blocked
  }
}

/** The stored plan as it is, for sending to the server, which checks it against the list itself. */
export function readStoredPlan(listId: string): SavedPlan | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(listId)) ?? "null");
    return value && typeof value === "object" ? (value as SavedPlan) : null;
  } catch {
    return null;
  }
}

export function savePlan(listId: string, plan: SavedPlan | null): void {
  try {
    if (plan) localStorage.setItem(key(listId), JSON.stringify(plan));
    else localStorage.removeItem(key(listId));
  } catch {
    // Storage full or blocked: the plan still works until the page closes.
  }
}
