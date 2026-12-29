const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { OUT } = require("../helpers/paths");
const { nameFits } = require(path.join(OUT, "lib/place-match.js"));
const { needsVisionFallback } = require(path.join(OUT, "lib/vision-fallback.js"));
const { llmTimeoutMs } = require(path.join(OUT, "lib/zhipu.js"));
const { fetchGooglePlaceDetails } = require(path.join(OUT, "lib/google-places-enrich.js"));

const realFetch = global.fetch;
const realKey = process.env.GOOGLE_PLACES_API_KEY;
after(() => {
  global.fetch = realFetch;
  if (realKey === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
  else process.env.GOOGLE_PLACES_API_KEY = realKey;
});

const SEOUL = { lat: 37.566, lng: 126.978 };
const place = (text, primaryType, latitude = 37.56, longitude = 126.98) => ({
  displayName: { text }, primaryType, types: [primaryType], location: { latitude, longitude },
});

/** Answers the search with the city, then the one without it. Returns what was found and what was asked. */
async function lookUp(name, withCity, alone = []) {
  process.env.GOOGLE_PLACES_API_KEY = "test-key";
  const asked = [];
  global.fetch = async (_url, init) => {
    const { textQuery } = JSON.parse(init.body);
    asked.push(textQuery);
    return new Response(JSON.stringify({ places: textQuery.endsWith(", Seoul") ? withCity : alone }), { status: 200 });
  };
  const result = await fetchGooglePlaceDetails(name, SEOUL, "Seoul");
  return { result, asked };
}

test("names that mean the same place", () => {
  for (const [asked, found, city] of [
    ["Kinugawa Rive Gauche", "Kinugawa", "Paris"],
    ["Palácio Gyeongbokgung", "Gyeongbokgung Palace", "Seoul"],
    ["Time Out Market", "Time Out Market Lisboa", "Lisbon"],
    ["수원화성", "Hwaseong Fortress", "Seoul"],
    ["GIGI", "Gigi Paris", "Paris"],
    ["TeamLab Borderless", "teamLab Borderless: MORI Building", "Tokyo"],
    ["Too Tac Tac", "TOO TacTac", "Paris"],
  ]) assert.equal(nameFits(asked, found, city), true, `${asked} / ${found}`);
  for (const [asked, found, city] of [
    ["Gangchon Rail Park", "Hwarangdae Railroad Park", "Seoul"],
    ["Seoul Forest", "Seoul Station", "Seoul"],
  ]) assert.equal(nameFits(asked, found, city), false, `${asked} / ${found}`);
});

test("a day trip is searched for without the city, not taken from an office in it", async () => {
  const { result, asked } = await lookUp(
    "Nami island",
    [place("Nami Island Seoul Office", "corporate_office")],
    [place("Nami Island", "tourist_attraction", 37.79, 127.526)]
  );
  assert.deepEqual(asked, ["Nami island, Seoul", "Nami island"]);
  assert.deepEqual(result.position, { lat: 37.79, lng: 127.526 });
});

test("a good first answer costs one search; the right one further down is taken", async () => {
  const one = await lookUp("Mil Toast", [place("Miltoast House", "cafe")]);
  assert.equal(one.asked.length, 1);
  assert.ok(one.result);
  const second = await lookUp("Dotori Garden", [place("Onion Anguk", "cafe"), place("Dotori Garden Anguk", "cafe", 37.5)]);
  assert.equal(second.asked.length, 1);
  assert.equal(second.result.position.lat, 37.5);
});

test("same name far away is refused; a translated name keeps Google's first answer; an office alone gives nothing", async () => {
  const translated = await lookUp(
    "Museu da Guerra",
    [place("War Memorial of Korea", "museum")],
    [place("Museu da Guerra", "museum", 38.7, -9.1)]
  );
  assert.equal(translated.result.position.lat, 37.56);
  const agency = await lookUp("DMZ", [place("DMZ Tour Center", "travel_agency")]);
  assert.equal(agency.result, null);
});

test("a list in one paragraph is enough; the video isn't read for more", () => {
  const list = "10 places in Seoul! 1. Gyeongbokgung: the main palace of the Joseon dynasty. 2. National Folk Museum: culture and traditions. 3. Bukchon: lovely old houses on a hill.";
  assert.equal(needsVisionFallback("tiktok", list), false);
  assert.equal(needsVisionFallback("tiktok", "Save this for your trip, we planned all of it for you so it is a breeze from start to finish and you only have to follow along! Day 1 Insadong Day 2 Nami Day 3 Bukchon"), false);
  assert.equal(needsVisionFallback("tiktok", "#japan #travel #fyp"), true);
});

test("the AI gets longer for long lists, and two tries still fit in the run", () => {
  assert.equal(llmTimeoutMs(Infinity), 90_000);
  assert.equal(llmTimeoutMs(150_000), 55_000);
  assert.equal(llmTimeoutMs(50_000), 20_000);
});
