/**
 * Runs the REAL extraction pipeline (lib/generate-itinerary) inside a RunTracker with a stubbed
 * network, and checks what ends up in the run record: status, error code, issues, timings and
 * counted API calls. No external service is contacted.
 *
 * The one process-level dependency is yt-dlp. It is replaced here by a stub that records what it
 * was asked to download and fails on demand, so the tests need no yt-dlp binary and can assert that
 * it is never pointed at a link that is not on a supported video site.
 */
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { test, before, after } = require("node:test");
const { OUT } = require("../helpers/paths");

// A stand-in for the `youtube-dl-exec` package. Installed before any module under test loads.
const ytdlp = { calls: [] };
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === "youtube-dl-exec") {
    return async (url) => {
      ytdlp.calls.push(String(url));
      throw new Error("yt-dlp stub: download failed");
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { RunTracker, runWithTracker } = require(path.join(OUT, "lib/observability/run-tracker.js"));
const { generateFromVideo } = require(path.join(OUT, "lib/generate-itinerary.js"));

const ENV_KEYS = ["ZHIPU_API_KEY", "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY", "GOOGLE_PLACES_API_KEY", "NODE_ENV"];
const savedEnv = {};
const realFetch = global.fetch;

before(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
});
after(() => {
  Module._load = originalLoad;
  global.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let hosts = [];
function stubFetch(handler) {
  hosts = [];
  global.fetch = async (input, init) => {
    const url = String(input);
    hosts.push(new URL(url).host);
    return handler(url, init);
  };
}

async function run(url, platform = "youtube") {
  const tracker = new RunTracker({ goal: "places", platform, videoUrl: url });
  let result = null;
  let error = null;
  await runWithTracker(tracker, async () => {
    try {
      result = await generateFromVideo(url, "places", (e) => tracker.noteStage(e.step));
    } catch (e) {
      error = tracker.fail(e);
    }
  });
  return { record: tracker.finish(), result, error };
}

test("demo mode (no AI key) is labelled mock and never touches the network", async () => {
  delete process.env.ZHIPU_API_KEY;
  stubFetch(() => {
    throw new Error("mock mode must not call the network");
  });

  const { record } = await run("https://www.tiktok.com/@x/video/1?tokyo", "tiktok");

  assert.equal(record.mode, "mock");
  assert.equal(record.status, "success");
  assert.equal(hosts.length, 0);
});

test("a video its site won't show: said plainly, with the root cause recorded, and no AI call paid for", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  stubFetch(() => new Response("nope", { status: 404 }));

  const { record } = await run("https://www.youtube.com/shorts/abc123");

  assert.equal(record.status, "failed");
  assert.equal(record.error_code, "VIDEO_UNREADABLE");
  assert.equal(record.failure_stage, "extract");
  assert.equal(record.api_calls.zhipu_chat ?? 0, 0);
  const codes = record.issues.map((i) => i.code);
  assert.ok(codes.includes("OEMBED_UNAVAILABLE"), "oEmbed miss recorded");
  assert.ok(codes.includes("VIDEO_PAGE_UNREACHABLE"), "missing metadata recorded");
  assert.ok(record.stage_ms.caption >= 0 && "extract" in record.stage_ms);
});

test("weak Instagram caption: the vision fallback runs, its download failure is recorded", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  stubFetch(() => new Response("nope", { status: 404 }));

  ytdlp.calls = [];

  // A real Instagram link (the yt-dlp stub fails the download, so no real service is contacted).
  const { record } = await run("https://www.instagram.com/reel/abc123/", "instagram");

  assert.equal(record.used_vision, true);
  assert.ok("vision" in record.stage_ms, "vision stage timed");
  assert.ok(
    record.issues.some((i) => i.code === "VIDEO_DOWNLOAD_FAILED" && i.stage === "vision"),
    "download failure recorded"
  );
  // Once for the caption, once for the video itself.
  assert.deepEqual(ytdlp.calls, Array(2).fill("https://www.instagram.com/reel/abc123/"));
  assert.equal(record.error_code, "VIDEO_UNREADABLE");
});

test("a link that only MENTIONS a supported site is not treated as that site: no download, no request to its host", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  stubFetch(() => new Response("nope", { status: 404 }));
  ytdlp.calls = [];

  // This exact shape used to be detected as Instagram (substring match) and handed to yt-dlp,
  // pointing the server at a loopback address. It must now reach neither yt-dlp nor the network.
  for (const url of [
    "http://127.0.0.1:9/instagram.com/reel/abc123",
    "https://169.254.169.254/latest/meta-data/?tiktok.com",
    "https://evil.example/watch?v=1#youtube.com",
  ]) {
    ytdlp.calls = [];
    const { record } = await run(url, "unknown");

    assert.deepEqual(ytdlp.calls, [], `yt-dlp must not be called for ${url}`);
    assert.equal(record.used_vision ?? false, false, `no vision fallback for ${url}`);
    assert.ok(
      hosts.every((h) => !h.startsWith("127.0.0.1") && !h.startsWith("169.254") && h !== "evil.example"),
      `no request may go to the pasted host (${url}); saw ${hosts.join(", ")}`
    );
  }
});

