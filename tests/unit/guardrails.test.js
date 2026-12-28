// Throwaway verification for Phase 2 logic (compiled by tsc into ./out). No external services.
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const out = path.join(require("../helpers/paths").OUT, "lib");

const { getGuardrailConfig, DEFAULT_GUARDRAILS } = require(path.join(out, "guardrails/config.js"));
const L = require(path.join(out, "guardrails/limits.js"));
const F = require(path.join(out, "guardrails/flags.js"));
const { canonicalizeVideoUrl } = require(path.join(out, "cache/url-key.js"));
const { fetchWithTimeout, backoffDelayMs, isRetryableStatus } = require(path.join(out, "http.js"));
const { RunTracker, runWithTracker, hashIp } = require(path.join(out, "observability/run-tracker.js"));
const { ERROR_CODES, describeCode, PipelineError } = require(path.join(out, "observability/error-codes.js"));
const { summarizeRuns } = require(path.join(out, "observability/stats.js"));
const rec = require(path.join(out, "observability/record.js"));

const { test } = require("node:test");

// In-memory CounterStore whose reserve() is atomic (like a Firestore transaction).
class MemStore {
  constructor() { this.m = new Map(); this.reserveCalls = 0; this.failNext = false; }
  async reserve(specs) {
    this.reserveCalls++;
    if (this.failNext) { this.failNext = false; throw new Error("store down"); }
    for (const s of specs) if ((this.m.get(s.key) ?? 0) >= s.limit) return { ok: false, key: s.key };
    for (const s of specs) this.m.set(s.key, (this.m.get(s.key) ?? 0) + 1);
    return { ok: true };
  }
  async release(keys) { for (const k of keys) this.m.set(k, (this.m.get(k) ?? 0) - 1); }
  async get(k) { return this.m.get(k) ?? 0; }
}

const cfg = (over = {}) => ({ ...DEFAULT_GUARDRAILS, ...over });
const who = (e = "u1", i = "ip1") => ({ subjectKind: "email", subjectHash: e, ipHash: i });
const T0 = new Date("2026-12-02T10:30:00Z");

