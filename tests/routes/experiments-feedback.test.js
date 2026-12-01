// Phase 3: runs the REAL route handlers (generate, experiments, feedback, leads) against an
// in-memory fake Firestore and fake Supabase, with a stubbed network. No external service is contacted.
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

const setSupabase = (on) => {
  if (on) {
    process.env.SUPABASE_URL = "http://sb.local";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  } else {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  }
};

process.env.FIREBASE_PROJECT_ID = "x"; process.env.FIREBASE_CLIENT_EMAIL = "y@z"; process.env.FIREBASE_PRIVATE_KEY = "k";
process.env.DAILY_RUNS_PER_USER = "1000"; process.env.DAILY_RUNS_PER_ANON = "1000"; process.env.HOURLY_RUNS_PER_IP = "100000"; process.env.DAILY_RUN_BUDGET = "100000";
process.env.RUN_LOG_HASH_SALT = "harness-salt"; process.env.ZHIPU_API_KEY = "test-key";
setSupabase(true);

const generate = require(path.join(out, "app/api/generate/route.js"));
const experimentsRoute = require(path.join(out, "app/api/experiments/route.js"));
const feedbackRoute = require(path.join(out, "app/api/feedback/route.js"));
const leadsRoute = require(path.join(out, "app/api/leads/route.js"));
const expStore = require(path.join(out, "lib/experiments/store.js"));
const flags = require(path.join(out, "lib/guardrails/flags.js"));
const { variantFor } = require(path.join(out, "lib/experiments/assign.js"));
const { hashVisitor, hashEmail } = require(path.join(out, "lib/observability/run-tracker.js"));

// ---------- network stub ----------
let fetchCalls = []; let zhipuModels = [];
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
global.fetch = async (input, init) => {
  const url = String(input); fetchCalls.push(new URL(url).host);
  if (url.includes("youtube.com/oembed")) return json({ title: "3 hidden Tokyo bars: Bar Trench, Bar Benfiddich, Gen Yamamoto - follow for more", author_name: "creator" });
  if (url.includes("open.bigmodel.cn")) {
    zhipuModels.push(JSON.parse(init.body).model);
    return json({ choices: [{ message: { content: JSON.stringify({ destination: "Tokyo", country: "Japan", title: "Tokyo bars", days: [], places: [
      { name: "Bar Trench", confidence: 95, whyVisit: "Absinthe-led cocktails in a tiny Ebisu bar.", evidence: "Bar Trench", order: 1 },
      { name: "Bar Benfiddich", confidence: 95, whyVisit: "Herb-garden cocktails made from scratch in Shinjuku.", evidence: "Bar Benfiddich", order: 2 },
      { name: "Gen Yamamoto", confidence: 92, whyVisit: "Omakase-style tasting cocktails at a quiet counter.", evidence: "Gen Yamamoto", order: 3 }] }) } }] });
  }
  if (url.includes("nominatim.openstreetmap.org")) return json([{ lat: "35.6467", lon: "139.7100" }]);
  return new Response("unexpected " + url, { status: 500 });
};

const logs = []; const origLog = console.log;
console.log = (...a) => { const s = a.join(" "); if (s.startsWith("{") && (s.includes('"event":"generation_run"') || s.includes('"event":"feedback"'))) logs.push(JSON.parse(s)); else origLog(...a); };

let uniq = 0; const yt = () => `https://www.youtube.com/shorts/P3-${++uniq}`;
const newVid = () => randomUUID();
async function post(route, bodyObj, { ip = "9.9.9.9", raw, headers = {} } = {}) {
  fetchCalls = []; afterTasks.length = 0;
  const req = new Request("http://localhost/api/x", { method: "POST", headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}), ...headers }, body: raw ?? JSON.stringify(bodyObj) });
  const res = await route.POST(req);
  let lines = null; let body = null;
  if ((res.headers.get("content-type") ?? "").includes("ndjson")) lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l)); else body = await res.json().catch(() => null);
  await Promise.all(afterTasks.map((t) => t()));
  return { status: res.status, headers: res.headers, lines, body };
}
const gen = (body, opts) => post(generate, body, opts);
const last = (r) => r.lines[r.lines.length - 1];
const lastRun = () => sb.generation_runs[sb.generation_runs.length - 1];
const setExp = (cfg) => { expStore.resetExperimentCache(); flags.resetFlagCache(); db.docs.set("config/experiments", cfg); };

