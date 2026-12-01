// Phase 4: real route handlers (survey, feedback survey answers, itineraries + remote-open metric,
// leads waitlist, run log compute_seconds) against fake Firestore/Supabase and a stubbed network.
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { createFakeSupabase } = require("../helpers/fake-supabase");
const { installMocks } = require("../helpers/mocks");

const db = new FakeDb();
const supabase = createFakeSupabase();
const sb = supabase.tables;
const afterTasks = [];
installMocks({ db, supabase, afterTasks });

process.env.FIREBASE_PROJECT_ID = "x"; process.env.FIREBASE_CLIENT_EMAIL = "y@z"; process.env.FIREBASE_PRIVATE_KEY = "k";
process.env.DAILY_RUNS_PER_USER = "1000"; process.env.HOURLY_RUNS_PER_IP = "100000"; process.env.DAILY_RUN_BUDGET = "100000"; process.env.HOURLY_FEEDBACK_PER_IP = "100000";
process.env.RUN_LOG_HASH_SALT = "harness-salt"; process.env.ZHIPU_API_KEY = "test-key"; process.env.SUPABASE_URL = "http://sb.local"; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";

const surveyRoute = require(path.join(out, "app/api/survey/route.js"));
const feedbackRoute = require(path.join(out, "app/api/feedback/route.js"));
const itinerariesRoute = require(path.join(out, "app/api/itineraries/[id]/route.js"));
const leadsRoute = require(path.join(out, "app/api/leads/route.js"));
const generate = require(path.join(out, "app/api/generate/route.js"));
const metrics = require(path.join(out, "lib/metrics/counters.js"));
const fa = require(path.join(out, "lib/firebase-admin.js"));
const expStore = require(path.join(out, "lib/experiments/store.js"));
const { hashVisitor } = require(path.join(out, "lib/observability/run-tracker.js"));
const { pricePointFor, parsePricePoints } = require(path.join(out, "lib/survey/price.js"));
const { dayKey } = require(path.join(out, "lib/guardrails/limits.js"));

const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
global.fetch = async (input) => {
  const url = String(input);
  if (url.includes("youtube.com/oembed")) return json({ title: "3 hidden Tokyo bars: Bar Trench, Bar Benfiddich, Gen Yamamoto", author_name: "c" });
  if (url.includes("open.bigmodel.cn")) return json({ choices: [{ message: { content: JSON.stringify({ destination: "Tokyo", country: "Japan", title: "t", days: [], places: [{ name: "Bar Trench", confidence: 95, whyVisit: "Absinthe-led cocktails in a tiny Ebisu bar.", evidence: "Bar Trench", order: 1 }] }) } }] });
  if (url.includes("nominatim")) return json([{ lat: "35.6", lon: "139.7" }]);
  return new Response("unexpected " + url, { status: 500 });
};
const origLog = console.log; console.log = (...a) => { const s = a.join(" "); if (s.startsWith("{") && s.includes('"event":')) return; origLog(...a); };

async function call(route, method, { url = "http://x/api", body, raw, ip = "9.9.9.9", ctx } = {}) {
  afterTasks.length = 0;
  const init = method === "POST" ? { method, headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: raw ?? JSON.stringify(body) } : { method };
  const res = await (method === "POST" ? route.POST(new Request(url, init)) : route.GET(new Request(url, init), ctx));
  let parsed = null;
  if ((res.headers.get("content-type") ?? "").includes("ndjson")) parsed = (await res.text()).trim().split("\n").map((l) => JSON.parse(l)); else parsed = await res.json().catch(() => null);
  await Promise.all(afterTasks.map((t) => t().catch(() => {})));
  return { status: res.status, body: parsed, headers: res.headers };
}
const survey = (vid) => call(surveyRoute, "GET", { url: "http://x/api/survey" + (vid === undefined ? "" : "?vid=" + vid) });
const fb = (v, o, opts) => call(feedbackRoute, "POST", { body: { visitorId: v, ...o }, ...opts });
const setSurvey = (on, prices) => { if (on) process.env.SURVEY_ENABLED = "true"; else delete process.env.SURVEY_ENABLED; if (prices === undefined) delete process.env.PRICE_TEST_POINTS_USD; else process.env.PRICE_TEST_POINTS_USD = prices; };

const { test } = require("node:test");