test("works but Google geocoding and Places are denied: degraded, one denied call each, counters correct", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = "fake-maps-key";
  process.env.GOOGLE_PLACES_API_KEY = "fake-places-key";

  const title = "3 hidden Tokyo bars: Bar Trench, Bar Benfiddich, Gen Yamamoto - follow for more";
  stubFetch((url) => {
    if (url.includes("youtube.com/oembed")) return json({ title, author_name: "creator" });
    if (url.includes("open.bigmodel.cn")) {
      return json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                destination: "Tokyo",
                country: "Japan",
                title: "Tokyo bars",
                days: [],
                places: [
                  { name: "Bar Trench", confidence: 95, whyVisit: "Absinthe-led cocktails in a tiny Ebisu bar.", evidence: "Bar Trench", order: 1 },
                  { name: "Bar Benfiddich", confidence: 95, whyVisit: "Herb-garden cocktails made from scratch in Shinjuku.", evidence: "Bar Benfiddich", order: 2 },
                  { name: "Gen Yamamoto", confidence: 92, whyVisit: "Omakase-style tasting cocktails at a quiet counter.", evidence: "Gen Yamamoto", order: 3 },
                ],
              }),
            },
          },
        ],
      });
    }
    if (url.includes("maps.googleapis.com/maps/api/geocode")) {
      return json({ status: "REQUEST_DENIED", error_message: "This API is not activated on your API project." });
    }
    if (url.includes("nominatim.openstreetmap.org")) return json([{ lat: "35.6467", lon: "139.7100" }]);
    if (url.includes("places.googleapis.com")) {
      return new Response(JSON.stringify({ error: { message: "Places API (New) has not been used in project" } }), { status: 403 });
    }
    return new Response(`unexpected ${url}`, { status: 500 });
  });

  const { record, result, error } = await run("https://www.youtube.com/shorts/abc123");

  assert.equal(error, null, `pipeline should finish: ${error && error.message}`);
  assert.equal(result.places.length, 3);
  assert.equal(record.status, "degraded");
  assert.equal(record.places_extracted, 3);
  assert.equal(record.places_geocoded, 3);
  assert.equal(record.places_enriched, 0);

  const byCode = Object.fromEntries(record.issues.map((i) => [i.code, i.count]));
  assert.equal(byCode.GEOCODE_DENIED, 1, `stops after the first denial: ${JSON.stringify(byCode)}`);
  assert.equal(byCode.PLACES_ENRICH_FAILED, 1);

  // 1 extraction call + 1 highlight call (one place's blurb is judged generic and regenerated).
  assert.equal(record.api_calls.zhipu_chat, 2);
  assert.equal(record.api_calls.google_geocode, 1);
  assert.equal(record.api_calls.google_places, 1);
  assert.equal(record.api_calls.nominatim, 3);
  assert.equal(typeof record.api_calls.compute_seconds, "number");

  for (const stage of ["caption", "extract", "geocode", "enrich"]) {
    assert.ok(stage in record.stage_ms, `stage timed: ${stage}`);
  }
  assert.ok(!JSON.stringify(record).includes("fake-maps-key"), "no API keys in the run record");
});

