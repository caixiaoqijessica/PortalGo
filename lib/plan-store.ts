/** Keeps a list's day plan in this browser, so a refresh doesn't lose it. */
import { MAX_PLAN_DAYS, PACES, dateOfDay, type PlanOptions } from "./day-planner";
import type { DayNote } from "./plan-notes";

export type SavedPlan = { options: PlanOptions; days: string[][]; notes: (DayNote | null)[] };

const key = (listId: string) => `portalgo:plan:${listId}`;

/** Anything could be in storage, including a plan from an older version: check it all. */
export function parsePlan(raw: string | null, placeIds: Set<string>): SavedPlan | null {
  try {
    const { options, days, notes } = JSON.parse(raw ?? "") as SavedPlan;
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
        return n && typeof n.title === "string" && typeof n.note === "string" ? { title: n.title, note: n.note } : null;
      }),
    };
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

export function savePlan(listId: string, plan: SavedPlan | null): void {
  try {
    if (plan) localStorage.setItem(key(listId), JSON.stringify(plan));
    else localStorage.removeItem(key(listId));
  } catch {
    // Storage full or blocked: the plan still works until the page closes.
  }
}