(async () => {
  await test("defaults, valid overrides, and garbage falls back", () => {
    assert.deepEqual(getGuardrailConfig({}), DEFAULT_GUARDRAILS);
    const c = getGuardrailConfig({ DAILY_RUNS_PER_USER: "3", HOURLY_RUNS_PER_IP: "7", DAILY_RUN_BUDGET: "50", CACHE_TTL_HOURS: "24" });
    assert.equal(c.dailyRunsPerUser, 3); assert.equal(c.hourlyRunsPerIp, 7); assert.equal(c.dailyRunBudget, 50); assert.equal(c.cacheTtlHours, 24);
    for (const bad of ["abc", "0", "-5", "1.5", ""]) assert.equal(getGuardrailConfig({ DAILY_RUNS_PER_USER: bad }).dailyRunsPerUser, DEFAULT_GUARDRAILS.dailyRunsPerUser, bad);
  });
  await test("GENERATION_ENABLED off values", () => {
    for (const v of ["false", "FALSE", "0", "off", "no", " Disabled "]) assert.equal(getGuardrailConfig({ GENERATION_ENABLED: v }).generationEnabledByEnv, false, v);
    for (const v of [undefined, "", "true", "1", "yes"]) assert.equal(getGuardrailConfig({ GENERATION_ENABLED: v }).generationEnabledByEnv, true, String(v));
  });

  await test("per-user daily quota: N ok then DAILY_QUOTA_EXCEEDED with retry-after until UTC midnight", async () => {
    const s = new MemStore(); const c = cfg({ dailyRunsPerUser: 3 });
    for (let i = 0; i < 3; i++) assert.equal((await L.reserveRun(s, c, who("u1", `ip${i}`), T0)).ok, true);
    const r = await L.reserveRun(s, c, who("u1", "ipX"), T0);
    assert.equal(r.ok, false); assert.equal(r.code, "DAILY_QUOTA_EXCEEDED");
    assert.equal(r.retryAfterSec, 13.5 * 3600);
    assert.equal((await L.reserveRun(s, c, who("u2", "ipX"), T0)).ok, true, "other users unaffected");
  });
  await test("per-IP hourly rate limit: RATE_LIMITED, retry-after until next hour", async () => {
    const s = new MemStore(); const c = cfg({ hourlyRunsPerIp: 2 });
    await L.reserveRun(s, c, who("a", "ipA"), T0); await L.reserveRun(s, c, who("b", "ipA"), T0);
    const r = await L.reserveRun(s, c, who("c", "ipA"), T0);
    assert.equal(r.code, "RATE_LIMITED"); assert.equal(r.retryAfterSec, 30 * 60);
    const later = new Date("2026-12-02T11:00:01Z");
    assert.equal((await L.reserveRun(s, c, who("c", "ipA"), later)).ok, true, "new hour window");
  });
  await test("global budget: CAPACITY_REACHED", async () => {
    const s = new MemStore(); const c = cfg({ dailyRunBudget: 2 });
    await L.reserveRun(s, c, who("a", "i1"), T0); await L.reserveRun(s, c, who("b", "i2"), T0);
    const r = await L.reserveRun(s, c, who("c", "i3"), T0);
    assert.equal(r.code, "CAPACITY_REACHED");
  });
  await test("rejection is atomic: nothing is incremented when any limit is hit", async () => {
    const s = new MemStore(); const c = cfg({ dailyRunsPerUser: 1 });
    await L.reserveRun(s, c, who("u", "ip1"), T0);
    const before = new Map(s.m);
    const r = await L.reserveRun(s, c, who("u", "ip2"), T0);
    assert.equal(r.ok, false);
    assert.deepEqual([...s.m.entries()], [...before.entries()]);
  });
  await test("precedence: IP limit reported before user quota before global", async () => {
    const s = new MemStore(); const c = cfg({ hourlyRunsPerIp: 1, dailyRunsPerUser: 1, dailyRunBudget: 1 });
    await L.reserveRun(s, c, who("u", "ip"), T0);
    assert.equal((await L.reserveRun(s, c, who("u", "ip"), T0)).code, "RATE_LIMITED");
    assert.equal((await L.reserveRun(s, c, who("u", "other"), T0)).code, "DAILY_QUOTA_EXCEEDED");
    assert.equal((await L.reserveRun(s, c, who("v", "other"), T0)).code, "CAPACITY_REACHED");
  });
  await test("null IP (local dev) skips only the IP rule", async () => {
    const s = new MemStore(); const c = cfg({ hourlyRunsPerIp: 1, dailyRunsPerUser: 5 });
    for (let i = 0; i < 4; i++) assert.equal((await L.reserveRun(s, c, { subjectKind: "email", subjectHash: "u", ipHash: null }, T0)).ok, true);
    assert.ok(![...s.m.keys()].some((k) => k.startsWith("ip_")));
  });
  await test("release refunds every counter, and is idempotent", async () => {
    const s = new MemStore(); const c = cfg({ dailyRunsPerUser: 1 });
    const r = await L.reserveRun(s, c, who("u"), T0);
    assert.equal((await L.reserveRun(s, c, who("u"), T0)).ok, false);
    await r.reservation.release(); await r.reservation.release();
    assert.equal(await L.runsStartedToday(s, T0), 0);
    assert.equal((await L.reserveRun(s, c, who("u"), T0)).ok, true, "slot is available again");
  });
  await test("a failing refund never throws", async () => {
    const s = new MemStore(); const r = await L.reserveRun(s, cfg(), who("u"), T0);
    s.release = async () => { throw new Error("firestore down"); };
    const orig = console.error; console.error = () => {};
    try { await r.reservation.release(); } finally { console.error = orig; }
  });
  await test("concurrent starts never exceed the limit (20 parallel, limit 5)", async () => {
    const s = new MemStore(); const c = cfg({ dailyRunsPerUser: 5, hourlyRunsPerIp: 999, dailyRunBudget: 999 });
    const results = await Promise.all(Array.from({ length: 20 }, () => L.reserveRun(s, c, who("u", "ip"), T0)));
    assert.equal(results.filter((r) => r.ok).length, 5);
  });
  await test("day rollover opens a fresh quota; keys carry expiry for TTL cleanup", async () => {
    const s = new MemStore(); const c = cfg({ dailyRunsPerUser: 1 });
    await L.reserveRun(s, c, who("u"), T0);
    assert.equal((await L.reserveRun(s, c, who("u"), new Date("2026-12-03T00:00:01Z"))).ok, true);
    assert.equal(L.dayKey(T0), "20261202"); assert.equal(L.hourKey(T0), "2026120210");
    let seen; const spy = { reserve: async (sp) => { seen = sp; return { ok: true }; }, release: async () => {}, get: async () => 0 };
    await L.reserveRun(spy, c, who("u"), T0);
    for (const sp of seen) assert.ok(sp.expiresAt.getTime() > T0.getTime() + 3600 * 1000, sp.key);
  });
  await test("store failure surfaces as a throw (caller fails closed)", async () => {
    const s = new MemStore(); s.failNext = true;
    await assert.rejects(() => L.reserveRun(s, cfg(), who("u"), T0), /store down/);
  });
  await test("raw email / IP never appear in counter keys", async () => {
    const s = new MemStore(); process.env.RUN_LOG_HASH_SALT = "t";
    await L.reserveRun(s, cfg(), { subjectKind: "email", subjectHash: "e".repeat(64), ipHash: hashIp("203.0.113.9") }, T0);
    assert.ok(![...s.m.keys()].join(" ").includes("203.0.113.9"));
    delete process.env.RUN_LOG_HASH_SALT;
  });

  const flagStore = (flag, opts = {}) => ({
    reads: 0, writes: [],
    async readGenerationFlag() { this.reads++; if (opts.fail) throw new Error("boom"); return flag.current; },
    async writeGenerationFlag(change, now) { this.writes.push({ ...change, now }); flag.current = { enabled: change.enabled, note: change.note, until: change.until, updatedAt: now.toISOString() }; },
    async recentAudit() { return []; },
  });
  await test("env off wins and never reads the store", async () => {
    F.resetFlagCache(); const st = flagStore({ current: { enabled: true } });
    const s = await F.getGenerationState(st, { generationEnabledByEnv: false });
    assert.deepEqual(s, { enabled: false, source: "env" }); assert.equal(st.reads, 0);
  });
  await test("flag off -> paused with source=flag; absent/true -> running", async () => {
    F.resetFlagCache(); const flag = { current: { enabled: false, note: "maintenance", updatedAt: "x" } };
    let s = await F.getGenerationState(flagStore(flag), { generationEnabledByEnv: true }, 1000);
    assert.equal(s.enabled, false); assert.equal(s.source, "flag"); assert.equal(s.note, "maintenance");
    F.resetFlagCache();
    s = await F.getGenerationState(flagStore({ current: null }), { generationEnabledByEnv: true }, 1000);
    assert.equal(s.enabled, true);
  });
  await test("state is cached for 10 s, then re-read", async () => {
    F.resetFlagCache(); const flag = { current: { enabled: true } }; const st = flagStore(flag);
    const c = { generationEnabledByEnv: true };
    await F.getGenerationState(st, c, 1000); await F.getGenerationState(st, c, 5000);
    assert.equal(st.reads, 1);
    await F.getGenerationState(st, c, 1000 + F.FLAG_CACHE_MS + 1);
    assert.equal(st.reads, 2);
  });
  await test("flag read failure fails open (does not pause the app)", async () => {
    F.resetFlagCache();
    const s = await F.getGenerationState(flagStore({ current: null }, { fail: true }), { generationEnabledByEnv: true });
    assert.deepEqual(s, { enabled: true, source: null });
  });
  await test("setGeneration writes the flag (trimmed note, actor) and busts the cache", async () => {
    F.resetFlagCache(); const flag = { current: { enabled: true } }; const st = flagStore(flag); const c = { generationEnabledByEnv: true };
    assert.equal((await F.getGenerationState(st, c, 1000)).enabled, true);
    await F.setGeneration(st, { enabled: false, note: "  incident  ", actor: "alice" }, new Date("2026-12-02T10:00:00Z"));
    assert.equal(st.writes[0].note, "incident"); assert.equal(st.writes[0].enabled, false); assert.equal(st.writes[0].actor, "alice");
    assert.equal((await F.getGenerationState(st, c, 1500)).enabled, false, "visible immediately, not after 10 s");
    await F.setGeneration(st, { enabled: true, note: "   ", actor: "alice" });
    assert.equal(st.writes[1].note, undefined);
    F.resetFlagCache();
  });

  await test("equivalent links map to one key", () => {
    const same = (list) => { const k = new Set(list.map(canonicalizeVideoUrl)); assert.equal(k.size, 1, [...k].join(" | ")); };
    same(["https://www.tiktok.com/@a/video/7123456789?is_from_webapp=1&sender_device=pc", "tiktok.com/@A_Different_Name/video/7123456789/", "https://m.tiktok.com/@a/video/7123456789#x"]);
    same(["https://youtu.be/abcDEF12345?si=zzz", "https://www.youtube.com/watch?v=abcDEF12345&t=5s", "https://youtube.com/shorts/abcDEF12345?feature=share", "https://m.youtube.com/shorts/abcDEF12345/"]);
    same(["https://www.instagram.com/reel/Cx1AbC/?igsh=abc", "https://instagram.com/reels/Cx1AbC", "instagram.com/p/Cx1AbC/"]);
  });
  await test("different videos stay different; IDs stay case-sensitive; short links keep their path", () => {
    assert.notEqual(canonicalizeVideoUrl("https://youtu.be/abcDEF12345"), canonicalizeVideoUrl("https://youtu.be/abcdef12345"));
    assert.notEqual(canonicalizeVideoUrl("tiktok.com/@a/video/1"), canonicalizeVideoUrl("tiktok.com/@a/video/2"));
    assert.equal(canonicalizeVideoUrl("https://vm.tiktok.com/ZMabc/?x=1"), "vm.tiktok.com/ZMabc");
    assert.equal(canonicalizeVideoUrl("not a url at all"), "not a url at all");
  });

  let hits = {};
  const server = http.createServer((req, res) => {
    hits[req.url] = (hits[req.url] ?? 0) + 1;
    if (req.url === "/slow") return; // never answers
    if (req.url === "/flaky") { res.statusCode = hits[req.url] === 1 ? 503 : 200; return res.end("ok"); }
    if (req.url === "/down") { res.statusCode = 503; return res.end("nope"); }
    if (req.url === "/missing") { res.statusCode = 404; return res.end("nf"); }
    if (req.url === "/limited") { res.statusCode = hits[req.url] === 1 ? 429 : 200; return res.end("ok"); }
    res.end("ok");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const reset = () => { hits = {}; };

  await test("times out a hung request quickly with a clear message", async () => {
    reset(); const t0 = Date.now();
    await assert.rejects(() => fetchWithTimeout(base + "/slow", undefined, { timeoutMs: 150 }), /timed out after 150ms/);
    assert.ok(Date.now() - t0 < 1000);
  });
  await test("retries a 503 once and returns the good response", async () => {
    reset(); const r = await fetchWithTimeout(base + "/flaky", undefined, { timeoutMs: 1000, retries: 1, backoffMs: 10 });
    assert.equal(r.status, 200); assert.equal(hits["/flaky"], 2);
  });
  await test("retries 429 as well", async () => {
    reset(); const r = await fetchWithTimeout(base + "/limited", undefined, { timeoutMs: 1000, retries: 1, backoffMs: 10 });
    assert.equal(r.status, 200); assert.equal(hits["/limited"], 2);
  });
  await test("gives up after the retry budget and returns the last response", async () => {
    reset(); const r = await fetchWithTimeout(base + "/down", undefined, { timeoutMs: 1000, retries: 2, backoffMs: 5 });
    assert.equal(r.status, 503); assert.equal(hits["/down"], 3);
  });
  await test("does not retry a 404, and does not retry when retries=0", async () => {
    reset(); assert.equal((await fetchWithTimeout(base + "/missing", undefined, { timeoutMs: 1000, retries: 3, backoffMs: 5 })).status, 404);
    assert.equal(hits["/missing"], 1);
    reset(); assert.equal((await fetchWithTimeout(base + "/down", undefined, { timeoutMs: 1000 })).status, 503);
    assert.equal(hits["/down"], 1);
  });
  await test("retries network errors, then throws", async () => {
    const closed = http.createServer(); await new Promise((r) => closed.listen(0, "127.0.0.1", r));
    const port = closed.address().port; await new Promise((r) => closed.close(r));
    let attempts = 0; const orig = global.fetch;
    global.fetch = async (...a) => { attempts++; return orig(...a); };
    try { await assert.rejects(() => fetchWithTimeout(`http://127.0.0.1:${port}/x`, undefined, { timeoutMs: 500, retries: 2, backoffMs: 5 })); }
    finally { global.fetch = orig; }
    assert.equal(attempts, 3);
  });
  await test("a retry is recorded on the run as an info issue (not a degradation)", async () => {
    reset(); const t = new RunTracker({ goal: "places", platform: "youtube" });
    await runWithTracker(t, () => fetchWithTimeout(base + "/flaky", undefined, { timeoutMs: 1000, retries: 1, backoffMs: 5, stage: "geocode" }));
    const r = t.finish();
    assert.equal(r.status, "success");
    assert.equal(r.issues[0].code, "UPSTREAM_RETRIED"); assert.equal(r.issues[0].stage, "geocode");
  });
  await test("backoff grows exponentially with bounded jitter; retryable statuses", () => {
    assert.equal(backoffDelayMs(0, 100, () => 0), 100); assert.equal(backoffDelayMs(2, 100, () => 0), 400);
    assert.ok(backoffDelayMs(1, 100, () => 1) <= 250);
    for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(isRetryableStatus(s), true, String(s));
    for (const s of [200, 301, 400, 401, 403, 404]) assert.equal(isRetryableStatus(s), false, String(s));
  });
  server.close();

  await test("timeRemainingMs counts down and goes negative; Infinity outside a run", async () => {
    assert.equal(rec.timeRemainingMs(), Infinity);
    const t = new RunTracker({ goal: "places", platform: "tiktok", deadlineMs: 120 });
    await runWithTracker(t, async () => {
      assert.ok(rec.timeRemainingMs() > 0 && rec.timeRemainingMs() <= 120);
      await new Promise((r) => setTimeout(r, 150));
      assert.ok(rec.timeRemainingMs() < 0);
    });
  });
  await test("RUN_DEADLINE_MS env sets the default", () => {
    process.env.RUN_DEADLINE_MS = "5000";
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    assert.ok(t.timeRemainingMs() > 4000 && t.timeRemainingMs() <= 5000);
    delete process.env.RUN_DEADLINE_MS;
    const d = new RunTracker({ goal: "places", platform: "tiktok" });
    assert.ok(d.timeRemainingMs() > 249_000);
  });
  await test("run flags are per run and no-ops outside one", async () => {
    rec.setRunFlag("x"); assert.equal(rec.runFlag("x"), false);
    const a = new RunTracker({ goal: "places", platform: "tiktok" }); const b = new RunTracker({ goal: "places", platform: "tiktok" });
    await runWithTracker(a, async () => { rec.setRunFlag("google_geocode_denied"); assert.equal(rec.runFlag("google_geocode_denied"), true); });
    await runWithTracker(b, async () => assert.equal(rec.runFlag("google_geocode_denied"), false));
  });
  await test("guardrail refusal -> status 'rejected' with null stage; other failures stay 'failed'", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    t.fail(new PipelineError("DAILY_QUOTA_EXCEEDED", null));
    const r = t.finish();
    assert.equal(r.status, "rejected"); assert.equal(r.failure_stage, null); assert.equal(r.error_code, "DAILY_QUOTA_EXCEEDED");
    const f = new RunTracker({ goal: "places", platform: "tiktok" }); f.fail(new PipelineError("GUARDRAIL_CHECK_FAILED", null));
    assert.equal(f.finish().status, "failed", "fail-closed store error is a failure, not a refusal");
  });
  await test("currentStatus() peeks without sealing the record", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok" });
    assert.equal(t.currentStatus(), "success");
    t.addIssue({ stage: "geocode", code: "GEOCODE_DENIED" });
    assert.equal(t.currentStatus(), "degraded");
    t.addIssue({ stage: "finalize", code: "PERSIST_FAILED" });
    assert.equal(t.finish().issues.length, 2);
  });
  await test("taxonomy: 5 reject codes; only the two input-blaming codes keep a quota slot", () => {
    const reject = Object.keys(ERROR_CODES).filter((c) => ERROR_CODES[c].severity === "reject").sort();
    assert.deepEqual(reject, ["CAPACITY_REACHED", "DAILY_QUOTA_EXCEEDED", "GENERATION_PAUSED", "RATE_LIMITED", "TRIP_ALLOWANCE_REACHED"]);
    const input = Object.keys(ERROR_CODES).filter((c) => describeCode(c).blamesInput).sort();
    assert.deepEqual(input, ["INSUFFICIENT_SOURCE_TEXT", "NO_PLACES_FOUND"]);
  });

  await test("rejected runs are excluded from rates; cache hit % and refusal breakdown", () => {
    const row = (status, over = {}) => ({ status, total_ms: 1000, failure_stage: null, error_code: null, cache_hit: false, stage_ms: {}, issues: [], ...over });
    const s = summarizeRuns([
      row("success"), row("success", { cache_hit: true, total_ms: 50 }), row("degraded", { total_ms: 3000 }), row("failed", { failure_stage: "extract", error_code: "NO_PLACES_FOUND" }),
      row("rejected", { error_code: "DAILY_QUOTA_EXCEEDED", total_ms: 2 }), row("rejected", { error_code: "DAILY_QUOTA_EXCEEDED" }), row("rejected", { error_code: "RATE_LIMITED" }),
    ]);
    assert.equal(s.total, 7); assert.equal(s.attempted, 4); assert.equal(s.rejected, 3);
    assert.equal(s.completionPct, 75); assert.equal(s.cleanPct, 50); assert.equal(s.cacheHitPct, 25);
    assert.deepEqual(s.topRejections, [{ key: "DAILY_QUOTA_EXCEEDED", count: 2 }, { key: "RATE_LIMITED", count: 1 }]);
    assert.equal(s.topFailures.length, 1);
    assert.equal(summarizeRuns([row("rejected")]).completionPct, null, "no attempted runs -> no rate");
  });

})();
