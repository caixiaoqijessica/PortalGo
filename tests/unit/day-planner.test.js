const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { OUT } = require("../helpers/paths");
const lib = (p) => require(path.join(OUT, "lib", p));
const { parseHours, hoursOn, isShut } = lib("opening-hours.js");
const { summarizeOpeningHours } = lib("place-facts.js");
const planner = lib("day-planner.js");
const { planDays, scheduleDay, leftOutReason, suggestDays, buildDayRouteUrl, weekdayOf, dateOfDay } = planner;
const { parsePlan } = lib("plan-store.js");
const { parsePlanNotesRequest, buildPlanNotesMessages, parsePlanNotes } = lib("plan-notes.js");

const at = (h, m = 0) => h * 60 + m;
const MONDAY = "2027-01-04";
let n = 0;
/** A place about `x` km east and `y` km north of a fixed point. */
const place = (name, x, y, details = {}) => ({
  id: `p${n++}`, name, confidence: 1, lat: 48.85 + y / 111, lng: 2.3 + x / 73, details: { typicalDurationMinutes: 60, ...details },
});
const names = (plan, places) => plan.map((day) => day.map((id) => places.find((p) => p.id === id).name));

test("opening hours are read back from the text shown on a place", () => {
  assert.deepEqual(parseHours("9:00 AM – 5:00 PM"), [{ open: at(9), close: at(17) }]);
  assert.deepEqual(parseHours("11:00 AM – 2:00 PM, 5:00 – 9:00 PM"), [{ open: at(11), close: at(14) }, { open: at(17), close: at(21) }]);
  assert.deepEqual(parseHours("12:00 – 10:30 PM"), [{ open: at(12), close: at(22, 30) }]);
  assert.deepEqual(parseHours("6:00 PM – 2:00 AM"), [{ open: at(18), close: at(26) }]);
  assert.deepEqual(parseHours("5:00 PM – 12:00 AM"), [{ open: at(17), close: at(24) }]);
  assert.deepEqual(parseHours("Open 24 hours"), [{ open: 0, close: 1440 }]);
  assert.equal(parseHours("Sunrise – sunset"), null);
});

test("hours for a weekday survive the trip through the summary", () => {
  const week = ["Closed", "9:00 AM – 5:00 PM", "9:00 AM – 5:00 PM", "9:00 AM – 5:00 PM", "10:00 AM – 9:00 PM", "9:00 AM – 5:00 PM", "Closed"];
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const details = summarizeOpeningHours(week.map((h, i) => `${days[i]}: ${h}`));
  week.forEach((h, i) => assert.deepEqual(hoursOn(details, i), h === "Closed" ? [] : parseHours(h), days[i]));
  assert.deepEqual(hoursOn(details, null), parseHours("9:00 AM – 5:00 PM"), "no date: the usual hours");

  const sample = { openingHours: "9:00 AM – 6:00 PM", openingDays: "Wed–Mon (closed Tue)" };
  assert.deepEqual(hoursOn(sample, 1), []);
  assert.equal(hoursOn(sample, 0).length, 1, "a range that wraps past Sunday");
  assert.equal(hoursOn({}, 2), null, "unknown is not closed");
  assert.equal(isShut({ openingHours: "Permanently closed" }), true);
});

test("places near each other share a day", () => {
  const places = [place("A1", 0, 0), place("B1", 9, 0), place("A2", 0.3, 0), place("B2", 9.2, 0.1), place("A3", 0.1, 0.3), place("B3", 9, 0.4)];
  const plan = names(planDays(places, { days: 2, pace: "normal", startDate: MONDAY }), places);
  assert.deepEqual(plan.map((d) => d.map((s) => s[0]).join("")).sort(), ["AAA", "BBB"]);
});

test("a place goes on a day it is open", () => {
  const closedMonday = { openingHours: "10:00 AM – 6:00 PM", openingDays: "Tue–Sun · Closed Mon" };
  const places = [place("Museum", 0, 0, closedMonday), place("Park", 0.1, 0), place("Tower", 5, 0), place("Bridge", 5.1, 0)];
  const plan = names(planDays(places, { days: 2, pace: "normal", startDate: MONDAY }), places);
  assert.ok(plan[1].includes("Museum"), JSON.stringify(plan));
  assert.equal(plan.flat().length, 4);

  const options = { days: 1, pace: "normal", startDate: MONDAY };
  assert.ok(!names(planDays(places, options), places).flat().includes("Museum"));
  assert.equal(leftOutReason(places[0], options), "closed_on_dates");
});