test("keeps Google's place id on each place it finds, so a trip can merge places across videos", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = "fake-maps-key";
  process.env.GOOGLE_PLACES_API_KEY = "fake-places-key";

  stubFetch((url, init) => {
    if (url.includes("youtube.com/oembed")) return json({ title: "Lisbon: Time Out Market and Pastéis de Belém", author_name: "creator" });
    if (url.includes("open.bigmodel.cn")) {
      return json({
        choices: [{
          message: {
            content: JSON.stringify({
              destination: "Lisbon",
              country: "Portugal",
              title: "Lisbon eats",
              days: [],
              places: [
                { name: "Time Out Market", confidence: 95, whyVisit: "Dozens of Lisbon's best cooks under one roof.", evidence: "Time Out Market", order: 1 },
                { name: "Pastéis de Belém", confidence: 95, whyVisit: "The original custard tarts, warm from the oven.", evidence: "Pastéis de Belém", order: 2 },
              ],
            }),
          },
        }],
      });
    }
    if (url.includes("maps.googleapis.com/maps/api/geocode")) {
      return json({ status: "OK", results: [{ geometry: { location: { lat: 38.707, lng: -9.146 } } }] });
    }
    if (url.includes("places.googleapis.com")) {
      const { textQuery } = JSON.parse(String(init.body));
      // One place answered with an id, one (as Google sometimes does) without.
      if (textQuery.startsWith("Time Out Market")) {
        return json({ places: [{ id: "ChIJ-time-out-market", displayName: { text: "Time Out Market Lisboa" }, rating: 4.5 }] });
      }
      return json({ places: [{ displayName: { text: "Pastéis de Belém" }, rating: 4.6 }] });
    }
    return new Response(`unexpected ${url}`, { status: 500 });
  });

  const { result, error } = await run("https://www.youtube.com/shorts/lisbon1");

  assert.equal(error, null, `pipeline should finish: ${error && error.message}`);
  const byName = Object.fromEntries(result.places.map((p) => [p.name, p]));
  assert.equal(byName["Time Out Market"].details.googlePlaceId, "ChIJ-time-out-market");
  assert.equal(byName["Time Out Market"].details.rating, 4.5);
  assert.equal("googlePlaceId" in byName["Pastéis de Belém"].details, false);
});

test("a name the creator translated is looked up by its usual name, and shown as the creator wrote it", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = "fake-maps-key";
  process.env.GOOGLE_PLACES_API_KEY = "fake-places-key";
  const asked = [];
  stubFetch((url, init) => {
    if (url.includes("youtube.com/oembed")) return json({ title: "Seul: Museu da Guerra e Bukchon Hanok Village", author_name: "creator" });
    if (url.includes("open.bigmodel.cn")) {
      return json({ choices: [{ message: { content: JSON.stringify({
        destination: "Seoul", country: "South Korea", title: "Seul", days: [],
        places: [
          { name: "Museu da Guerra", searchName: "War Memorial of Korea", confidence: 95, whyVisit: "Conta a guerra com aviões e tanques.", evidence: "Museu da Guerra", order: 1 },
          { name: "Bukchon Hanok Village", searchName: "", confidence: 95, whyVisit: "Casas tradicionais numa colina.", evidence: "Bukchon Hanok Village", order: 2 },
        ],
      }) } }] });
    }
    if (url.includes("maps.googleapis.com/maps/api/geocode")) {
      asked.push(new URL(url).searchParams.get("address"));
      return json({ status: "OK", results: [{ geometry: { location: { lat: 37.53, lng: 126.97 } } }] });
    }
    if (url.includes("places.googleapis.com")) {
      const { textQuery } = JSON.parse(String(init.body));
      asked.push(textQuery);
      return json({ places: [{ id: textQuery, displayName: { text: textQuery.split(",")[0] } }] });
    }
    return new Response(`unexpected ${url}`, { status: 500 });
  });

  const { result, error } = await run("https://www.youtube.com/shorts/seul1");

  assert.equal(error, null, `pipeline should finish: ${error && error.message}`);
  assert.deepEqual(result.places.map((p) => p.name), ["Museu da Guerra", "Bukchon Hanok Village"]);
  assert.deepEqual(asked, [
    "War Memorial of Korea, Seoul", "War Memorial of Korea, Seoul",
    "Bukchon Hanok Village, Seoul", "Bukchon Hanok Village, Seoul",
  ]);
});

