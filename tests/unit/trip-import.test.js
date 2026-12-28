// The background runner: importing one video (lib/trips/import.ts) with the REAL store, guardrails,
// cache and run log over in-memory stand-ins and a stubbed pipeline; then the workflow function
// (workflows/import-trip-videos.ts) with stand-ins for the SDK's sleep and lock, which check that
// the slots per person and per platform are respected. Durability itself is the SDK's job.
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;
const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");
const { MemorySupabase } = require(path.join(out, "lib/demo/memory-supabase.js"));

const mem = new MemorySupabase();
const fs = new FakeDb();

// ----- Stand-ins for the Workflow SDK -----
const slept = [];
const held = new Map();
const peak = new Map();
const waiting = [];
const tick = () => new Promise((r) => setImmediate(r));
const workflow = {
  sleep: async (d) => void slept.push(d),
  experimental_lock: async (key, { concurrency }) => {
    while ((held.get(key) ?? 0) >= concurrency) await new Promise((r) => waiting.push(r));
    held.set(key, (held.get(key) ?? 0) + 1);
    peak.set(key, Math.max(peak.get(key) ?? 0, held.get(key)));
    return {
      release: async () => {
        held.set(key, held.get(key) - 1);
        waiting.splice(0).forEach((r) => r());
      },
    };
  },
};
installMocks({ db: fs, workflow, supabase: { module: { createClient: () => mem } } });

// ----- A stand-in for the pipeline -----
let pipeline;
const calls = [];
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "../generate-itinerary" && parent?.filename.endsWith("import.js")) {
    return { generateFromVideo: async (url) => (calls.push(url), pipeline(url)) };
  }
  return load.call(this, request, parent, isMain);
};

const { importTripVideo, importerKey } = require(path.join(out, "lib/trips/import.js"));
const { importTripVideos } = require(path.join(out, "workflows/import-trip-videos.js"));
const trips = require(path.join(out, "lib/trips/store.js"));
const flags = require(path.join(out, "lib/guardrails/flags.js"));
const { PipelineError } = require(path.join(out, "lib/observability/error-codes.js"));
const { recordIssue, setRunAttributes } = require(path.join(out, "lib/observability/record.js"));

const PERSON = importerKey("alice");
const FIRST = { lastTry: false, lastPause: false };
const LAST = { lastTry: true, lastPause: true };
const tiktok = (n) => `https://www.tiktok.com/@eats/video/${n}`;
const rows = async (table) => (await mem.from(table).select("*")).data;
const counters = () => Object.fromEntries([...fs.docs].filter(([k]) => k.startsWith("usage_counters/")).map(([k, v]) => [k.split("/")[1].split("_")[0], v.count]));
const list = (...names) => ({
  id: "11111111-1111-4111-8111-111111111111", destination: "Lisbon", title: "t", videoUrl: "u", days: [], createdAt: "2027-01-01T00:00:00Z",
  places: names.map((name, i) => ({ id: `p${i}`, name, confidence: 1, lat: 38 + i, lng: -9, details: { googlePlaceId: `g-${name}`, rating: 4.5 } })),
});

console.log = () => {};
console.error = () => {};

beforeEach(() => {
  mem.clear(); fs.docs.clear(); fs.failTransactions = false; fs.failGets = false;
  calls.length = 0; slept.length = 0; held.clear(); peak.clear();
  flags.resetFlagCache();
  setFakeFirebaseEnv();
  for (const k of ["DEMO_MODE", "GENERATION_ENABLED", "DAILY_RUN_BUDGET", "TRIP_VIDEOS_PER_MONTH", "DAILY_RUNS_PER_USER"]) delete process.env[k];
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  pipeline = async () => list("Time Out Market", "Belém Tower");
});

async function queued(links = [tiktok(1)]) {
  const { trip } = await trips.createTrip("alice", { name: "Lisbon" });
  const { added } = await trips.addSources("alice", trip.id, links);
  return { trip, added, task: { tripId: trip.id, sourceId: added[0].id, person: PERSON } };
}
const source = async () => (await rows("trip_sources"))[0];

// ----- One video -----

test("a video's places land on the trip, the video is done, and the run is logged without a person", async () => {
  const { trip, task } = await queued();
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "stop" });
  const detail = await trips.getTrip("alice", trip.id);
  assert.deepEqual(detail.places.map((p) => [p.name, p.googlePlaceId, p.details.rating, p.seenIn]), [["Time Out Market", "g-Time Out Market", 4.5, 1], ["Belém Tower", "g-Belém Tower", 4.5, 1]]);
  assert.deepEqual([detail.sources[0].status, detail.sources[0].placesFound, detail.sources[0].errorCode], ["done", 2, null]);
  const [run] = await rows("generation_runs");
  assert.deepEqual([run.status, run.goal, run.platform, run.subject_hash, run.email_hash], ["success", "trip_import", "tiktok", null, null]);
  assert.equal((await source()).run_id, run.id);
  assert.deepEqual(counters(), { tripv: 1, global: 1 });
});

