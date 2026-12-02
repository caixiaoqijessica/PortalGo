// Runs the REAL /api/generate and /api/itineraries/:id route handlers (compiled from the repo)
// against an in-memory fake Firestore and a stubbed network. No external service is contacted.
const assert = require("node:assert/strict");
const path = require("node:path");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { createFakeSupabase } = require("../helpers/fake-supabase");
const { installMocks } = require("../helpers/mocks");

const db = new FakeDb();
const supabase = createFakeSupabase();
const afterTasks = [];
installMocks({ db, supabase, afterTasks });

process.env.FIREBASE_PROJECT_ID = "x"; process.env.FIREBASE_CLIENT_EMAIL = "y@z"; process.env.FIREBASE_PRIVATE_KEY = "k";
process.env.DAILY_RUNS_PER_USER = "2"; process.env.HOURLY_RUNS_PER_IP = "100"; process.env.DAILY_RUN_BUDGET = "100";
process.env.RUN_LOG_HASH_SALT = "harness-salt";
delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY; delete process.env.GOOGLE_PLACES_API_KEY;

const generate = require(path.join(out, "app/api/generate/route.js"));
const itineraries = require(path.join(out, "app/api/itineraries/[id]/route.js"));
const flags = require(path.join(out, "lib/guardrails/flags.js"));
const { hashEmail } = require(path.join(out, "lib/observability/run-tracker.js"));
const { DEMO_VIDEO_URLS } = require(path.join(out, "lib/mock-data.js"));

// ---------- network stub ----------
let fetchCalls = [];
let zhipuMode = "ok"; // ok | 500 | empty
let timeJumpOnZhipuMs = 0; let timeOffset = 0;
const realNow = Date.now; Date.now = () => realNow() + timeOffset;
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
global.fetch = async (input) => {
  const url = String(input); fetchCalls.push(new URL(url).host);
  if (url.includes("youtube.com/oembed")) return json({ title: "3 hidden Tokyo bars: Bar Trench, Bar Benfiddich, Gen Yamamoto - follow for more", author_name: "creator" });
  if (url.includes("open.bigmodel.cn")) {
    timeOffset += timeJumpOnZhipuMs;
    if (zhipuMode === "500") return new Response("upstream error", { status: 500 });
    const places = zhipuMode === "empty" ? [] : [
      { name: "Bar Trench", confidence: 95, whyVisit: "Absinthe-led cocktails in a tiny Ebisu bar.", evidence: "Bar Trench", order: 1 },
      { name: "Bar Benfiddich", confidence: 95, whyVisit: "Herb-garden cocktails made from scratch in Shinjuku.", evidence: "Bar Benfiddich", order: 2 },
      { name: "Gen Yamamoto", confidence: 92, whyVisit: "Omakase-style tasting cocktails at a quiet counter.", evidence: "Gen Yamamoto", order: 3 },
    ];
    return json({ choices: [{ message: { content: JSON.stringify({ destination: "Tokyo", country: "Japan", title: "Tokyo bars", places, days: [] }) } }] });
  }
  if (url.includes("maps.googleapis.com")) return json({ status: "REQUEST_DENIED", error_message: "API not activated" });
  if (url.includes("nominatim.openstreetmap.org")) return json([{ lat: "35.6467", lon: "139.7100" }]);
  return new Response("unexpected " + url, { status: 500 });
};

// ---------- helpers ----------
const logs = [];
const origLog = console.log;
console.log = (...a) => { const s = a.join(" "); if (s.startsWith("{") && s.includes('"event":"generation_run"')) logs.push(JSON.parse(s)); else origLog(...a); };

const yt = (id) => `https://www.youtube.com/shorts/${id}`;
async function call(body, { ip = "9.9.9.9", raw } = {}) {
  fetchCalls = []; const before = logs.length; afterTasks.length = 0;
  const req = new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: raw ?? JSON.stringify(body) });
  const res = await generate.POST(req);
  let lines = null; let json = null;
  if ((res.headers.get("content-type") ?? "").includes("ndjson")) lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  else json = await res.json();
  await Promise.all(afterTasks.map((t) => t()));
  return { status: res.status, headers: res.headers, lines, json, run: logs.length > before ? logs[logs.length - 1] : null, calls: [...fetchCalls] };
}
const last = (r) => r.lines[r.lines.length - 1];
const counter = (prefix, hash) => [...db.docs.entries()].filter(([k]) => k.startsWith(prefix) && (!hash || k.endsWith(hash))).reduce((n, [, v]) => n + (v.count ?? 0), 0);
const userCount = (email) => counter("usage_counters/user_", hashEmail(email));
const globalCount = () => counter("usage_counters/global_");
const lead = (email) => { const { createHash } = require("node:crypto"); const id = createHash("sha256").update(email).digest("hex"); return db.docs.get(`leads/${id}`); };

