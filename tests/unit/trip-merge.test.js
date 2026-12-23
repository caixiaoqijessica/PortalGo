// Merging the places found in a trip's videos (lib/trips/merge.ts): when two places are the same,
// what a merge keeps, and that merging never loses a place or a video and is safe to repeat.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;

const merge = require(path.join(out, "lib/trips/merge.js"));
const { planMerge, samePlace, namesMatch, normalizePlaceName, distanceMeters, MERGE_RADIUS_M, MAX_PLACES_PER_VIDEO } = merge;

// Time Out Market, Lisbon, and points a known distance north of it (1e-5 degrees of latitude is ~1.11 m).
const MARKET = { lat: 38.7069, lng: -9.1459 };
const north = (m) => ({ lat: MARKET.lat + m / 111_195, lng: MARKET.lng });
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";

const onTrip = (o) => ({ id: o.id ?? "p1", name: "Time Out Market", googlePlaceId: null, lat: null, lng: null, details: {}, sourceIds: [S1], ...o });

// ---------------------------------------------------------------- matching

test("names are compared without case, accents, punctuation or extra spaces", () => {
  assert.equal(normalizePlaceName("  Pastéis   de Belém! "), "pasteis de belem");
  assert.equal(normalizePlaceName("A Cevicheria & Co."), "a cevicheria and co");
  assert.equal(normalizePlaceName("すし匠"), "すし匠");
  assert.equal(normalizePlaceName("!!!"), "");
});

test("names match when equal, or when the shorter (two words or more) appears whole in the longer", () => {
  assert.equal(namesMatch("Time Out Market", "TIME OUT MARKET"), true);
  assert.equal(namesMatch("Time Out Market", "Time Out Market Lisboa"), true);
  assert.equal(namesMatch("Mercado da Ribeira", "Time Out Market"), false);
  // One word is too little to go on: "Bar" is not "Bar Trench".
  assert.equal(namesMatch("Bar", "Bar Trench"), false);
  // Whole words only.
  assert.equal(namesMatch("Time Out Mark", "Time Out Market"), false);
  assert.equal(namesMatch("", ""), false);
});

test("distances are great-circle metres", () => {
  assert.ok(Math.abs(distanceMeters(MARKET, north(100)) - 100) < 0.5);
  assert.equal(distanceMeters(MARKET, MARKET), 0);
});

test("two places with Google ids are the same only when the ids are", () => {
  const a = { name: "Starbucks", googlePlaceId: "id-a", ...MARKET };
  assert.equal(samePlace(a, { ...a }), true);
  // Same name, same spot, different id: two places (Google knows best).
  assert.equal(samePlace(a, { ...a, googlePlaceId: "id-b" }), false);
  // Same id, different name and far away: still one place.
  assert.equal(samePlace(a, { name: "Somewhere else", googlePlaceId: "id-a", lat: 0, lng: 0 }), true);
});

test("without ids, places are the same when close and their names match", () => {
  const a = { name: "Time Out Market", googlePlaceId: "id-a", ...MARKET };
  const near = { name: "Time Out Market Lisboa", googlePlaceId: null, ...north(MERGE_RADIUS_M - 10) };
  assert.equal(samePlace(a, near), true);
  assert.equal(samePlace(a, { ...near, ...north(MERGE_RADIUS_M + 10) }), false);
  assert.equal(samePlace(a, { ...near, name: "Manteigaria" }), false);
});

test("without coordinates, only an exact name match counts", () => {
  const a = { name: "Time Out Market", googlePlaceId: null, ...MARKET };
  assert.equal(samePlace(a, { name: "time-out market", googlePlaceId: null, lat: null, lng: null }), true);
  assert.equal(samePlace(a, { name: "Time Out Market Lisboa", googlePlaceId: null, lat: null, lng: null }), false);
});

// ---------------------------------------------------------------- planning

test("a trip's first video adds every place, each listing the video", () => {
  const plan = planMerge([], [
    { name: "Time Out Market", ...MARKET, details: { googlePlaceId: "id-market", rating: 4.5 } },
    { name: "Pastéis de Belém", lat: 38.6975, lng: -9.2032 },
  ], S1);
  assert.equal(plan.updates.length, 0);
  assert.equal(plan.placesInVideo, 2);
  assert.deepEqual(plan.inserts, [
    { name: "Time Out Market", ...MARKET, googlePlaceId: "id-market", details: { googlePlaceId: "id-market", rating: 4.5 }, sourceIds: [S1] },
    { name: "Pastéis de Belém", lat: 38.6975, lng: -9.2032, googlePlaceId: null, details: {}, sourceIds: [S1] },
  ]);
});