(async () => {
  await test("off by default: {enabled:false, pricePointUsd:null}, never cached; bad vid -> 400", async () => {
    setSurvey(false, "3,5,8"); const v = randomUUID(); const r = await survey(v);
    assert.equal(r.status, 200); assert.deepEqual(r.body, { enabled: false, pricePointUsd: null }); assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal((await survey("nope")).status, 400); assert.equal((await survey()).status, 400);
  });
  await test("on without price points: asks the product-fit question only", async () => {
    setSurvey(true, undefined); assert.deepEqual((await survey(randomUUID())).body, { enabled: true, pricePointUsd: null });
    setSurvey(true, "abc,,0.1"); assert.deepEqual((await survey(randomUUID())).body, { enabled: true, pricePointUsd: null }, "junk configuration = no price question");
  });
  await test("on with price points: ONE price per visitor, sticky, server-assigned, list never exposed", async () => {
    setSurvey(true, "8, 3,5"); const seen = new Set();
    for (let i = 0; i < 60; i++) { const v = randomUUID(); const a = await survey(v), b = await survey(v);
      assert.deepEqual(Object.keys(a.body).sort(), ["enabled", "pricePointUsd"]); assert.ok([3, 5, 8].includes(a.body.pricePointUsd)); assert.equal(a.body.pricePointUsd, b.body.pricePointUsd); assert.equal(a.body.pricePointUsd, pricePointFor(parsePricePoints("8,3,5"), hashVisitor(v))); seen.add(a.body.pricePointUsd); }
    assert.equal(seen.size, 3, "visitors are spread across the price points");
  });

  const L = randomUUID();
  await test("pmf is rejected while no survey is running (nothing stored)", async () => {
    setSurvey(false); const n = sb.feedback_events.length;
    const r = await fb(randomUUID(), { type: "pmf", answer: "very", experience: "few" }); assert.equal(r.status, 400); assert.match(r.body.error, /No survey/); assert.equal(sb.feedback_events.length, n);
  });
  await test("pmf stored: hashed visitor, answer + experience, optional benefit, no price column", async () => {
    setSurvey(true, "3,5,8"); const v = randomUUID(); const n = sb.feedback_events.length;
    const r = await fb(v, { type: "pmf", answer: "very", experience: "few", itineraryId: L, comment: "  saves me hours  " }); assert.equal(r.status, 200); assert.equal(r.body.stored, true);
    const row = sb.feedback_events[n]; assert.equal(row.type, "pmf"); assert.equal(row.answer, "very"); assert.equal(row.experience, "few"); assert.equal(row.comment, "saves me hours"); assert.equal(row.itinerary_id, L);
    assert.equal(row.visitor_hash, hashVisitor(v)); assert.ok(!JSON.stringify(row).includes(v)); assert.ok(!("price_point_usd" in row));
  });
  await test("price_interest stored only for the price THIS visitor was assigned", async () => {
    setSurvey(true, "3,5,8"); const v = randomUUID(); const assigned = pricePointFor([3, 5, 8], hashVisitor(v)); const n = sb.feedback_events.length;
    const r = await fb(v, { type: "price_interest", answer: "maybe", experience: "first", pricePointUsd: assigned }); assert.equal(r.status, 200);
    const row = sb.feedback_events[n]; assert.equal(row.type, "price_interest"); assert.equal(row.answer, "maybe"); assert.equal(row.price_point_usd, assigned); assert.equal(row.experience, "first");
  });
  await test("a visitor can't submit an answer for a price they weren't shown (including another visitor's price)", async () => {
    setSurvey(true, "3,5,8"); const n = sb.feedback_events.length;
    let a, b; for (let i = 0; i < 200 && !(a && b); i++) { const v = randomUUID(); const p = pricePointFor([3, 5, 8], hashVisitor(v)); if (p === 3) a ??= v; if (p === 8) b ??= v; }
    const assignedToB = 8;
    let r = await fb(a, { type: "price_interest", answer: "yes", experience: "many", pricePointUsd: assignedToB }); assert.equal(r.status, 400); assert.match(r.body.error, /isn't part of the current survey/);
    r = await fb(a, { type: "price_interest", answer: "yes", experience: "many", pricePointUsd: 4.5 }); assert.equal(r.status, 400, "a made-up price");
    assert.equal(sb.feedback_events.length, n);
    assert.equal((await fb(b, { type: "price_interest", answer: "yes", experience: "many", pricePointUsd: assignedToB })).status, 200, "while the visitor it was assigned to may");
  });
  await test("price answers are refused when no price test is configured, or the survey is off", async () => {
    const v = randomUUID(); const n = sb.feedback_events.length;
    setSurvey(true, undefined); assert.equal((await fb(v, { type: "price_interest", answer: "yes", experience: "few", pricePointUsd: 5 })).status, 400);
    setSurvey(false, "3,5,8"); assert.equal((await fb(v, { type: "price_interest", answer: "yes", experience: "few", pricePointUsd: pricePointFor([3, 5, 8], hashVisitor(v)) })).status, 400);
    assert.equal(sb.feedback_events.length, n);
  });
  await test("survey rows can't smuggle triage columns", async () => {
    setSurvey(true, undefined); const n = sb.feedback_events.length;
    await fb(randomUUID(), { type: "pmf", answer: "not", experience: "first", status: "actioned", theme: "accounts", backlog_id: randomUUID() });
    const row = sb.feedback_events[n]; for (const k of ["status", "theme", "backlog_id"]) assert.ok(!(k in row), k);
  });

  const ID = randomUUID(); const todayKey = `metric_counters/list_remote_open_${dayKey(new Date())}`;
  const put = (id) => db.docs.set(`itineraries/${id}`, { payload: JSON.stringify({ id, destination: "Tokyo", title: "t", videoUrl: "u", places: [], days: [], createdAt: "x", goal: "places" }), expireAt: new Date(Date.now() + 86400000) });
  const get = (id) => call(itinerariesRoute, "GET", { url: "http://x/api/itineraries/" + id, ctx: { params: Promise.resolve({ id }) } });
  await test("each successful fetch of a saved list bumps today's counter by one", async () => {
    put(ID); assert.equal((await get(ID)).status, 200); assert.equal(db.docs.get(todayKey).count, 1);
    await get(ID); await get(ID); assert.equal(db.docs.get(todayKey).count, 3);
    assert.ok(db.docs.get(todayKey).expireAt > new Date(), "counter has an expiry for TTL cleanup");
  });
  await test("misses, bad ids and storage errors are NOT counted", async () => {
    const before = db.docs.get(todayKey).count;
    assert.equal((await get(randomUUID())).status, 404); assert.equal((await get("not-a-uuid")).status, 404);
    db.failGets = true; assert.equal((await get(ID)).status, 503); db.failGets = false;
    assert.equal(db.docs.get(todayKey).count, before);
  });
  await test("a counting failure never breaks the response", async () => {
    const before = db.docs.get(todayKey).count; db.failMetricWrites = true; const r = await get(ID); db.failMetricWrites = false;
    assert.equal(r.status, 200); assert.equal(r.body.id, ID); assert.equal(db.docs.get(todayKey).count, before);
  });
  await test("readMetricTotal sums the last N UTC days only", async () => {
    const now = new Date("2026-12-10T12:00:00Z"); const day = 86400000;
    for (const [offset, count] of [[0, 4], [1, 3], [2, 2], [6, 5], [7, 100]]) db.docs.set(`metric_counters/probe_${dayKey(new Date(now.getTime() - offset * day))}`, { count });
    assert.equal(await metrics.readMetricTotal("probe", 1, now), 4); assert.equal(await metrics.readMetricTotal("probe", 3, now), 9);
    assert.equal(await metrics.readMetricTotal("probe", 7, now), 14, "7 days = offsets 0..6"); assert.equal(await metrics.readMetricTotal("probe", 8, now), 114);
    assert.equal(await metrics.readMetricTotal("nothing", 28, now), 0, "missing days count as 0");
  });
  await test("bumpMetric increments the day's document atomically (30 parallel)", async () => {
    const now = new Date("2026-12-20T00:00:00Z"); await Promise.all(Array.from({ length: 30 }, () => metrics.bumpMetric("burst", now)));
    assert.equal(db.docs.get(`metric_counters/burst_${dayKey(now)}`).count, 30);
  });

  const lead = (e) => db.docs.get(`leads/${createHash("sha256").update(e).digest("hex")}`);
  const postLead = (b) => call(leadsRoute, "POST", { body: b });
  await test("pro_waitlist marks the lead, even when the lead already exists (source is kept)", async () => {
    await postLead({ email: "old@example.com", source: "gate_before" }); assert.equal(lead("old@example.com").source, "gate_before"); assert.ok(!lead("old@example.com").proWaitlist);
    assert.equal((await postLead({ email: "old@example.com", source: "pro_waitlist" })).status, 200);
    assert.equal(lead("old@example.com").source, "gate_before", "first-capture source preserved"); assert.equal(lead("old@example.com").proWaitlist, true); assert.ok(lead("old@example.com").proWaitlistAt);
    await postLead({ email: "new@example.com", source: "pro_waitlist" }); assert.equal(lead("new@example.com").source, "pro_waitlist"); assert.equal(lead("new@example.com").proWaitlist, true);
  });
  await test("other sources never set the waitlist flag; countProWaitlist counts only flagged leads", async () => {
    await postLead({ email: "plain@example.com", source: "gate_after" }); await postLead({ email: "plain2@example.com" });
    assert.ok(!lead("plain@example.com").proWaitlist && !lead("plain2@example.com").proWaitlist);
    assert.equal(await fa.countProWaitlist(), 2);
    assert.equal((await postLead({ email: "bad", source: "pro_waitlist" })).status, 400);
  });

  await test("every run record carries compute_seconds (a number ≥ 0) alongside the counted calls", async () => {
    expStore.resetExperimentCache(); const before = sb.generation_runs.length;
    const r = await call(generate, "POST", { body: { videoUrl: "https://www.youtube.com/shorts/P4-1", email: "c@example.com" } }); assert.equal(r.status, 200);
    const row = sb.generation_runs[before]; assert.equal(typeof row.api_calls.compute_seconds, "number"); assert.ok(row.api_calls.compute_seconds >= 0); assert.ok(row.api_calls.zhipu_chat >= 1);
    await call(generate, "POST", { body: { videoUrl: "https://youtu.be/P4-1?si=x", email: "d@example.com" } });
    const cached = sb.generation_runs[sb.generation_runs.length - 1]; assert.equal(cached.cache_hit, true); assert.equal(typeof cached.api_calls.compute_seconds, "number"); assert.ok(!cached.api_calls.zhipu_chat);
  });

})().catch((e) => { console.error("HARNESS ERROR", e); process.exitCode = 1; });
