const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { OUT } = require("../helpers/paths");
const { summarizeOpeningHours, formatPriceRange, estimateVisitMinutes } = require(
  path.join(OUT, "lib/place-facts.js")
);
const { hasVisitFacts } = require(path.join(OUT, "lib/place-details.js"));

const NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const week = (...hours) => NAMES.map((day, i) => `${day}: ${hours[i]}`);

test("the same hours all week", () => {
  // Google uses narrow no-break and thin spaces between the parts.
  const line = "9:00\u202fAM\u2009–\u20096:00\u202fPM";
  assert.deepEqual(summarizeOpeningHours(week(...Array(7).fill(line))), {
    openingHours: "9:00 AM – 6:00 PM",
    openingDays: "Every day",
  });
});

test("a Monday closure doesn't make the place look closed", () => {
  const h = "10:00 AM – 6:00 PM";
  assert.deepEqual(summarizeOpeningHours(week("Closed", h, h, h, h, h, h)), {
    openingHours: h,
    openingDays: "Tue–Sun · Closed Mon",
  });
});

test("days with other hours are named, in any day order", () => {
  const h = "10:00 AM – 6:00 PM";
  const late = "10:00 AM – 9:00 PM";
  const lines = week(h, "Closed", late, h, h, late, h);
  const expected = {
    openingHours: h,
    openingDays: "Mon, Thu, Fri, Sun · Wed, Sat 10:00 AM – 9:00 PM · Closed Tue",
  };
  assert.deepEqual(summarizeOpeningHours(lines), expected);
  assert.deepEqual(summarizeOpeningHours([lines[6], ...lines.slice(0, 6)]), expected);
});

test("lunch and dinner sittings, closed all week, and nothing known", () => {
  const split = "12:00 – 2:30 PM, 7:00 – 10:30 PM";
  assert.equal(summarizeOpeningHours(week(...Array(7).fill(split))).openingHours, split);
  assert.deepEqual(summarizeOpeningHours(week(...Array(7).fill("Closed"))), {
    openingHours: "Closed",
    openingDays: "Mon–Sun",
  });
  assert.deepEqual(summarizeOpeningHours(undefined), {});
  assert.deepEqual(summarizeOpeningHours([]), {});
});

test("a place that has shut says so", () => {
  assert.deepEqual(summarizeOpeningHours(week(...Array(7).fill("9:00 AM – 5:00 PM")), "CLOSED_PERMANENTLY"), { openingHours: "Permanently closed" });
  assert.deepEqual(summarizeOpeningHours(undefined, "CLOSED_TEMPORARILY"), { openingHours: "Temporarily closed" });
});

test("price ranges", () => {
  const range = (currencyCode, low, high) => ({
    ...(low == null ? {} : { startPrice: { currencyCode, units: low } }),
    ...(high == null ? {} : { endPrice: { currencyCode, units: high } }),
  });
  assert.equal(formatPriceRange(range("JPY", "1000", "2000")), "¥1,000–2,000");
  assert.equal(formatPriceRange(range("EUR", "100")), "€100+");
  assert.equal(formatPriceRange(range("KRW", null, "10000")), "Under ₩10,000");
  assert.equal(formatPriceRange(range("KRW", "1", "10000")), "Under ₩10,000");
  assert.equal(formatPriceRange({ startPrice: { currencyCode: "USD" }, endPrice: { currencyCode: "USD", units: "10" } }), "Under $10");
  for (const bad of [undefined, {}, range("not a code", "1", "2"), range("USD", "20", "10"), range("USD", "x", "10")]) {
    assert.equal(formatPriceRange(bad), undefined);
  }
});

test("visit length follows the main type, then the most telling of the others", () => {
  const cases = [
    [["bar", "restaurant", "food"], "french_restaurant", 90],
    [["restaurant", "bar"], "bar", 60],
    [["tourist_attraction", "museum", "point_of_interest"], "tourist_attraction", 120],
    [["amusement_park", "tourist_attraction"], "amusement_park", 360],
    [["historical_landmark", "tourist_attraction"], "historical_landmark", 90],
    [["convenience_store", "store"], "convenience_store", 20],
    [["restaurant", "ramen_restaurant"], "ramen_restaurant", 45],
    [["locality", "political"], "locality", undefined],
    [["point_of_interest", "establishment"], undefined, undefined],
    [undefined, undefined, undefined],
  ];
  for (const [types, primary, minutes] of cases) {
    assert.equal(estimateVisitMinutes(types, primary), minutes, String(primary));
  }
});

test("a city has no hours, price or visit length to show", () => {
  assert.equal(hasVisitFacts({ priceLabel: "—", rating: 4.5 }), false);
  assert.equal(hasVisitFacts({ priceLabel: "$$" }), true);
  assert.equal(hasVisitFacts({ priceLabel: "—", openingHours: "24 hours" }), true);
});