test("a finished or deleted video is left alone: a repeated step costs nothing", async () => {
  const { trip, task } = await queued();
  await importTripVideo(task, FIRST);
  await importTripVideo(task, FIRST);
  assert.equal(calls.length, 1);
  await trips.deleteTrip("alice", trip.id);
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "stop" });
  assert.equal(calls.length, 1);
});

test("a trip deleted while its video is processing ends quietly", async () => {
  const { trip, task } = await queued();
  pipeline = async () => (await trips.deleteTrip("alice", trip.id), list("Time Out Market"));
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "stop" });
  assert.equal((await rows("trip_places")).length, 0);
});

test("the same video on another trip comes from the cache: no work and no allowance used", async () => {
  await importTripVideo((await queued()).task, FIRST);
  const second = await queued();
  await importTripVideo(second.task, FIRST);
  assert.equal(calls.length, 1);
  assert.equal((await trips.getTrip("alice", second.trip.id)).places.length, 2);
  assert.deepEqual(counters(), { tripv: 1, global: 1 });
  assert.equal((await rows("generation_runs"))[1].cache_hit, true);
});

test("a result that needed fallbacks is used but not cached", async () => {
  pipeline = async () => (recordIssue("vision", "VISION_FAILED", "x"), list("Time Out Market"));
  await importTripVideo((await queued()).task, FIRST);
  await importTripVideo((await queued()).task, FIRST);
  assert.equal(calls.length, 2);
});

test("sample data gives its slot back", async () => {
  pipeline = async () => (setRunAttributes({ mode: "mock" }), list("Time Out Market"));
  await importTripVideo((await queued()).task, FIRST);
  assert.deepEqual(counters(), { tripv: 0, global: 0 });
});

test("our failure is refunded and retried, then recorded as failed on the last try", async () => {
  const { task } = await queued();
  pipeline = async () => { throw new PipelineError("LLM_REQUEST_FAILED", "extract"); };
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "retry" });
  assert.deepEqual([(await source()).status, (await source()).error_code], ["queued", null]);
  assert.deepEqual(await importTripVideo(task, LAST), { next: "stop" });
  assert.deepEqual([(await source()).status, (await source()).error_code], ["failed", "LLM_REQUEST_FAILED"]);
  assert.deepEqual(counters(), { tripv: 0, global: 0 });
});

test("a video that names no places fails at once and keeps its slot", async () => {
  const { task } = await queued();
  pipeline = async () => { throw new PipelineError("NO_PLACES_FOUND", "extract"); };
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "stop" });
  assert.equal((await source()).error_code, "NO_PLACES_FOUND");
  assert.deepEqual(counters(), { tripv: 1, global: 1 });
});

test("the monthly allowance and the daily budget stop paid work; the daily list quota doesn't apply", async () => {
  process.env.DAILY_RUNS_PER_USER = "1";
  process.env.TRIP_VIDEOS_PER_MONTH = "2";
  const { trip, added } = await queued([tiktok(1), tiktok(2), tiktok(3)]);
  for (const s of added) await importTripVideo({ tripId: trip.id, sourceId: s.id, person: PERSON }, FIRST);
  assert.equal(calls.length, 2);
  assert.deepEqual((await rows("trip_sources")).map((r) => r.error_code), [null, null, "TRIP_ALLOWANCE_REACHED"]);

  process.env.DAILY_RUN_BUDGET = "2";
  const { task } = await queued([tiktok(4)]);
  await importTripVideo({ ...task, person: importerKey("bob") }, FIRST);
  assert.equal(calls.length, 2);
  assert.equal((await rows("trip_sources"))[3].error_code, "CAPACITY_REACHED");
  assert.equal((await rows("generation_runs")).at(-1).status, "rejected");
});

test("if the counters can't be checked, no paid work starts", async () => {
  const { task } = await queued();
  fs.failTransactions = true;
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "retry" });
  assert.equal(calls.length, 0);
});

test("while generation is paused the video waits, and gives up in the end", async () => {
  const { task } = await queued();
  process.env.GENERATION_ENABLED = "false";
  assert.deepEqual(await importTripVideo(task, FIRST), { next: "pause" });
  assert.equal((await source()).status, "queued");
  assert.deepEqual(await importTripVideo(task, LAST), { next: "stop" });
  assert.equal((await source()).error_code, "GENERATION_PAUSED");
  assert.equal(calls.length, 0);
});