const { test } = require("node:test");
const ok = (email, url, ip) => call({ videoUrl: url, email }, { ip });

(async () => {
  process.env.ZHIPU_API_KEY = "test-key";
  let firstId; let firstUrl = yt("AAA111");

  await test("console flag off -> 503 GENERATION_PAUSED, logged as 'rejected', no work and no quota used", async () => {
    flags.resetFlagCache();
    db.docs.set("config/runtime", { generationEnabled: false, note: "incident" });
    const r = await ok("pause@example.com", yt("PAUSE01"));
    assert.equal(r.status, 503); assert.equal(r.json.code, "GENERATION_PAUSED"); assert.match(r.json.error, /maintenance/);
    assert.equal(r.calls.length, 0); assert.equal(globalCount(), 0);
    assert.equal(r.run.status, "rejected"); assert.equal(r.run.failure_stage, null); assert.equal(r.run.error_code, "GENERATION_PAUSED");
    db.docs.set("config/runtime", { generationEnabled: true }); flags.resetFlagCache();
  });
  await test("GENERATION_ENABLED=false env -> paused even though the flag says enabled", async () => {
    flags.resetFlagCache(); process.env.GENERATION_ENABLED = "false";
    const r = await ok("pause@example.com", yt("PAUSE02"));
    assert.equal(r.status, 503); assert.equal(r.json.code, "GENERATION_PAUSED"); assert.match(r.run.error_message, /source=env/);
    delete process.env.GENERATION_ENABLED; flags.resetFlagCache();
  });

  await test("clean live run: streams a result, saves the share link + cache entry, takes one quota slot, counts the generation", async () => {
    const r = await ok("u1@example.com", firstUrl, "1.1.1.1");
    assert.equal(r.status, 200); assert.equal(last(r).type, "complete"); firstId = last(r).itinerary.id;
    assert.equal(last(r).itinerary.places.length, 3);
    assert.ok(db.docs.has(`itineraries/${firstId}`), "share-link doc");
    const saved = db.docs.get(`itineraries/${firstId}`);
    assert.ok(saved.expireAt instanceof Date && saved.expireAt > new Date(), "share link has an expiry (TTL)");
    assert.equal(JSON.parse(saved.payload).id, firstId);
    assert.equal(db.find("result_cache/").length, 1, "cache entry written");
    assert.equal(userCount("u1@example.com"), 1); assert.equal(globalCount(), 1);
    assert.equal(lead("u1@example.com").generationCount, 1);
    assert.equal(r.run.status, "success"); assert.equal(r.run.cache_hit, false); assert.ok(r.run.api_calls.zhipu_chat >= 1 && r.run.api_calls.zhipu_chat <= 2, "extraction + optional highlight call");
    assert.ok(!JSON.stringify(db.docs.get(`usage_counters/${db.find("usage_counters/user_")[0][0].split("/")[1]}`)).includes("u1@example.com"));
  });
  await test("same video, different link form + different user -> cache hit: no network, no quota, same list", async () => {
    const r = await ok("u2@example.com", "https://youtu.be/AAA111?si=tracking", "2.2.2.2");
    assert.equal(r.status, 200); assert.equal(last(r).type, "complete"); assert.equal(last(r).itinerary.id, firstId);
    assert.equal(r.calls.length, 0, "no upstream calls on a cache hit");
    assert.equal(userCount("u2@example.com"), 0); assert.equal(globalCount(), 1);
    assert.equal(r.run.status, "success"); assert.equal(r.run.cache_hit, true); assert.equal(r.run.places_extracted, 3);
    assert.equal(lead("u2@example.com").generationCount, 1, "the user still got a result, so it counts");
  });
  await test("expired cache entry is ignored (served fresh), expired share link is gone", async () => {
    const [key, entry] = db.find("result_cache/")[0];
    db.docs.set(key, { ...entry, expireAt: new Date(Date.now() - 1000) });
    const r = await ok("u2@example.com", firstUrl, "2.2.2.2");
    assert.ok(r.calls.length > 0, "cache miss -> pipeline ran");
    assert.equal(r.run.cache_hit, false);
  });

  await test("3rd distinct video from one user -> 429 DAILY_QUOTA_EXCEEDED with Retry-After; nothing runs", async () => {
    // u1 already used 1; take the 2nd slot, then the 3rd must be refused.
    assert.equal((await ok("u1@example.com", yt("BBB222"), "1.1.1.1")).status, 200);
    assert.equal(userCount("u1@example.com"), 2);
    const r = await ok("u1@example.com", yt("CCC333"), "1.1.1.1");
    assert.equal(r.status, 429); assert.equal(r.json.code, "DAILY_QUOTA_EXCEEDED"); assert.equal(r.json.retryable, false);
    assert.ok(Number(r.headers.get("retry-after")) > 0 && Number(r.headers.get("retry-after")) <= 86400);
    assert.equal(r.calls.length, 0); assert.equal(userCount("u1@example.com"), 2, "refusal does not consume a slot");
    assert.equal(r.run.status, "rejected"); assert.equal(r.run.error_code, "DAILY_QUOTA_EXCEEDED");
  });
  await test("cached video is still served to a user who is out of quota", async () => {
    const r = await ok("u1@example.com", firstUrl, "1.1.1.1");
    assert.equal(r.status, 200); assert.equal(last(r).type, "complete");
  });
  await test("system failure (LLM 500) -> friendly error + retryable, and the quota slot is refunded", async () => {
    zhipuMode = "500"; const g0 = globalCount();
    const r = await ok("u3@example.com", yt("DDD444"), "3.3.3.3");
    assert.equal(last(r).type, "error"); assert.equal(last(r).code, "LLM_REQUEST_FAILED"); assert.equal(last(r).retryable, true);
    assert.match(last(r).message, /try again/i); assert.ok(!/500|upstream/i.test(last(r).message), "no raw internals leak");
    assert.equal(userCount("u3@example.com"), 0, "refunded"); assert.equal(globalCount(), g0, "global refunded too");
    assert.equal(r.run.status, "failed"); assert.equal(r.run.failure_stage, "extract");
    assert.equal(lead("u3@example.com"), undefined, "failed run is not counted as a generation");
    zhipuMode = "ok";
  });
  await test("the video's fault (no places named) keeps the slot and is not counted as a generation", async () => {
    zhipuMode = "empty";
    const r = await ok("u4@example.com", yt("EEE555"), "4.4.4.4");
    assert.equal(last(r).code, "NO_PLACES_FOUND");
    assert.equal(userCount("u4@example.com"), 1, "slot consumed: the work was done");
    assert.equal(lead("u4@example.com"), undefined);
    zhipuMode = "ok";
  });

  await test("counter store down -> 503 GUARDRAIL_CHECK_FAILED, no paid work started", async () => {
    db.failTransactions = true;
    const r = await ok("u5@example.com", yt("FFF666"), "5.5.5.5");
    assert.equal(r.status, 503); assert.equal(r.json.code, "GUARDRAIL_CHECK_FAILED"); assert.equal(r.json.retryable, true);
    assert.equal(r.calls.length, 0);
    assert.equal(r.run.status, "failed"); assert.equal(r.run.error_code, "GUARDRAIL_CHECK_FAILED");
    db.failTransactions = false;
  });
  await test("cache read failure is just a miss (recorded as an info issue); the run still works", async () => {
    // Only reads of the cache collection fail: simulate by failing gets for one call.
    const realSnap = db._snap.bind(db);
    db._snap = (p) => { if (p.startsWith("result_cache/")) throw new Error("cache read failed"); return realSnap(p); };
    const r = await ok("u5@example.com", yt("FFF667"), "5.5.5.5");
    db._snap = realSnap;
    assert.equal(last(r).type, "complete");
    assert.ok(r.run.issues.some((i) => i === "finalize:CACHE_UNAVAILABLEx1"), r.run.issues.join(","));
    assert.equal(r.run.status, "success", "info issues don't degrade the run");
  });
  await test("demo link: free (no quota), not saved or cached, marked isDemo", async () => {
    delete process.env.ZHIPU_API_KEY; const g0 = globalCount(); const saved0 = db.find("itineraries/").length;
    const r = await ok("u6@example.com", DEMO_VIDEO_URLS.tokyo, "6.6.6.6");
    process.env.ZHIPU_API_KEY = "test-key";
    assert.equal(last(r).type, "complete"); assert.equal(last(r).itinerary.isDemo, true);
    assert.equal(r.run.mode, "mock"); assert.equal(r.calls.length, 0);
    assert.equal(globalCount(), g0); assert.equal(db.find("itineraries/").length, saved0);
  });
  await test("production without an AI key fails loudly for a real link (never serves demo data) and refunds the slot", async () => {
    delete process.env.ZHIPU_API_KEY; process.env.NODE_ENV = "production";
    const r = await ok("u7@example.com", yt("GGG777"), "7.7.7.7");
    process.env.NODE_ENV = "test"; process.env.ZHIPU_API_KEY = "test-key";
    assert.equal(last(r).type, "error"); assert.equal(last(r).code, "LLM_NOT_CONFIGURED"); assert.equal(r.run.mode, "live");
    assert.equal(userCount("u7@example.com"), 0, "misconfiguration must not cost the user a slot");
  });
  await test("outside production the same case falls back to labelled demo data", async () => {
    delete process.env.ZHIPU_API_KEY;
    const r = await ok("u7@example.com", yt("GGG778"), "7.7.7.7");
    process.env.ZHIPU_API_KEY = "test-key";
    assert.equal(last(r).itinerary.isDemo, true); assert.equal(r.run.mode, "mock");
    assert.equal(userCount("u7@example.com"), 0, "mock output refunds its slot");
  });
  await test("bad input -> 400 JSON (not a 500)", async () => {
    assert.equal((await call(null, { raw: "not json" })).status, 400);
    assert.equal((await call({ videoUrl: yt("x") })).status, 400);
    assert.equal((await call({ videoUrl: yt("x"), email: "nope" })).status, 400);
  });

  await test("Google geocoding denied: one denied call per run (not one per query), result is degraded, saved for sharing but NOT cached", async () => {
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY = "fake-key";
    const cache0 = db.find("result_cache/").length; const saved0 = db.find("itineraries/").length;
    const r = await ok("u8@example.com", yt("HHH888"), "8.8.8.8");
    delete process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    assert.equal(last(r).type, "complete"); assert.equal(r.run.status, "degraded");
    assert.equal(r.run.api_calls.google_geocode, 1, "stopped after the first denial");
    assert.equal(r.run.api_calls.nominatim, 3); assert.equal(r.run.places_geocoded, 3);
    assert.ok(r.run.issues.some((i) => i.startsWith("geocode:GEOCODE_DENIED")));
    assert.equal(db.find("itineraries/").length, saved0 + 1, "share link still works"); assert.equal(db.find("result_cache/").length, cache0, "degraded result not cached");
    const again = await ok("u9@example.com", yt("HHH888"), "9.9.9.9");
    assert.ok(again.calls.length > 0, "same video is re-processed, not served from cache");
  });
  await test("soft deadline: out of time after extraction -> remaining places are returned without lookups (degraded, not failed)", async () => {
    process.env.RUN_DEADLINE_MS = "70000"; timeJumpOnZhipuMs = 50_000; // extraction 'takes' 50 s -> 20 s left (< 25 s)
    const r = await ok("u10@example.com", yt("III999"), "10.1.1.1");
    process.env.RUN_DEADLINE_MS = ""; timeJumpOnZhipuMs = 0; timeOffset = 0;
    assert.equal(last(r).type, "complete"); assert.equal(last(r).itinerary.places.length, 3);
    assert.equal(r.run.status, "degraded"); assert.ok(r.run.issues.some((i) => i.startsWith("geocode:DEADLINE_EXCEEDED")));
    assert.equal(r.run.places_geocoded, 0); assert.equal(r.run.api_calls.nominatim ?? 0, 0, "no lookups after the deadline");
    assert.ok(last(r).itinerary.places.every((p) => p.lat == null));
    assert.ok(last(r).itinerary.places[0].details.whyVisit, "keeps the video's own blurb");
  });
  await test("soft deadline: not enough time to even start extraction -> DEADLINE_EXCEEDED, quota refunded", async () => {
    process.env.RUN_DEADLINE_MS = "30000";
    const r = await ok("u11@example.com", yt("JJJ000"), "11.1.1.1");
    process.env.RUN_DEADLINE_MS = "";
    assert.equal(last(r).code, "DEADLINE_EXCEEDED"); assert.equal(last(r).retryable, true);
    assert.equal(r.run.failure_stage, "extract"); assert.equal(userCount("u11@example.com"), 0);
  });
  await test("per-IP limit: RATE_LIMITED across different users, 429", async () => {
    process.env.HOURLY_RUNS_PER_IP = "2";
    const ip = "12.12.12.12";
    assert.equal((await ok("ip-a@example.com", yt("KKK001"), ip)).status, 200);
    assert.equal((await ok("ip-b@example.com", yt("KKK002"), ip)).status, 200);
    const r = await ok("ip-c@example.com", yt("KKK003"), ip);
    process.env.HOURLY_RUNS_PER_IP = "100";
    assert.equal(r.status, 429); assert.equal(r.json.code, "RATE_LIMITED");
    assert.ok(Number(r.headers.get("retry-after")) <= 3600);
    assert.ok(!db.find("usage_counters/ip_").some(([k]) => k.includes("12.12.12.12")), "IP stored only as a hash");
  });
  await test("global budget: CAPACITY_REACHED (503) once the daily cap is hit", async () => {
    process.env.DAILY_RUN_BUDGET = String(globalCount());
    const r = await ok("cap@example.com", yt("LLL001"), "13.1.1.1");
    process.env.DAILY_RUN_BUDGET = "100";
    assert.equal(r.status, 503); assert.equal(r.json.code, "CAPACITY_REACHED"); assert.equal(r.run.status, "rejected");
  });

  const getById = async (id) => { const res = await itineraries.GET(new Request("http://x/api/itineraries/" + id), { params: Promise.resolve({ id }) }); return { status: res.status, body: await res.json().catch(() => null), cc: res.headers.get("cache-control") }; };
  await test("GET /api/itineraries/:id returns the saved list (private cache header)", async () => {
    const r = await getById(firstId); assert.equal(r.status, 200); assert.equal(r.body.id, firstId); assert.equal(r.body.places.length, 3); assert.match(r.cc, /private/);
  });
  await test("invalid id, unknown id and expired link -> 404; storage failure -> 503", async () => {
    assert.equal((await getById("../../etc/passwd")).status, 404);
    assert.equal((await getById("not-a-uuid")).status, 404);
    assert.equal((await getById("00000000-0000-4000-8000-000000000000")).status, 404);
    const key = `itineraries/${firstId}`; const doc = db.docs.get(key);
    db.docs.set(key, { ...doc, expireAt: new Date(Date.now() - 1000) });
    assert.equal((await getById(firstId)).status, 404); db.docs.set(key, doc);
    db.failGets = true; assert.equal((await getById(firstId)).status, 503); db.failGets = false;
  });

  // Placed after the counter-sensitive tests above: these runs use their own users, videos and IPs.
  await test("run reference: streams start with it, errors and refusals repeat it, and it is the run's id (so support can find the run)", async () => {
    const REF = /^[0-9a-f]{8}$/;

    // Refused before any work: plain JSON carries the reference.
    flags.resetFlagCache(); db.docs.set("config/runtime", { generationEnabled: false });
    const refused = await ok("ref1@example.com", yt("REFAAA1"), "41.1.1.1");
    assert.equal(refused.status, 503); assert.match(refused.json.ref, REF);
    assert.ok(refused.run.run_id.startsWith(refused.json.ref), "reference is the start of the logged run id");
    db.docs.set("config/runtime", { generationEnabled: true }); flags.resetFlagCache();

    // Fails inside the stream: the first line already carried the reference, the error repeats it.
    zhipuMode = "500";
    const failed = await ok("ref2@example.com", yt("REFAAA2"), "42.2.2.2");
    zhipuMode = "ok";
    assert.equal(failed.lines[0].type, "started"); assert.match(failed.lines[0].ref, REF);
    assert.equal(last(failed).type, "error"); assert.equal(last(failed).ref, failed.lines[0].ref);
    assert.ok(failed.run.run_id.startsWith(last(failed).ref));
    assert.ok(!last(failed).message.includes(last(failed).ref), "the message itself stays clean; the client appends the reference");

    // Succeeds: also announces the reference first (so a dropped connection still has one), none on the result line.
    const good = await ok("ref3@example.com", yt("REFAAA3"), "43.3.3.3");
    assert.equal(good.lines[0].type, "started"); assert.ok(good.run.run_id.startsWith(good.lines[0].ref));
    assert.equal(last(good).type, "complete"); assert.equal(last(good).ref, undefined);
    assert.notEqual(good.lines[0].ref, failed.lines[0].ref, "different runs, different references");

    // A reference is only the front of the id: it says nothing about the person or the video.
    const everything = JSON.stringify([refused.json, failed.lines, good.lines.filter((l) => l.type === "started")]);
    assert.ok(!everything.includes("ref1@example.com") && !everything.includes("41.1.1.1"));
  });

  await test("no raw email or IP in any run-log line", () => {
    const text = JSON.stringify(logs);
    for (const s of ["u1@example.com", "u2@example.com", "1.1.1.1", "12.12.12.12"]) assert.ok(!text.includes(s), s);
    assert.ok(logs.every((l) => !("email_hash" in l) && !("video_url" in l)));
  });

})().catch((e) => { console.error("HARNESS ERROR", e); process.exitCode = 1; });