test("a place seen in a second video gains that video and fills gaps, but keeps what the trip has", () => {
  const existing = [onTrip({ googlePlaceId: "id-market", ...MARKET, details: { whyVisit: "From video one.", rating: 4.5 } })];
  const plan = planMerge(existing, [
    { name: "Time Out Market Lisboa", lat: 1, lng: 1, details: { googlePlaceId: "id-market", whyVisit: "From video two.", photoUrl: "p.jpg" } },
  ], S2);
  assert.equal(plan.inserts.length, 0);
  assert.equal(plan.placesInVideo, 1);
  assert.deepEqual(plan.updates, [{
    id: "p1",
    values: {
      name: "Time Out Market",
      googlePlaceId: "id-market",
      ...MARKET,
      details: { whyVisit: "From video one.", rating: 4.5, googlePlaceId: "id-market", photoUrl: "p.jpg" },
      sourceIds: [S1, S2],
    },
  }]);
});

test("a place the trip couldn't locate takes the id and coordinates a later video found", () => {
  const plan = planMerge([onTrip({})], [{ name: "Time Out Market", ...MARKET, details: { googlePlaceId: "id-market" } }], S2);
  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0].values.googlePlaceId, "id-market");
  assert.equal(plan.updates[0].values.lat, MARKET.lat);
  assert.equal(plan.updates[0].values.lng, MARKET.lng);
});

test("saving the same video again changes nothing", () => {
  const found = [
    { name: "Time Out Market", ...MARKET, details: { googlePlaceId: "id-market", rating: 4.5 } },
    { name: "Manteigaria", ...north(400) },
  ];
  const first = planMerge([], found, S1);
  const trip = first.inserts.map((values, i) => ({ id: `p${i}`, ...values }));
  const again = planMerge(trip, found, S1);
  assert.deepEqual(again.inserts, []);
  assert.deepEqual(again.updates, []);
  assert.equal(again.placesInVideo, 2);
});

test("nothing new is not a change, whatever order the stored details' keys are in", () => {
  const existing = [onTrip({ googlePlaceId: "id-market", ...MARKET, details: { rating: 4.5, googlePlaceId: "id-market" }, sourceIds: [S1, S2] })];
  const plan = planMerge(existing, [{ name: "Time Out Market", ...MARKET, details: { googlePlaceId: "id-market", rating: 4.1 } }], S2);
  assert.deepEqual(plan.updates, []);
});

test("one place named twice in a video is added once", () => {
  const plan = planMerge([], [
    { name: "Time Out Market", ...MARKET },
    { name: "time out market!", ...north(20) },
  ], S1);
  assert.equal(plan.inserts.length, 1);
  assert.equal(plan.placesInVideo, 1);
});

test("an id match beats a name-and-distance match, so no two places end up with one id", () => {
  const existing = [
    onTrip({ id: "near", name: "Time Out Market", ...MARKET }),
    onTrip({ id: "by-id", name: "Mercado da Ribeira", googlePlaceId: "id-market", ...north(5000) }),
  ];
  const plan = planMerge(existing, [{ name: "Time Out Market", ...MARKET, googlePlaceId: "id-market" }], S2);
  assert.deepEqual(plan.updates.map((u) => u.id), ["by-id"]);
  assert.equal(plan.inserts.length, 0);
});

test("places with different Google ids stay apart even with the same name and spot", () => {
  const existing = [onTrip({ name: "Starbucks", googlePlaceId: "id-a", ...MARKET })];
  const plan = planMerge(existing, [{ name: "Starbucks", ...MARKET, googlePlaceId: "id-b" }], S2);
  assert.equal(plan.inserts.length, 1);
  assert.deepEqual(plan.updates, []);
});

test("unusable input is cleaned: no name is skipped, long names clipped, bad coordinates dropped", () => {
  const plan = planMerge([], [
    { name: "   " },
    { name: 42 },
    { name: "x".repeat(250), lat: 91, lng: 0 },
    { name: "Nowhere", lat: Number.NaN, lng: 10 },
    { name: "Half", lat: 10 },
    { name: "Odd id", googlePlaceId: "  ", details: ["not", "an", "object"] },
  ], S1);
  assert.equal(plan.inserts.length, 4);
  assert.equal(plan.inserts[0].name.length, 200);
  for (const p of plan.inserts) {
    assert.equal(p.lat, null);
    assert.equal(p.lng, null);
  }
  assert.equal(plan.inserts[3].googlePlaceId, null);
  assert.deepEqual(plan.inserts[3].details, {});
});

test("a runaway extraction is cut at the per-video limit", () => {
  const found = Array.from({ length: MAX_PLACES_PER_VIDEO + 10 }, (_, i) => ({ name: `Place ${i}`, googlePlaceId: `id-${i}` }));
  const plan = planMerge([], found, S1);
  assert.equal(plan.inserts.length, MAX_PLACES_PER_VIDEO);
});

test("places on the trip that the video doesn't mention are left alone", () => {
  const existing = [onTrip({ id: "other", name: "Manteigaria", ...north(400) })];
  const plan = planMerge(existing, [{ name: "Time Out Market", ...MARKET }], S2);
  assert.deepEqual(plan.updates, []);
  assert.equal(plan.inserts.length, 1);
  assert.equal(plan.placesInVideo, 1);
});