test("server calls use the server Google key; photo links shown to visitors carry only the browser key", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = "browser-key-locked-to-site";
  process.env.GOOGLE_PLACES_API_KEY = "server-key-secret";

  const keysUsed = { geocode: new Set(), places: new Set() };
  stubFetch((url, init) => {
    if (url.includes("youtube.com/oembed")) return json({ title: "Lisbon: Time Out Market", author_name: "creator" });
    if (url.includes("open.bigmodel.cn")) {
      return json({ choices: [{ message: { content: JSON.stringify({
        destination: "Lisbon", country: "Portugal", title: "Lisbon eats", days: [],
        places: [{ name: "Time Out Market", confidence: 95, whyVisit: "Dozens of Lisbon's best cooks under one roof.", evidence: "Time Out Market", order: 1 }],
      }) } }] });
    }
    if (url.includes("maps.googleapis.com/maps/api/geocode")) {
      keysUsed.geocode.add(new URL(url).searchParams.get("key"));
      return json({ status: "OK", results: [{ geometry: { location: { lat: 38.707, lng: -9.146 } } }] });
    }
    if (url.includes("places.googleapis.com")) {
      keysUsed.places.add(init.headers["X-Goog-Api-Key"]);
      return json({ places: [{ id: "ChIJ-market", displayName: { text: "Time Out Market Lisboa" }, photos: [{ name: "places/ChIJ-market/photos/p1" }] }] });
    }
    return new Response(`unexpected ${url}`, { status: 500 });
  });

  const { result, error } = await run("https://www.youtube.com/shorts/lisbon2");

  assert.equal(error, null, `pipeline should finish: ${error && error.message}`);
  assert.deepEqual([...keysUsed.geocode], ["server-key-secret"]);
  assert.deepEqual([...keysUsed.places], ["server-key-secret"]);
  assert.match(result.places[0].details.photoUrl, /key=browser-key-locked-to-site$/);
  assert.ok(!JSON.stringify(result).includes("server-key-secret"), "the server key never reaches the result");

  // With no browser key there is no photo link, rather than one carrying the server key.
  delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  const again = await run("https://www.youtube.com/shorts/lisbon3");
  assert.equal(again.error, null);
  assert.equal("photoUrl" in again.result.places[0].details, false);
  assert.ok(!JSON.stringify(again.result).includes("server-key-secret"));
});

test("a venue outside Japan gets its own position, not the middle of a country", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = "fake-maps-key";
  process.env.GOOGLE_PLACES_API_KEY = "fake-places-key";

  const asked = [];
  const searches = [];
  let placesUp = true;
  stubFetch((url, init) => {
    if (url.includes("youtube.com/oembed")) return json({ title: "5 ON 25 at Andaz Singapore", author_name: "creator" });
    if (url.includes("open.bigmodel.cn")) {
      return json({ choices: [{ message: { content: JSON.stringify({
        destination: "Singapore", country: "Singapore", title: "Dinner", days: [],
        places: [{ name: "5 ON 25", confidence: 90, whyVisit: "Signature roast duck with a skyline view.", evidence: "5 ON 25", order: 1 }],
      }) } }] });
    }
    if (url.includes("maps.googleapis.com/maps/api/geocode")) {
      asked.push(new URL(url).searchParams.get("address"));
      // What Google really does with a venue it doesn't know: the country, as a partial match.
      return json({ status: "OK", results: [{
        partial_match: true, types: ["country", "political"], geometry: { location: { lat: 1.352083, lng: 103.819836 } },
      }] });
    }
    if (url.includes("nominatim.openstreetmap.org")) return json([]);
    if (url.includes("places.googleapis.com")) {
      searches.push(JSON.parse(String(init.body)));
      return json({ places: placesUp ? [{ id: "ChIJ-5on25", location: { latitude: 1.2994, longitude: 103.8583 }, rating: 4.1 }] : [] });
    }
    return new Response(`unexpected ${url}`, { status: 500 });
  });

  const { record, result, error } = await run("https://www.youtube.com/shorts/sg1");
  assert.equal(error, null, `pipeline should finish: ${error && error.message}`);
  assert.deepEqual([result.places[0].lat, result.places[0].lng], [1.2994, 103.8583]);
  assert.equal(record.places_geocoded, 1);
  assert.ok(asked.length > 0 && asked.every((a) => !/japan/i.test(a)), `no guessed country: ${asked}`);
  assert.equal("locationBias" in searches[0], false, "a rejected area must not steer the search");

  // Nobody knows the place: no pin is better than a wrong one.
  placesUp = false;
  const unknown = await run("https://www.youtube.com/shorts/sg2");
  assert.equal(unknown.error, null);
  assert.equal("lat" in unknown.result.places[0], false);
  assert.equal(unknown.record.places_geocoded, 0);
});
