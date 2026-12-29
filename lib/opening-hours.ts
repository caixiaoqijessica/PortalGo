/**
 * Reads the hours shown on a place back into numbers, for the day planner. It understands what
 * `summarizeOpeningHours` (lib/place-facts.ts) writes, so lists saved earlier can be planned too.
 * Pure and client-safe.
 */
import type { PlaceDetails } from "./types";

/** Minutes after midnight. An end past 1440 is after midnight. */
export type OpenWindow = { open: number; close: number };

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY = `(?:${DAYS.join("|")})`;
const DAY_LIST = new RegExp(`^(${DAY}(?:\\s*[–-]\\s*${DAY})?(?:,\\s*${DAY}(?:\\s*[–-]\\s*${DAY})?)*)\\s*(.*)$`);
const TIME = /^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i;

function toMinutes(hour: number, minute: number, period?: string): number {
  if (!period) return hour * 60 + minute;
  return ((hour % 12) + (period.toUpperCase() === "PM" ? 12 : 0)) * 60 + minute;
}

/** "9:00 AM – 5:00 PM", "11:00 AM – 2:00 PM, 5:00 – 9:00 PM", "Open 24 hours". Null when it isn't clock times. */
export function parseHours(text: string): OpenWindow[] | null {
  if (/24 hours/i.test(text)) return [{ open: 0, close: 1440 }];
  const windows: OpenWindow[] = [];
  for (const part of text.split(",")) {
    const [from, to, extra] = part.split(/[–-]/).map((t) => t.trim().match(TIME));
    if (!from || !to || extra !== undefined) return null;
    const close = toMinutes(Number(to[1]), Number(to[2] ?? 0), to[3]);
    let open = toMinutes(Number(from[1]), Number(from[2] ?? 0), from[3] ?? to[3]);
    // Google leaves out the first AM/PM when both are the same: "5:00 – 9:00 PM".
    if (!from[3] && to[3] && open >= close && close > 0) open = (open + 720) % 1440;
    windows.push({ open, close: close <= open ? close + 1440 : close });
  }
  return windows.sort((a, b) => a.open - b.open);
}

function parseDays(text: string): number[] {
  return text.split(",").flatMap((part) => {
    const [from, to] = part.split(/[–-]/).map((d) => DAYS.indexOf(d.trim()));
    if (to === undefined) return [from];
    const days = [from];
    for (let d = from; d !== to; ) days.push((d = (d + 1) % 7));
    return days;
  });
}

/** Google says the business itself is shut, whatever the day. */
export function isShut(details?: PlaceDetails): boolean {
  return /^(permanently|temporarily) closed$/i.test(details?.openingHours ?? "");
}

/**
 * When a place is open on a weekday (0 = Monday): `[]` means closed, null means we don't know.
 * With no weekday (no travel date chosen), the hours most days have.
 */
export function hoursOn(details: PlaceDetails | undefined, weekday: number | null): OpenWindow[] | null {
  const text = details?.openingHours?.trim();
  if (!text) return null;
  if (isShut(details)) return [];
  const closedAllWeek = /^closed$/i.test(text);
  const main = closedAllWeek ? [] : parseHours(text);
  const days = details?.openingDays?.trim();
  if (weekday === null || !days || /^every day$/i.test(days)) return main;

  // "Mon–Thu · Fri 10:00 AM – 9:00 PM · Closed Sun", or the sample data's "Wed–Mon (closed Tue)".
  const parts = days.replace(/\s*\(closed ([^)]*)\)/i, " · Closed $1").split(" · ");
  for (const part of parts) {
    const isClosed = /^closed /i.test(part);
    const match = part.replace(/^closed /i, "").match(DAY_LIST);
    if (!match || !parseDays(match[1]).includes(weekday)) continue;
    if (isClosed) return [];
    return match[2] ? parseHours(match[2]) : main;
  }
  return null;
}
