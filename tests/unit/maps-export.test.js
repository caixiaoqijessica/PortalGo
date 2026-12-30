// Google Maps links and the KML file (lib/url-utils, lib/google-maps-export).
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, after } = require("node:test");
const { OUT } = require("../helpers/paths");
const { buildGoogleMapsPlaceUrl } = require(path.join(OUT, "lib/url-utils.js"));
const maps = require(path.join(OUT, "lib/google-maps-export.js"));

const place = (over = {}) => ({ id: "1", name: "Café & Co", confidence: 90, ...over });
after(() => { delete global.document; delete global.window; });

test("a place opens as itself when Google's id is known, else at its position, else as a search", () => {
  const url = new URL(buildGoogleMapsPlaceUrl(place({ lat: 1.3, lng: 103.8, details: { googlePlaceId: "ChIJ1" } }), "Singapore"));
  assert.equal(url.searchParams.get("query"), "Café & Co, Singapore");
  assert.equal(url.searchParams.get("query_place_id"), "ChIJ1");
  assert.equal(new URL(buildGoogleMapsPlaceUrl(place({ lat: 1.3, lng: 103.8 }), "Singapore")).searchParams.get("query"), "1.3,103.8");
  assert.equal(new URL(buildGoogleMapsPlaceUrl(place(), "Singapore")).searchParams.get("query"), "Café & Co, Singapore");
});

test("the KML file is named after the list in any alphabet", () => {
  assert.equal(maps.kmlFileName("5 Cafés in Paris!"), "5-cafés-in-paris.kml");
  assert.equal(maps.kmlFileName("東京の旅"), "東京の旅.kml");
  assert.equal(maps.kmlFileName("../../🍜"), "portalgo-places.kml");
  assert.equal(Array.from(maps.kmlFileName("ñ".repeat(300))).length, 84);
});

test("each place opens in exactly one tab", async () => {
  const opened = [];
  global.window = { confirm: () => true };
  global.document = {
    createElement: () => ({ click() { opened.push(this.href); } }),
    body: { appendChild() {}, removeChild() {} },
  };
  const places = Array.from({ length: 6 }, (_, i) => place({ id: String(i), name: `P${i}` }));
  assert.equal(maps.exportOpenPlaceTabs(places, "Paris"), true);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(opened.length, 6);
  assert.equal(new Set(opened).size, 6);
});
