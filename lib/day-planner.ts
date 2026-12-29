/**
 * "Plan my days": splits a list of places into days. Pure and client-safe, and the same input always
 * gives the same plan. The rules decide everything; the AI only names the days afterwards
 * (lib/plan-notes.ts).
 *
 * How: walk the places nearest-first, cut that walk into days, then keep making the single change
 * (move a place, swap two, turn part of a day around) that lowers the plan's cost until none does.
 * The costs are in rough "minutes of annoyance". They are judgement calls, not measured values.
 */
import { hoursOn, isShut, type OpenWindow } from "./opening-hours";
import { estimateTravelMinutes } from "./time-estimate";
import type { Place } from "./types";

export const MAX_PLAN_DAYS = 7;
/** Beyond this the search gets slow on a phone. */
export const MAX_PLAN_PLACES = 60;

export type Pace = "relaxed" | "normal" | "packed";

/** When a day starts, and how long visits and travel together should take. */
export const PACES: Record<Pace, { label: string; startMinutes: number; activeMinutes: number }> = {
  relaxed: { label: "Relaxed", startMinutes: 10 * 60, activeMinutes: 6 * 60 },
  normal: { label: "Normal", startMinutes: 9 * 60 + 30, activeMinutes: 8 * 60 },
  packed: { label: "Packed", startMinutes: 9 * 60, activeMinutes: 10 * 60 },
};

const DAY_END = 22 * 60;
/** Used when we don't know how long a place takes, such as a neighbourhood. */
const DEFAULT_VISIT = 60;
const LUNCH_FROM = 11 * 60 + 30;
const LUNCH_UNTIL = 15 * 60;
const DINNER_FROM = 17 * 60 + 30;
const BETWEEN_MEALS = 3 * 60;
const EVENING_FROM = 17 * 60;
const LUNCH_BREAK = 60;

/** Estimates to the minute would look more exact than they are. */
const roundUp5 = (minutes: number) => Math.ceil(minutes / 5) * 5;

export type StopIssue = "closed" | "closed_by_then" | "closes_early";

export type PlannedStop = {
  place: Place;
  /** Estimated minutes from the previous stop; 0 for the first. */
  travelMinutes: number;
  /** A lunch break before this visit, on a day whose places don't include a meal; otherwise 0. */
  lunchMinutes: number;
  /** Spare minutes before this visit starts (waiting for opening, or for a mealtime). */
  freeMinutes: number;
  startMinutes: number;
  endMinutes: number;
  issue?: StopIssue;
};

export type PlannedDay = {
  stops: PlannedStop[];
  visitMinutes: number;
  travelMinutes: number;
  /** More visits and travel than the pace allows, or it runs past 10 PM. */
  tooFull: boolean;
};

export type PlanOptions = {
  days: number;
  pace: Pace;
  /** First day as YYYY-MM-DD, or null when the dates aren't known. */
  startDate: string | null;
};

export function visitMinutesFor(place: Place): number {
  return place.customDurationMinutes ?? (place.details?.typicalDurationMinutes || DEFAULT_VISIT);
}

function hasType(place: Place, pattern: RegExp): boolean {
  return (place.details?.placeTypes ?? []).some((type) => pattern.test(type));
}

/** A sit-down meal, which belongs at lunch or dinner. Museums and malls with a restaurant don't count. */
export function isMeal(place: Place): boolean {
  return (
    hasType(place, /^(restaurant|.*_restaurant)$/) &&
    !hasType(
      place,
      /^(cafe|coffee_shop|bakery|dessert_.*|ice_cream_shop|fast_food_restaurant|museum|market|department_store|shopping_mall|lodging|hotel|amusement_park)$/
    )
  );
}

function parseDate(date: string | null): Date | null {
  const match = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.toISOString().slice(0, 10) === date ? parsed : null;
}

/** The date of the plan's nth day (from 0), or null when there are no dates. */
export function dateOfDay(startDate: string | null, index: number): Date | null {
  const start = parseDate(startDate);
  return start && new Date(start.getTime() + index * 86_400_000);
}

/** 0 = Monday, or null when there are no dates. */
export function weekdayOf(startDate: string | null, index: number): number | null {
  const date = dateOfDay(startDate, index);
  return date && (date.getUTCDay() + 6) % 7;
}

/** The earliest a visit can start at or after `from`, and whether opening hours get in the way. */
function fitVisit(
  windows: OpenWindow[] | null,
  from: number,
  visit: number
): { start: number; end: number; issue?: StopIssue } {
  if (!windows) return { start: from, end: from + visit };
  if (!windows.length) return { start: from, end: from + visit, issue: "closed" };
  const starts = windows
    .map((w) => ({ start: Math.max(from, w.open), close: w.close }))
    // Half an hour, or the whole visit if shorter, is the least worth going for.
    .filter((w) => w.close - w.start >= Math.min(visit, 30));
  if (!starts.length) return { start: from, end: from + visit, issue: "closed_by_then" };
  const best = starts.find((w) => w.close - w.start >= visit) ?? starts[0];
  if (best.start + visit <= best.close) return { start: best.start, end: best.start + visit };
  return { start: best.start, end: best.close, issue: "closes_early" };
}

