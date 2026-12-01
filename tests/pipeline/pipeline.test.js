/**
 * Runs the REAL extraction pipeline (lib/generate-itinerary) inside a RunTracker with a stubbed
 * network, and checks what ends up in the run record: status, error code, issues, timings and
 * counted API calls. No external service is contacted.
 *
 * The one process-level dependency is yt-dlp. Scenario 2 points it at a closed local port, so the
 * download fails fast whether or not the yt-dlp binary is installed.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, before, after } = require("node:test");
const { OUT } = require("../helpers/paths");

const { RunTracker, runWithTracker } = require(path.join(OUT, "lib/observability/run-tracker.js"));
const { generateFromVideo } = require(path.join(OUT, "lib/generate-itinerary.js"));

const ENV_KEYS = ["ZHIPU_API_KEY", "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY", "GOOGLE_PLACES_API_KEY", "NODE_ENV"];
const savedEnv = {};
const realFetch = global.fetch;

before(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
});
after(() => {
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

test("every upstream failing: a classified failure with the root cause recorded", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  stubFetch(() => new Response("nope", { status: 404 }));

  const { record } = await run("https://www.youtube.com/shorts/abc123");

  assert.equal(record.status, "failed");
  // The URL line alone makes the source "sparse", so the pipeline proceeds to the LLM, which is down.
  assert.equal(record.error_code, "LLM_REQUEST_FAILED");
  assert.equal(record.failure_stage, "extract");
  assert.equal(record.api_calls.zhipu_chat, 1);
  const codes = record.issues.map((i) => i.code);
  assert.ok(codes.includes("OEMBED_UNAVAILABLE"), "oEmbed miss recorded");
  assert.ok(codes.includes("VIDEO_PAGE_UNREACHABLE"), "missing metadata recorded");
  assert.ok(record.stage_ms.caption >= 0 && "extract" in record.stage_ms);
});

test("weak Instagram caption: the vision fallback runs, its download failure is recorded", async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  stubFetch(() => new Response("nope", { status: 404 }));

  // The URL contains "instagram.com" so the platform is detected, but it points at a closed
  // local port: yt-dlp cannot reach any real service.
  const { record } = await run("http://127.0.0.1:9/instagram.com/reel/abc123");

  assert.equal(record.used_vision, true);
  assert.ok("vision" in record.stage_ms, "vision stage timed");
  assert.ok(
    record.issues.some((i) => i.code === "VIDEO_DOWNLOAD_FAILED" && i.stage === "vision"),
    "download failure recorded"
  );
  assert.equal(record.status, "failed");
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