const { test } = require("node:test");
const on = (pct, params = {}) => ({ treatmentPercent: pct, params, updatedAt: "2026-12-03T00:00:00.000Z" });

(async () => {
  await test("no experiment running: email is required even if a visitorId is sent", async () => {
    setExp({});
    const v = newVid();
    for (const body of [{ videoUrl: yt(), visitorId: v }, { videoUrl: yt() }, { videoUrl: yt(), visitorId: "not-a-uuid" }]) {
      const r = await gen(body); assert.equal(r.status, 400); assert.equal(r.body.error, "email is required");
    }
    assert.equal(fetchCalls.length, 0);
  });
  await test("GET /api/experiments: arm for a visitor; bad ids rejected; disabled/none -> {}", async () => {
    setExp({ email_gate: on(100) });
    const v = newVid();
    const call = async (q) => { const res = await experimentsRoute.GET(new Request("http://x/api/experiments" + q)); return { status: res.status, body: await res.json(), cc: res.headers.get("cache-control") }; };
    let r = await call("?vid=" + v); assert.equal(r.status, 200); assert.deepEqual(r.body, { email_gate: "treatment" }); assert.equal(r.cc, "no-store");
    assert.equal((await call("?vid=nope")).status, 400); assert.equal((await call("")).status, 400);
    setExp({ email_gate: on(0), extraction_model: on(100, { model: "m" }) }); assert.deepEqual((await call("?vid=" + v)).body, {}, "stopped, and server-only experiments never leak to the browser");
    setExp({ email_gate: on(100) }); process.env.EXPERIMENTS_DISABLED = "true"; assert.deepEqual((await call("?vid=" + v)).body, {}); delete process.env.EXPERIMENTS_DISABLED;
  });
  await test("treatment visitor can generate WITHOUT an email: anonymous quota, no lead record, run row carries arms + subject + list id", async () => {
    setExp({ email_gate: on(100 )});
    const v = newVid(); const rows0 = sb.generation_runs.length;
    const r = await gen({ videoUrl: yt(), visitorId: v }, { ip: "1.2.3.4" });
    assert.equal(r.status, 200); assert.equal(last(r).type, "complete");
    const row = lastRun(); assert.equal(sb.generation_runs.length, rows0 + 1);
    assert.equal(row.email_hash, null); assert.equal(row.subject_hash, hashVisitor(v)); assert.equal(row.status, "success");
    assert.deepEqual(row.experiments, { email_gate: { variant: "treatment" } }); assert.equal(row.itinerary_id, last(r).itinerary.id);
    assert.ok(db.find("usage_counters/anon_").length === 1 && db.find("usage_counters/user_").length === 0, "anonymous quota key");
    assert.equal(db.find("leads/").length, 0, "no email, no lead");
    assert.ok(!JSON.stringify(row).includes(v), "raw visitor id never stored");
  });
  await test("anonymous visitors get the smaller daily quota (429 after DAILY_RUNS_PER_ANON)", async () => {
    setExp({ email_gate: on(100) }); process.env.DAILY_RUNS_PER_ANON = "2"; const v = newVid();
    assert.equal((await gen({ videoUrl: yt(), visitorId: v })).status, 200); assert.equal((await gen({ videoUrl: yt(), visitorId: v })).status, 200);
    const r = await gen({ videoUrl: yt(), visitorId: v }); process.env.DAILY_RUNS_PER_ANON = "1000";
    assert.equal(r.status, 429); assert.equal(r.body.code, "DAILY_QUOTA_EXCEEDED"); assert.equal(lastRun().status, "rejected");
    assert.equal(lastRun().experiments.email_gate.variant, "treatment", "refusals are attributed to the arm too");
  });
  await test("treatment visitor who ALSO sends an email uses the email path (per-user quota, lead counted)", async () => {
    setExp({ email_gate: on(100) }); const v = newVid(); const email = "both@example.com"; const before = db.find("usage_counters/user_").length;
    const r = await gen({ videoUrl: yt(), email, visitorId: v }); assert.equal(r.status, 200);
    assert.equal(db.find("usage_counters/user_").length, before + 1); assert.equal(lastRun().email_hash, hashEmail(email)); assert.equal(lastRun().subject_hash, hashEmail(email));
    assert.equal(lastRun().experiments.email_gate.variant, "treatment"); assert.equal(db.docs.get(`leads/${createHash("sha256").update(email).digest("hex")}`).generationCount, 1);
  });
  await test("BYPASS ATTEMPTS: a visitor the server put in control cannot skip the email, whatever the client claims", async () => {
    setExp({ email_gate: on(50) });
    let controlV = null, treatmentV = null;
    for (let i = 0; i < 200 && !(controlV && treatmentV); i++) { const v = newVid(); if (variantFor("email_gate", hashVisitor(v), 50) === "control") controlV ??= v; else treatmentV ??= v; }
    let r = await gen({ videoUrl: yt(), visitorId: controlV }); assert.equal(r.status, 400); assert.equal(r.body.error, "email is required");
    r = await gen({ videoUrl: yt(), visitorId: controlV, experiments: { email_gate: "treatment" }, variant: "treatment", gate: "after" }); assert.equal(r.status, 400, "client-supplied arms are ignored");
    assert.equal((await gen({ videoUrl: yt(), visitorId: treatmentV })).status, 200, "while the treatment visitor is allowed");
    r = await gen({ videoUrl: yt(), email: "   ", visitorId: controlV }); assert.equal(r.status, 400, "blank email counts as missing");
    r = await gen({ videoUrl: yt(), email: "not-an-email", visitorId: treatmentV }); assert.equal(r.status, 400); assert.equal(r.body.error, "Please enter a valid email address", "an invalid email is not a way around the gate");
  });
  await test("EXPERIMENTS_DISABLED kills the arm: no-email request refused, email request records no experiments", async () => {
    setExp({ email_gate: on(100), extraction_model: on(100, { model: "glm-x" }) }); process.env.EXPERIMENTS_DISABLED = "true";
    assert.equal((await gen({ videoUrl: yt(), visitorId: newVid() })).status, 400);
    assert.equal((await gen({ videoUrl: yt(), email: "k@example.com", visitorId: newVid() })).status, 200); assert.deepEqual(lastRun().experiments, {});
    delete process.env.EXPERIMENTS_DISABLED;
  });
  await test("a corrupt stored setting (running but missing its model) is ignored, never half-applied", async () => {
    setExp({ extraction_model: { treatmentPercent: 100, params: {} }, email_gate: { treatmentPercent: "banana", params: {} } });
    const r = await gen({ videoUrl: yt(), email: "c@example.com" }); assert.equal(r.status, 200); assert.deepEqual(lastRun().experiments, {}); assert.ok(zhipuModels.every((m) => m === "glm-4-flash"));
  });

  await test("extraction_model treatment: the extraction call uses the treatment model; other LLM calls keep the default; params are recorded", async () => {
    setExp({ extraction_model: on(100, { model: "glm-test-model" }) }); zhipuModels = [];
    const r = await gen({ videoUrl: yt(), email: "m@example.com" }); assert.equal(r.status, 200);
    assert.equal(zhipuModels[0], "glm-test-model"); assert.ok(zhipuModels.slice(1).every((m) => m === "glm-4-flash"), zhipuModels.join(","));
    assert.deepEqual(lastRun().experiments, { extraction_model: { variant: "treatment", params: { model: "glm-test-model" } } });
  });
  await test("control arm (and an experiment at 0 %) keeps ZHIPU_MODEL / glm-4-flash and records nothing", async () => {
    setExp({ extraction_model: on(0, { model: "glm-test-model" }) }); zhipuModels = [];
    await gen({ videoUrl: yt(), email: "m@example.com" }); assert.ok(zhipuModels.length > 0 && zhipuModels.every((m) => m === "glm-4-flash")); assert.deepEqual(lastRun().experiments, {});
    process.env.ZHIPU_MODEL = "custom-prod-model"; zhipuModels = []; await gen({ videoUrl: yt(), email: "m@example.com" }); assert.equal(zhipuModels[0], "custom-prod-model"); delete process.env.ZHIPU_MODEL;
    setExp({ extraction_model: on(0.01, { model: "glm-test-model" }) }); await gen({ videoUrl: yt(), email: "m@example.com" });
    assert.deepEqual(lastRun().experiments, { extraction_model: { variant: "control" } }, "running experiment: control arm recorded without params");
  });
  await test("vision_sampling arm and params are recorded on the run", async () => {
    setExp({ vision_sampling: on(100, { intervalSec: 4, maxFrames: 10 }) });
    await gen({ videoUrl: yt(), email: "v@example.com" });
    assert.deepEqual(lastRun().experiments, { vision_sampling: { variant: "treatment", params: { intervalSec: 4, maxFrames: 10 } } });
  });
  await test("assignment is sticky per user and splits users across arms at 50 %", async () => {
    setExp({ extraction_model: on(50, { model: "glm-test-model" }) });
    const arms = new Map();
    for (let u = 0; u < 24; u++) { const email = `sticky${u}@example.com`; const seen = [];
      for (let k = 0; k < 2; k++) { await gen({ videoUrl: yt(), email }); seen.push(lastRun().experiments.extraction_model.variant); }
      assert.equal(seen[0], seen[1], email); arms.set(email, seen[0]); }
    const t = [...arms.values()].filter((v) => v === "treatment").length; assert.ok(t > 3 && t < 21, `treatment users: ${t}/24`);
  });
  await test("ramping 10 % -> 100 % never moves a treatment user back to control", async () => {
    const emails = Array.from({ length: 30 }, (_, i) => `ramp${i}@example.com`); const at = async (pct) => { setExp({ extraction_model: on(pct, { model: "m" }) }); const m = new Map(); for (const e of emails) { await gen({ videoUrl: yt(), email: e }); m.set(e, lastRun().experiments.extraction_model.variant); } return m; };
    const low = await at(30), high = await at(100);
    for (const [e, v] of low) if (v === "treatment") assert.equal(high.get(e), "treatment", e);
    assert.ok([...high.values()].every((v) => v === "treatment"));
  });
  await test("experiment config read failure -> everyone in control, nothing breaks", async () => {
    setExp({ extraction_model: on(100, { model: "glm-test-model" }) });
    const realSnap = db._snap.bind(db); db._snap = (p) => { if (p === "config/experiments") throw new Error("read failed"); return realSnap(p); };
    expStore.resetExperimentCache(); zhipuModels = [];
    const r = await gen({ videoUrl: yt(), email: "f@example.com" }); db._snap = realSnap;
    assert.equal(r.status, 200); assert.equal(zhipuModels[0], "glm-4-flash"); assert.deepEqual(lastRun().experiments, {});
  });

  await test("/api/leads stores where the email was captured (first capture only); unknown sources ignored", async () => {
    const lead = (e) => db.docs.get(`leads/${createHash("sha256").update(e).digest("hex")}`);
    assert.equal((await post(leadsRoute, { email: "L1@Example.com", source: "gate_after" })).status, 200); assert.equal(lead("l1@example.com").source, "gate_after");
    await post(leadsRoute, { email: "l1@example.com", source: "gate_before" }); assert.equal(lead("l1@example.com").source, "gate_after", "not overwritten");
    await post(leadsRoute, { email: "l2@example.com", source: "<script>" }); assert.equal(lead("l2@example.com").source, "unknown");
    await post(leadsRoute, { email: "l3@example.com" }); assert.equal(lead("l3@example.com").source, "unknown");
    assert.equal((await post(leadsRoute, { email: "bad", source: "gate_after" })).status, 400);
  });

  const V = newVid(); const L = randomUUID();
  const fb = (o, opts) => post(feedbackRoute, { visitorId: V, ...o }, opts);
  await test("rating up -> stored; visitor is hashed, raw id never stored", async () => {
    const n = sb.feedback_events.length; const r = await fb({ type: "rating", itineraryId: L, rating: "up" });
    assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, stored: true }); const row = sb.feedback_events[n];
    assert.equal(row.type, "rating"); assert.equal(row.rating, "up"); assert.equal(row.itinerary_id, L); assert.equal(row.visitor_hash, hashVisitor(V)); assert.ok(!JSON.stringify(row).includes(V));
  });
  await test("rating down with reasons + comment; wrong_place; suggestion without a list; export outcome", async () => {
    const n = sb.feedback_events.length;
    await fb({ type: "rating", itineraryId: L, rating: "down", reasons: ["wrong_places", "bogus", "too_slow"], comment: "  lots of\nwrong ones " });
    await fb({ type: "wrong_place", itineraryId: L, placeName: "Bar Nope", reason: "not_a_place" });
    await fb({ type: "suggestion", comment: "Please add Osaka" });
    await fb({ type: "export_outcome", itineraryId: L, keptCount: 2, totalCount: 5, method: "kml" });
    const [down, wrong, sug, out_] = sb.feedback_events.slice(n);
    assert.deepEqual(down.reasons, ["wrong_places", "too_slow"]); assert.equal(down.comment, "lots of wrong ones");
    assert.equal(wrong.place_name, "Bar Nope"); assert.equal(wrong.reason, "not_a_place"); assert.equal(sug.itinerary_id, null); assert.equal(sug.comment, "Please add Osaka");
    assert.equal(out_.kept_count, 2); assert.equal(out_.total_count, 5); assert.equal(out_.method, "kml");
  });
  await test("clients can't set triage fields or other columns (status, theme, backlog, ids, created_at)", async () => {
    const n = sb.feedback_events.length;
    await fb({ type: "rating", itineraryId: L, rating: "up", status: "actioned", theme: "x", backlog_id: randomUUID(), id: randomUUID(), created_at: "2000-01-01", visitor_hash: "forged" });
    const row = sb.feedback_events[n]; for (const k of ["status", "theme", "backlog_id", "created_at"]) assert.ok(!(k in row), k); assert.equal(row.visitor_hash, hashVisitor(V));
  });
  await test("invalid input -> 400 and nothing stored", async () => {
    const n = sb.feedback_events.length;
    assert.equal((await post(feedbackRoute, null, { raw: "not json" })).status, 400);
    assert.equal((await post(feedbackRoute, { type: "rating", itineraryId: L, rating: "up" })).status, 400, "no visitor id");
    assert.equal((await fb({ type: "nope" })).status, 400); assert.equal((await fb({ type: "rating", itineraryId: "x", rating: "up" })).status, 400);
    assert.equal((await fb({ type: "export_outcome", itineraryId: L, keptCount: 9, totalCount: 3, method: "kml" })).status, 400);
    assert.equal(sb.feedback_events.length, n);
  });
  await test("oversized body -> 413 before parsing", async () => {
    const r = await fb({ type: "suggestion", comment: "x".repeat(6000) }); assert.equal(r.status, 413);
  });
  await test("per-IP hourly limit: 429 + Retry-After, other IPs unaffected, IP stored only as a hash", async () => {
    process.env.HOURLY_FEEDBACK_PER_IP = "3"; const ip = "55.55.55.55";
    for (let i = 0; i < 3; i++) assert.equal((await fb({ type: "suggestion", comment: "hello there" }, { ip })).status, 200);
    const r = await fb({ type: "suggestion", comment: "hello there" }, { ip }); const other = await fb({ type: "suggestion", comment: "hello there" }, { ip: "66.66.66.66" });
    process.env.HOURLY_FEEDBACK_PER_IP = "30";
    assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "3600"); assert.equal(other.status, 200);
    assert.ok(db.find("usage_counters/fb_").length >= 2 && !db.find("usage_counters/fb_").some(([k]) => k.includes("55.55.55.55")));
  });
  await test("limiter store down -> 503 and the feedback is dropped (never stored unmetered)", async () => {
    const n = sb.feedback_events.length; db.failTransactions = true;
    const r = await fb({ type: "suggestion", comment: "hello there" }, { ip: "77.77.77.77" }); db.failTransactions = false;
    assert.equal(r.status, 503); assert.equal(sb.feedback_events.length, n);
  });
  await test("no client IP (local dev): limiter skipped, feedback still accepted", async () => {
    const r = await fb({ type: "suggestion", comment: "hello there" }, { ip: null }); assert.equal(r.status, 200);
  });
  await test("database error -> generic 503, no internals leaked", async () => {
    supabase.fail = true; const orig = console.error; console.error = () => {};
    const r = await fb({ type: "suggestion", comment: "hello there" }, { ip: "88.88.88.88" }); console.error = orig; supabase.fail = false;
    assert.equal(r.status, 503); assert.ok(!JSON.stringify(r.body).includes("secret internals") && !JSON.stringify(r.body).includes("boom"));
  });
  await test("Supabase not configured: still 200 (stored:false); the log line has no free text and no visitor id", async () => {
    setSupabase(false); const n = logs.length; const text = "my phone is 555-0100";
    const r = await fb({ type: "suggestion", comment: text }, { ip: "99.1.1.1" }); setSupabase(true);
    assert.equal(r.status, 200); assert.deepEqual(r.body, { ok: true, stored: false });
    const line = logs.slice(n).find((l) => l.event === "feedback"); assert.ok(line); assert.ok(!JSON.stringify(line).includes("555-0100") && !JSON.stringify(line).includes(V));
  });

})().catch((e) => { console.error("HARNESS ERROR", e); process.exitCode = 1; });