test("a stalled import can be queued again after a day, not before, and only once", async () => {
  const { trip } = await queued();
  const later = (h) => new Date(Date.now() + h * 3600_000);
  assert.equal((await trips.addSources("alice", trip.id, [tiktok(1)], later(23))).retried.length, 0);
  assert.equal((await trips.addSources("alice", trip.id, [tiktok(1)], later(25))).retried.length, 1);
  assert.equal((await trips.addSources("alice", trip.id, [tiktok(1)], later(26))).retried.length, 0);
});

// ----- The workflow -----

const job = (trip, added) => ({ tripId: trip.id, person: PERSON, sources: added.map((s) => ({ id: s.id, platform: s.platform })) });

test("a batch of 20 finishes with at most 3 at once per person and 2 per platform", async () => {
  const links = Array.from({ length: 20 }, (_, i) => (i % 2 ? tiktok(i) : `https://youtu.be/vid${i}`));
  const { trip, added } = await queued(links);
  let now = 0, most = 0;
  pipeline = async (url) => { most = Math.max(most, ++now); await tick(); await tick(); now--; return list(`Place ${url}`); };
  await importTripVideos(job(trip, added));
  assert.equal(calls.length, 20);
  assert.ok((await rows("trip_sources")).every((r) => r.status === "done"));
  assert.equal(most, 3);
  assert.equal(peak.get(`trip-import:person:${PERSON}`), 3);
  assert.equal(peak.get("trip-import:platform:tiktok"), 2);
  assert.ok([...held.values()].every((n) => n === 0), "every slot is given back");
});

test("videos that all name the same places save first time, however they overlap", async () => {
  const names = Array.from({ length: 9 }, (_, i) => `Place ${i}`);
  const { trip, added } = await queued(Array.from({ length: 20 }, (_, i) => (i % 2 ? tiktok(i) : `https://youtu.be/vid${i}`)));
  pipeline = async () => (setRunAttributes({ mode: "mock" }), list(...names));
  // A database answers after a moment, so other videos get in between a read and a write.
  const from = mem.from;
  mem.from = function (table) {
    const slow = (target) => new Proxy(target, {
      get(t, prop) {
        const value = t[prop];
        if (typeof value !== "function") return value;
        if (prop === "then") return (ok, ko) => new Promise((r) => setTimeout(r, Math.random() * 3)).then(() => t).then(ok, ko);
        return (...args) => { const next = value.apply(t, args); return next && typeof next.then === "function" ? slow(next) : next; };
      },
    });
    return slow(from.call(this, table));
  };
  try {
    await importTripVideos(job(trip, added));
  } finally {
    mem.from = from;
  }
  assert.equal(calls.length, 20, "no video had to be processed twice");
  const detail = await trips.getTrip("alice", trip.id);
  assert.deepEqual(detail.places.map((p) => p.seenIn), Array(9).fill(20));
});

test("one bad video is retried twice with waits and doesn't stop the others", async () => {
  const { trip, added } = await queued([tiktok(1), tiktok(2), tiktok(3)]);
  pipeline = async (url) => {
    if (url.endsWith("/2")) throw new Error("boom");
    return list(`Place ${url}`);
  };
  await importTripVideos(job(trip, added));
  assert.deepEqual((await rows("trip_sources")).map((r) => [r.status, r.error_code]), [["done", null], ["failed", "INTERNAL_ERROR"], ["done", null]]);
  assert.equal(calls.filter((u) => u.endsWith("/2")).length, 3);
  assert.deepEqual(slept, ["1m", "5m"]);
});

test("a pause waits up to two hours without holding a slot", async () => {
  const { trip, added } = await queued();
  process.env.GENERATION_ENABLED = "false";
  await importTripVideos(job(trip, added));
  assert.equal(slept.length, 24);
  assert.ok(slept.every((d) => d === "5m"));
  assert.equal((await source()).error_code, "GENERATION_PAUSED");
});

test("a step that keeps crashing marks its video failed and frees its slots", async () => {
  const { trip, added } = await queued();
  const from = mem.from;
  let broken = 1;
  mem.from = function (table) {
    if (table === "trip_sources" && broken-- > 0) throw new Error("db down");
    return from.call(this, table);
  };
  try {
    await importTripVideos(job(trip, added));
  } finally {
    mem.from = from;
  }
  assert.equal((await source()).error_code, "INTERNAL_ERROR");
  assert.ok([...held.values()].every((n) => n === 0));
});
