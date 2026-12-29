/**
 * Turns Google Places fields into the hours, price and visit length shown on a place.
 * Pure functions: no network, no environment.
 */

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon, Wed–Fri" from day numbers in order (0 = Monday). Three or more in a row become a range. */
function dayList(days: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < days.length; ) {
    let end = i;
    while (end + 1 < days.length && days[end + 1] === days[end] + 1) end++;
    if (end - i >= 2) parts.push(`${DAYS[days[i]]}–${DAYS[days[end]]}`);
    else for (let k = i; k <= end; k++) parts.push(DAYS[days[k]]);
    i = end + 1;
  }
  return parts.join(", ");
}

/**
 * Sums up a week. `openingHours` is what most open days have; `openingDays` says which days those
 * are, then any days with other hours, then the closed ones: "Mon–Thu · Fri 10:00 AM – 9:00 PM · Closed Sun".
 * `weekdays` is Google's list, one "Monday: 9:00 AM – 5:00 PM" per day, in an order that varies by locale.
 */
export function summarizeOpeningHours(weekdays?: string[], businessStatus?: string): {
  openingHours?: string;
  openingDays?: string;
} {
  if (businessStatus === "CLOSED_PERMANENTLY") return { openingHours: "Permanently closed" };
  if (businessStatus === "CLOSED_TEMPORARILY") return { openingHours: "Temporarily closed" };

  const byHours = new Map<string, number[]>();
  const closed: number[] = [];
  const week = (weekdays ?? [])
    .map((line) => {
      const colon = line.indexOf(":");
      return {
        day: DAYS.indexOf(line.slice(0, 3)),
        // Google separates times with thin and narrow no-break spaces.
        hours: line.slice(colon + 1).replace(/\s+/g, " ").trim(),
      };
    })
    .filter(({ day, hours }) => day >= 0 && hours)
    .sort((a, b) => a.day - b.day);

  for (const { day, hours } of week) {
    if (/^closed$/i.test(hours)) closed.push(day);
    else byHours.set(hours, [...(byHours.get(hours) ?? []), day]);
  }
  if (!week.length) return {};
  if (!byHours.size) return { openingHours: "Closed", openingDays: dayList(closed) };

  // The sort is stable, so a tie goes to the hours that come first in the week.
  const [main, ...others] = [...byHours].sort((a, b) => b[1].length - a[1].length);
  if (main[1].length === 7) return { openingHours: main[0], openingDays: "Every day" };
  return {
    openingHours: main[0],
    openingDays: [
      dayList(main[1]),
      ...others.map(([hours, days]) => `${dayList(days)} ${hours}`),
      ...(closed.length ? [`Closed ${dayList(closed)}`] : []),
    ].join(" · "),
  };
}

type Money = { currencyCode?: string; units?: string };
export type GooglePriceRange = { startPrice?: Money; endPrice?: Money };

/** "¥1,000–2,000", or "$100+" when Google gives no upper end. */
export function formatPriceRange(range?: GooglePriceRange): string | undefined {
  const currency = range?.startPrice?.currencyCode ?? range?.endPrice?.currencyCode;
  if (!range || !currency) return undefined;
  // Google leaves `units` out when it is zero.
  const low = Number(range.startPrice?.units ?? 0);
  const high = range.endPrice ? Number(range.endPrice.units ?? 0) : null;
  if (!Number.isFinite(low) || (high !== null && !(high > low))) return undefined;
  if (high === null && low <= 0) return undefined;
  try {
    const money = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    });
    if (high === null) return `${money.format(low)}+`;
    // The lowest band starts at one unit: "₩1–10,000" only means "under ₩10,000".
    if (low <= 1) return `Under ${money.format(high)}`;
    return `${money.format(low)}–${high.toLocaleString("en-US")}`;
  } catch {
    return undefined; // not a currency code
  }
}

/**
 * Usual visit length in minutes by kind of place. These are PortalGo's rough estimates, not Google's
 * data. Order matters: a place has several types, and the first match here wins, so the specific
 * kinds come before the general ones.
 */
const VISIT_MINUTES: [RegExp, number][] = [
  // Whole areas: no meaningful visit length.
  [/^(locality|political|country|administrative_area_level_\d|sublocality.*|colloquial_area|archipelago|continent)$/, 0],
  [/^(amusement_park|water_park|ski_resort|theme_park)$/, 360],
  [/^(national_park|hiking_area|island)$/, 240],
  [/^(zoo|wildlife_park|safari_park)$/, 180],
  [/^(aquarium|museum|.*_museum|castle|palace|botanical_garden|beach|spa|public_bath|shopping_mall|stadium|arena)$/, 120],
  [/^(department_store|art_gallery|performing_arts_theater|night_club|cultural_center)$/, 90],
  [/^(food_court|market|farmers_market|flea_market)$/, 60],
  [/^(convenience_store|meal_takeaway|fast_food_restaurant)$/, 20],
  [/^(ice_cream_shop|dessert_shop|confectionery|bakery|candy_store|donut_shop)$/, 30],
  [/^(cafe|coffee_shop|tea_house|dessert_restaurant|ramen_restaurant|noodle_shop|cat_cafe)$/, 45],
  [/^(bar|pub|wine_bar|cocktail_bar|bar_and_grill)$/, 60],
  [/^(restaurant|.*_restaurant)$/, 90],
  [/^(observation_deck|garden|plaza|park|city_park|marina|library|.*store)$/, 60],
  [/^(place_of_worship|church|mosque|.*_temple|shinto_shrine|synagogue|monument|sculpture|bridge)$/, 45],
  [/^(historical_place|historical_landmark|cultural_landmark|tourist_attraction)$/, 90],
];

function minutesFor(types: string[]): number | undefined {
  for (const [pattern, minutes] of VISIT_MINUTES) {
    if (types.some((type) => pattern.test(type))) return minutes;
  }
  return undefined;
}

/** The place's main type decides when it is specific; otherwise all its types are looked at. */
export function estimateVisitMinutes(types: string[] = [], primaryType?: string): number | undefined {
  const general = !primaryType || /^(tourist_attraction|historical_|cultural_landmark|store$|point_of_interest)/.test(primaryType);
  const minutes = (general ? undefined : minutesFor([primaryType])) ?? minutesFor(types);
  return minutes || undefined;
}