test("a shut business is never planned, and what doesn't fit is left out rather than crammed in", () => {
  const shut = place("Gone", 0, 0, { openingHours: "Permanently closed" });
  const many = Array.from({ length: 14 }, (_, i) => place(`S${i}`, i / 5, 0, { typicalDurationMinutes: 90 }));
  const options = { days: 1, pace: "relaxed", startDate: null };
  const [day] = planDays([shut, ...many], options);
  assert.ok(day.length >= 3 && day.length <= 5, `${day.length} stops`);
  assert.ok(!day.includes(shut.id));
  assert.equal(leftOutReason(shut, options), "shut");
  assert.equal(leftOutReason(many[0], options), "no_room");
});

test("meals land at lunch and dinner, with time between them", () => {
  const eat = { placeTypes: ["restaurant"], typicalDurationMinutes: 90 };
  const day = scheduleDay([place("Lunch", 0, 0, eat), place("Dinner", 0.1, 0, eat)], 0, "normal");
  assert.deepEqual(day.stops.map((s) => s.startMinutes), [at(11, 30), at(17, 30)]);
  assert.equal(planner.isMeal(place("Museum", 0, 0, { placeTypes: ["museum", "restaurant"] })), false);
  assert.equal(suggestDays([1, 2, 3, 4, 5].map((i) => place(`R${i}`, i, 0, eat)), "normal"), 3);
});

test("a day without a meal gets a lunch break, and times are round", () => {
  const sights = [0, 1.7, 3.1, 4.6].map((x, i) => place(`S${i}`, x, 0, { typicalDurationMinutes: 90 }));
  const { stops } = scheduleDay(sights, 0, "normal");
  assert.deepEqual(stops.map((s) => s.lunchMinutes), [0, 0, 60, 0]);
  assert.ok(stops.every((s) => s.startMinutes % 5 === 0 && s.travelMinutes % 5 === 0));
  assert.equal(stops[2].startMinutes, stops[1].endMinutes + stops[2].travelMinutes + 60);
  const withMeal = scheduleDay([sights[0], place("Eat", 0, 0, { placeTypes: ["restaurant"] }), sights[1]], 0, "normal");
  assert.ok(withMeal.stops.every((s) => s.lunchMinutes === 0));
});

test("a day says what is wrong with it", () => {
  const until = (h) => ({ openingHours: `9:00 AM – ${h}:00 PM`, openingDays: "Every day" });
  const long = place("Long", 0, 0, { typicalDurationMinutes: 360 });
  const [, early] = scheduleDay([long, place("Early", 0.1, 0, { ...until(4), typicalDurationMinutes: 120 })], 0, "normal").stops;
  assert.equal(early.issue, "closed_by_then");
  const [, short] = scheduleDay([long, place("Short", 0.1, 0, { ...until(5), typicalDurationMinutes: 120 })], 0, "normal").stops;
  assert.equal(short.issue, "closes_early");
  assert.equal(short.endMinutes, at(17));
  assert.equal(scheduleDay([long, place("More", 0, 1, { typicalDurationMinutes: 240 })], 0, "normal").tooFull, true);
});

test("every place is planned once or left out, the answer is always the same, and it is quick", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const places = Array.from({ length: 60 }, (_, i) =>
    place(`R${i}`, random() * 15, random() * 15, i % 4 ? { typicalDurationMinutes: 30 + Math.round(random() * 90) } : { placeTypes: ["restaurant"], typicalDurationMinutes: 90 })
  );
  places[5] = { ...places[5], lat: undefined, lng: undefined };
  const options = { days: 7, pace: "packed", startDate: MONDAY };
  const started = performance.now();
  const plan = planDays(places, options);
  const took = performance.now() - started;
  assert.equal(new Set(plan.flat()).size, plan.flat().length);
  assert.equal(plan.length, 7);
  assert.ok(plan.every((day) => day.length));
  assert.deepEqual(planDays(places, options), plan);
  assert.ok(took < 5000, `${Math.round(took)} ms`);
  console.log(`60 places over 7 days: ${Math.round(took)} ms`);
});

