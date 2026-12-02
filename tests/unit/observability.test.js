// Throwaway verification for lib/observability/* (compiled to CJS by tsc into ./out).
const assert = require("node:assert/strict");
const path = require("node:path");
const out = require("../helpers/paths").OUT;

const { RunTracker, runWithTracker, hashEmail } = require(path.join(out, "lib/observability/run-tracker.js"));
const { PipelineError, toPipelineError, describeCode, ERROR_CODES } = require(path.join(out, "lib/observability/error-codes.js"));
const rec = require(path.join(out, "lib/observability/record.js"));
const { percentile, summarizeRuns } = require(path.join(out, "lib/observability/stats.js"));
const { persistRun } = require(path.join(out, "lib/observability/run-store.js"));
const admin = require(path.join(out, "lib/admin-auth.js"));

const { test } = require("node:test");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await test("every code has severity, retryable, userMessage", () => {
    for (const [code, def] of Object.entries(ERROR_CODES)) {
      assert.ok(["fatal", "reject", "degrading", "info"].includes(def.severity), code);
      assert.equal(typeof def.retryable, "boolean", code);
      assert.ok(def.userMessage.length > 10, code);
    }
  });
  await test("PipelineError carries code/stage/userMessage", () => {
    const e = new PipelineError("NO_PLACES_FOUND", "extract", "0 kept");
    assert.equal(e.code, "NO_PLACES_FOUND");
    assert.equal(e.stage, "extract");
    assert.equal(e.userMessage, describeCode("NO_PLACES_FOUND").userMessage);
    assert.match(e.message, /NO_PLACES_FOUND: 0 kept/);
  });
  await test("unknown error -> INTERNAL_ERROR at fallback stage, raw text not in userMessage", () => {
    const e = toPipelineError(new Error("secret db password leaked"), "geocode");
    assert.equal(e.code, "INTERNAL_ERROR");
    assert.equal(e.stage, "geocode");
    assert.ok(!e.userMessage.includes("secret"));
  });

  await test("success with only info issues", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    t.addIssue({ stage: "caption", code: "OEMBED_UNAVAILABLE", message: "x" });
    assert.equal(t.finish().status, "success");
  });
  await test("degraded with a degrading issue; counts aggregate", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    for (let i = 0; i < 13; i++) t.addIssue({ stage: "geocode", code: "GEOCODE_DENIED", message: "REQUEST_DENIED" });
    const r = t.finish();
    assert.equal(r.status, "degraded");
    assert.equal(r.issues.length, 1);
    assert.equal(r.issues[0].count, 13);
  });
  await test("failed keeps code + stage; unclassified uses last noted stage", () => {
    const t = new RunTracker({ goal: "places", platform: "youtube" });
    t.noteStage("geocode");
    const f = t.fail(new Error("boom"));
    assert.equal(f.code, "INTERNAL_ERROR");
    const r = t.finish();
    assert.equal(r.status, "failed");
    assert.equal(r.failure_stage, "geocode");
    assert.equal(r.error_code, "INTERNAL_ERROR");
  });
  await test("classified failure wins over lastStage", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    t.noteStage("geocode");
    t.fail(new PipelineError("LLM_BAD_JSON", "extract", "bad"));
    const r = t.finish();
    assert.equal(r.failure_stage, "extract");
    assert.equal(r.error_code, "LLM_BAD_JSON");
  });
  await test("issues capped at 25 distinct keys", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    for (let i = 0; i < 40; i++) t.addIssue({ stage: "caption", code: "OEMBED_UNAVAILABLE", message: String(i) });
    assert.equal(t.finish().issues.length, 1); // same key collapses
    const t2 = new RunTracker({ goal: "places", platform: "tiktok" });
    const stages = ["caption", "vision", "extract", "geocode", "enrich", "finalize"];
    const codes = Object.keys(ERROR_CODES);
    let n = 0;
    for (const s of stages) for (const c of codes) { t2.addIssue({ stage: s, code: c }); n++; }
    assert.ok(n > 25);
    assert.equal(t2.finish().issues.length, 25);
  });
  await test("finish() is idempotent", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    const a = t.finish();
    t.fail(new Error("late"));
    assert.equal(t.finish(), a);
    assert.equal(a.status, "success");
  });

  await test("recording outside a run is a no-op", async () => {
    rec.recordIssue("caption", "OEMBED_UNAVAILABLE", "x");
    rec.countApiCall("zhipu_chat");
    rec.setRunAttributes({ mode: "mock" });
    assert.equal(await rec.timeStage("extract", async () => 7), 7);
  });
  await test("context propagates across awaits and parallel runs stay isolated", async () => {
    const a = new RunTracker({ goal: "places", platform: "tiktok" });
    const b = new RunTracker({ goal: "places", platform: "youtube" });
    await Promise.all([
      runWithTracker(a, async () => { await sleep(15); rec.countApiCall("google_geocode", 3); await sleep(5); rec.countApiCall("zhipu_chat"); }),
      runWithTracker(b, async () => { rec.countApiCall("nominatim", 2); await sleep(25); rec.countApiCall("nominatim"); }),
    ]);
    const ac = a.finish().api_calls; assert.equal(typeof ac.compute_seconds, "number"); assert.ok(ac.compute_seconds >= 0); delete ac.compute_seconds; assert.deepEqual(ac, { google_geocode: 3, zhipu_chat: 1 });
    const bc = b.finish().api_calls; delete bc.compute_seconds; assert.deepEqual(bc, { nominatim: 3 });
  });
  await test("timeStage accumulates and excludeFrom subtracts nested stage", async () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    await runWithTracker(t, async () => {
      await rec.timeStage("caption", async () => {
        await sleep(40);
        await rec.timeStage("vision", () => sleep(60), { excludeFrom: "caption" });
      });
      await rec.timeStage("geocode", () => sleep(20));
      await rec.timeStage("geocode", () => sleep(20));
    });
    const r = t.finish();
    assert.ok(r.stage_ms.vision >= 55 && r.stage_ms.vision < 140, "vision " + r.stage_ms.vision);
    assert.ok(r.stage_ms.caption >= 30 && r.stage_ms.caption < 90, "caption self-time " + r.stage_ms.caption);
    assert.ok(r.stage_ms.geocode >= 35, "geocode accumulates " + r.stage_ms.geocode);
  });
  await test("timeStage records time even when the step throws", async () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    await runWithTracker(t, async () => {
      await assert.rejects(() => rec.timeStage("extract", async () => { await sleep(10); throw new Error("x"); }));
    });
    assert.ok(t.finish().stage_ms.extract >= 8);
  });
  await test("setRunAttributes via context lands on the record", async () => {
    const t = new RunTracker({ goal: "places", platform: "unknown" });
    await runWithTracker(t, async () => rec.setRunAttributes({ mode: "mock", used_vision: true, places_extracted: 4, places_geocoded: 3 }));
    const r = t.finish();
    assert.equal(r.mode, "mock");
    assert.equal(r.used_vision, true);
    assert.equal(r.places_extracted, 4);
    assert.equal(r.places_geocoded, 3);
  });

  await test("scrubMessage redacts keys/tokens and caps length", () => {
    const s = rec.scrubMessage("GET https://x/y?address=a&key=AIzaSECRET123&z=1 Authorization: Bearer abc.DEF-123");
    assert.ok(!s.includes("AIzaSECRET123"));
    assert.ok(!s.includes("abc.DEF-123"));
    assert.ok(s.includes("[redacted]"));
    assert.equal(rec.scrubMessage("x".repeat(1000)).length, 300);
  });
  await test("issue messages scrubbed in finished record", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    t.addIssue({ stage: "geocode", code: "GEOCODE_DENIED", message: "https://g/?key=AIzaSECRET9" });
    assert.ok(!JSON.stringify(t.finish()).includes("AIzaSECRET9"));
  });
  await test("hashEmail: deterministic, salted, not the raw address", () => {
    delete process.env.RUN_LOG_HASH_SALT;
    const h1 = hashEmail("a@b.com");
    assert.equal(h1, hashEmail("a@b.com"));
    assert.ok(!h1.includes("a@b.com"));
    process.env.RUN_LOG_HASH_SALT = "another-salt";
    assert.notEqual(h1, hashEmail("a@b.com"));
    assert.equal(h1.length, 64);
    delete process.env.RUN_LOG_HASH_SALT;
  });
  await test("persistRun without Supabase logs one JSON line with no email hash / video url and does not throw", async () => {
    const lines = [];
    const orig = console.log;
    console.log = (l) => lines.push(l);
    try {
      const t = new RunTracker({ goal: "places", platform: "tiktok", emailHash: "HASHVALUE", videoUrl: "https://tiktok.com/@x/video/1" });
      t.fail(new PipelineError("NO_PLACES_FOUND", "extract", "0 kept"));
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      await persistRun(t.finish());
    } finally {
      console.log = orig;
    }
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.event, "generation_run");
    assert.equal(parsed.error_code, "NO_PLACES_FOUND");
    assert.ok(!lines[0].includes("HASHVALUE"));
    assert.ok(!lines[0].includes("tiktok.com/@x"));
  });

  await test("percentile matches SQL percentile_cont", () => {
    assert.equal(percentile([], 0.5), null);
    assert.equal(percentile([7], 0.95), 7);
    assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
    assert.ok(Math.abs(percentile([1, 2, 3, 4, 5], 0.95) - 4.8) < 1e-9);
    assert.equal(percentile([10, 20], 0.5), 15);
  });
  await test("summarizeRuns computes rates, latency, top failures/issues, stage latency", () => {
    const rows = [
      { status: "success", total_ms: 1000, failure_stage: null, error_code: null, stage_ms: { caption: 400, extract: 500 }, issues: [] },
      { status: "degraded", total_ms: 3000, failure_stage: null, error_code: null, stage_ms: { caption: 800, geocode: 1500 }, issues: [{ stage: "geocode", code: "GEOCODE_DENIED", count: 9 }] },
      { status: "failed", total_ms: 200, failure_stage: "extract", error_code: "NO_PLACES_FOUND", stage_ms: { caption: 100 }, issues: [] },
      { status: "failed", total_ms: 300, failure_stage: "extract", error_code: "NO_PLACES_FOUND", stage_ms: {}, issues: [] },
    ];
    const s = summarizeRuns(rows);
    assert.equal(s.total, 4);
    assert.equal(s.completionPct, 50);
    assert.equal(s.cleanPct, 25);
    assert.equal(s.p50Ms, 2000); // completed totals [1000, 3000]
    assert.deepEqual(s.topFailures, [{ key: "extract · NO_PLACES_FOUND", count: 2 }]);
    assert.deepEqual(s.topIssues, [{ key: "geocode · GEOCODE_DENIED", count: 1 }]); // runs affected, not x9
    assert.equal(s.stageLatency[0].stage, "geocode");
    assert.equal(summarizeRuns([]).completionPct, null);
  });

  await test("disabled when ADMIN_TOKEN missing or shorter than 16 chars", () => {
    delete process.env.ADMIN_TOKEN;
    assert.equal(admin.isAdminConfigured(), false);
    assert.equal(admin.adminSessionValue(), null);
    assert.equal(admin.verifyAdminToken("anything"), false);
    process.env.ADMIN_TOKEN = "short";
    assert.equal(admin.isAdminConfigured(), false);
    assert.equal(admin.verifyAdminToken("short"), false);
  });
  await test("token + bearer verification, cookie value is derived (not the token)", () => {
    process.env.ADMIN_TOKEN = "a-sufficiently-long-token-123";
    assert.equal(admin.isAdminConfigured(), true);
    assert.equal(admin.verifyAdminToken("a-sufficiently-long-token-123"), true);
    assert.equal(admin.verifyAdminToken("a-sufficiently-long-token-124"), false);
    assert.equal(admin.verifyAdminToken(""), false);
    const session = admin.adminSessionValue();
    assert.match(session, /^admin\.[0-9a-f]{64}$/, "name.signature");
    assert.ok(!session.includes(process.env.ADMIN_TOKEN), "the cookie never contains the token");
    const ok = new Request("http://x/api/health?deep=1", { headers: { authorization: "Bearer a-sufficiently-long-token-123" } });
    const bad = new Request("http://x/api/health?deep=1", { headers: { authorization: "Bearer nope" } });
    const none = new Request("http://x/api/health?deep=1");
    assert.equal(admin.hasAdminBearer(ok), true);
    assert.equal(admin.hasAdminBearer(bad), false);
    assert.equal(admin.hasAdminBearer(none), false);
  });

})();