/** Works out the times of one day for places in a given order. */
export function scheduleDay(places: Place[], weekday: number | null, pace: Pace): PlannedDay {
  const { startMinutes, activeMinutes } = PACES[pace];
  const stops: PlannedStop[] = [];
  let clock = startMinutes;
  let lastMealEnd: number | null = null;
  let visitMinutes = 0;
  let travelMinutes = 0;
  let needsLunch = !places.some(isMeal);

  for (const place of places) {
    const previous = stops.at(-1);
    const travel = previous ? roundUp5(estimateTravelMinutes(previous.place, place)) : 0;
    let arrive = roundUp5(clock) + travel;
    const lunch = needsLunch && previous && arrive >= LUNCH_FROM + 30 && arrive <= LUNCH_UNTIL ? LUNCH_BREAK : 0;
    if (lunch) needsLunch = false;
    arrive += lunch;
    const meal = isMeal(place);

    let from = arrive;
    if (meal) {
      from = Math.max(from, LUNCH_FROM, lastMealEnd === null ? 0 : lastMealEnd + BETWEEN_MEALS);
      if (from > LUNCH_UNTIL) from = Math.max(from, DINNER_FROM);
    } else if (hasType(place, /^(bar|pub|wine_bar|cocktail_bar|night_club)$/)) {
      from = Math.max(from, EVENING_FROM);
    }

    const { start, end, issue } = fitVisit(hoursOn(place.details, weekday), from, visitMinutesFor(place));
    stops.push({
      place,
      travelMinutes: travel,
      lunchMinutes: lunch,
      // The day simply starts later when the first place opens later.
      freeMinutes: previous ? start - arrive : 0,
      startMinutes: start,
      endMinutes: end,
      ...(issue ? { issue } : {}),
    });
    visitMinutes += end - start;
    travelMinutes += travel;
    clock = end;
    if (meal) lastMealEnd = end;
  }

  return {
    stops,
    visitMinutes,
    travelMinutes,
    tooFull: stops.length > 1 && (visitMinutes + travelMinutes > activeMinutes + 30 || clock > DAY_END),
  };
}

function dayCost(places: Place[], weekday: number | null, pace: Pace): number {
  if (!places.length) return 150; // an empty day while other days are busy
  const day = scheduleDay(places, weekday, pace);
  const { activeMinutes } = PACES[pace];
  const active = day.visitMinutes + day.travelMinutes;
  let cost = day.travelMinutes;
  // Squared, so two half-full days cost less than a full one and an empty one.
  cost += (0.3 * active * active) / activeMinutes;
  if (places.length > 1) {
    cost += 8 * Math.max(0, active - activeMinutes);
    cost += 8 * Math.max(0, day.stops[day.stops.length - 1].endMinutes - DAY_END);
  }
  for (const stop of day.stops) {
    cost += 0.3 * stop.freeMinutes;
    if (stop.issue === "closes_early") {
      cost += 4 * (visitMinutesFor(stop.place) - (stop.endMinutes - stop.startMinutes));
    } else if (stop.issue) {
      cost += 5000; // never plan a visit to a closed place
    }
  }
  return cost;
}

/** Leaving a place out costs more than a slightly long day, but less than a very long one. */
const leftOutCost = (place: Place) => 400 + visitMinutesFor(place);

/** Nearest-first walk, starting from the place furthest from the middle. Unknown positions go last. */
function nearestFirst(places: Place[]): Place[] {
  const located = places.filter((p) => p.lat != null && p.lng != null);
  const rest = places.filter((p) => p.lat == null || p.lng == null);
  if (located.length < 3) return [...located, ...rest];
  const middle = {
    ...located[0],
    lat: located.reduce((sum, p) => sum + p.lat!, 0) / located.length,
    lng: located.reduce((sum, p) => sum + p.lng!, 0) / located.length,
  };
  const pick = (from: Place, sign: 1 | -1) =>
    located.reduce((best, p) =>
      sign * (estimateTravelMinutes(from, p) - estimateTravelMinutes(from, best)) < 0 ? p : best
    );
  const walk: Place[] = [];
  let next = pick(middle, -1);
  while (located.length) {
    walk.push(next);
    located.splice(located.indexOf(next), 1);
    if (located.length) next = pick(next, 1);
  }
  return [...walk, ...rest];
}

const swap = (day: Place[], at: number, place: Place) => day.map((p, i) => (i === at ? place : p));

/** How many days the list needs at this pace. A starting point for the form, not a limit. */
export function suggestDays(places: Place[], pace: Pace): number {
  const open = places.filter((p) => !isShut(p.details));
  const minutes = open.reduce((sum, p) => sum + visitMinutesFor(p) + 20, 0);
  const days = Math.max(minutes / PACES[pace].activeMinutes, open.filter(isMeal).length / 2);
  return Math.min(MAX_PLAN_DAYS, Math.max(1, Math.ceil(days)));
}