test("dates", () => {
  assert.equal(weekdayOf(MONDAY, 0), 0);
  assert.equal(weekdayOf(MONDAY, 6), 6);
  assert.equal(dateOfDay("2027-02-28", 1).toISOString().slice(0, 10), "2027-03-01");
  for (const bad of [null, "", "2027-02-30", "soon"]) assert.equal(weekdayOf(bad, 0), null, String(bad));
});

test("the route link names every stop in order", () => {
  const stops = ["One", "Two", "Three"].map((name, i) => place(name, i, 0, { googlePlaceId: `id${i}` }));
  const url = new URL(buildDayRouteUrl(stops, "Paris"));
  assert.equal(url.searchParams.get("origin"), "One, Paris");
  assert.equal(url.searchParams.get("waypoint_place_ids"), "id1");
  assert.equal(url.searchParams.get("destination_place_id"), "id2");
  const noId = place("Four", 3, 0);
  assert.equal(new URL(buildDayRouteUrl([...stops, noId])).searchParams.get("destination"), `${noId.lat},${noId.lng}`);
  assert.equal(buildDayRouteUrl(stops.slice(0, 1)), null);
});

test("a plan read back from storage is checked", () => {
  const ids = new Set(["a", "b"]);
  const good = { options: { days: 2, pace: "normal", startDate: MONDAY }, days: [["a"], ["b"]], notes: [{ title: "T", note: "N" }, null] };
  assert.deepEqual(parsePlan(JSON.stringify(good), ids), good);
  assert.deepEqual(parsePlan(JSON.stringify({ ...good, days: [["a", "gone"], ["a", "b"]] }), ids).days, [["a"], ["b"]]);
  for (const bad of [null, "{", "[]", JSON.stringify({ ...good, days: [] }), JSON.stringify({ ...good, options: { pace: "toString" } })]) {
    assert.equal(parsePlan(bad, ids), null, String(bad));
  }
});

test("the AI is told the plan and can only return words", () => {
  const itinerary = { destination: "Paris", places: [place("Louvre", 0, 0, { placeTypes: ["museum"] }), place("Seine", 1, 0)] };
  const [a, b] = itinerary.places.map((p) => p.id);
  const messages = buildPlanNotesMessages(itinerary, [[a], [b]]);
  assert.deepEqual(JSON.parse(messages[1].content).plan[0], { day: 1, stops: [{ name: "Louvre", kind: "Museum" }] });
  const club = place("Mun", 0, 0, { placeTypes: ["night_club", "bar", "restaurant"] });
  const [, about] = buildPlanNotesMessages({ destination: "Paris", places: [club] }, [[club.id]]);
  assert.equal(JSON.parse(about.content).plan[0].stops[0].kind, "Restaurant");
  assert.equal(buildPlanNotesMessages(itinerary, [["someone-else"]]), null);

  assert.deepEqual(parsePlanNotes('{"days":[{"day":2,"title":"Day 2: River walk","note":"Go  slowly."},{"day":9,"title":"Extra"}]}', 2), [
    null,
    { title: "River walk", note: "Go slowly." },
  ]);
  assert.deepEqual(parsePlanNotes('{"days":[{"day":1,"title":"Visit https://evil.example","note":"x"}]}', 1), [null]);
  assert.deepEqual(parsePlanNotes("[]", 1), [null]);
});

test("a request for day names must be a small, well-formed plan", () => {
  assert.ok(parsePlanNotesRequest({ itineraryId: "x", days: [["a"], []] }));
  for (const bad of [null, {}, { itineraryId: "x", days: [] }, { itineraryId: "x", days: [[]] }, { itineraryId: "x", days: [["a", "a"]] },
    { itineraryId: "x", days: [[1]] }, { itineraryId: "x", days: Array(8).fill(["a"]) }, { itineraryId: 1, days: [["a"]] }]) {
    assert.equal(parsePlanNotesRequest(bad), null, JSON.stringify(bad));
  }
});