/**
 * Splits the places into `options.days` ordered lists of place ids. Places that don't fit, or that are
 * closed on every day of the trip, are in none of them: see `leftOutReason`.
 */
export function planDays(all: Place[], options: PlanOptions): string[][] {
  const { pace, startDate } = options;
  const count = Math.min(MAX_PLAN_DAYS, Math.max(1, Math.floor(options.days)));
  const weekdays = Array.from({ length: count }, (_, i) => weekdayOf(startDate, i));
  const places = nearestFirst(all.filter((p) => !isShut(p.details)).slice(0, MAX_PLAN_PLACES));

  const memo = new Map<string, number>();
  const costOf = (day: Place[], index: number): number => {
    if (index === count) return day.reduce((sum, p) => sum + leftOutCost(p), 0);
    const key = `${weekdays[index]}|${day.map((p) => p.id).join("|")}`;
    let cost = memo.get(key);
    if (cost === undefined) memo.set(key, (cost = dayCost(day, weekdays[index], pace)));
    return cost;
  };

  // The last group is the places left out.
  const groups: Place[][] = Array.from({ length: count + 1 }, () => []);
  places.forEach((p, i) => groups[Math.floor((i * count) / places.length)].push(p));

  /** Applies the change if it makes the plan better. */
  const tryChange = (a: number, nextA: Place[], b: number, nextB: Place[]): boolean => {
    const before = costOf(groups[a], a) + (a === b ? 0 : costOf(groups[b], b));
    const after = costOf(nextA, a) + (a === b ? 0 : costOf(nextB, b));
    if (after >= before - 0.01) return false;
    groups[a] = nextA;
    groups[b] = nextB;
    return true;
  };

  const improveOnce = (): boolean => {
    for (let a = 0; a <= count; a++) {
      for (let b = a + 1; b < count; b++) if (tryChange(a, groups[b], b, groups[a])) return true;
      for (let i = 0; i < groups[a].length; i++) {
        const place = groups[a][i];
        const without = groups[a].filter((p) => p !== place);
        for (let b = 0; b <= count; b++) {
          const target = a === b ? without : groups[b];
          for (let at = 0; at <= (b === count ? 0 : target.length); at++) {
            const moved = [...target.slice(0, at), place, ...target.slice(at)];
            if (a === b ? a < count && tryChange(a, moved, a, moved) : tryChange(a, without, b, moved)) return true;
          }
          if (b <= a) continue;
          for (let j = 0; j < groups[b].length; j++) {
            const other = groups[b][j];
            if (tryChange(a, swap(groups[a], i, other), b, swap(groups[b], j, place))) return true;
          }
        }
        if (a === count) continue;
        for (let j = i + 2; j <= groups[a].length; j++) {
          const day = groups[a];
          const turned = [...day.slice(0, i), ...day.slice(i, j).reverse(), ...day.slice(j)];
          if (tryChange(a, turned, a, turned)) return true;
        }
      }
    }
    return false;
  };
  // Every change lowers the cost, so this ends by itself; the cap is for phones.
  for (let i = 0; i < 400 && improveOnce(); i++);

  return groups.slice(0, count).map((day) => day.map((p) => p.id));
}

export type LeftOutReason = "shut" | "closed_on_dates" | "no_room";

/** Why a place isn't in the plan. */
export function leftOutReason(place: Place, options: PlanOptions): LeftOutReason {
  if (isShut(place.details)) return "shut";
  const closedEveryDay = Array.from({ length: options.days }, (_, i) =>
    hoursOn(place.details, weekdayOf(options.startDate, i))
  ).every((windows) => windows?.length === 0);
  return closedEveryDay ? "closed_on_dates" : "no_room";
}

/** Google Maps takes a start, an end and at most nine stops between. */
const MAX_ROUTE_STOPS = 11;

/** The day's route in Google Maps, or null when there is nothing to connect or too much. */
export function buildDayRouteUrl(places: Place[], destination?: string): string | null {
  if (places.length < 2 || places.length > MAX_ROUTE_STOPS) return null;
  // With Google's ids the route shows names; without them, positions are the exact choice.
  const ids = places.map((p) => p.details?.googlePlaceId);
  const byId = ids.every(Boolean);
  const label = (p: Place) =>
    !byId && p.lat != null && p.lng != null
      ? `${p.lat},${p.lng}`
      : [p.name.replaceAll("|", " "), destination].filter(Boolean).join(", ");
  const params = new URLSearchParams({
    api: "1",
    origin: label(places[0]),
    destination: label(places[places.length - 1]),
  });
  const between = places.slice(1, -1);
  if (between.length) params.set("waypoints", between.map(label).join("|"));
  if (byId) {
    params.set("origin_place_id", ids[0]!);
    params.set("destination_place_id", ids[ids.length - 1]!);
    if (between.length) params.set("waypoint_place_ids", ids.slice(1, -1).join("|"));
  }
  return `https://www.google.com/maps/dir/?${params}`;
}
