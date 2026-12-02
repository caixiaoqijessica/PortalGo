// Throwaway verification for Phase 3 pure logic (compiled by tsc into ./out). No external services.
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const path = require("node:path");
const lib = path.join(require("../helpers/paths").OUT, "lib");

const A = require(path.join(lib, "experiments/assign.js"));
const C = require(path.join(lib, "experiments/config.js"));
const D = require(path.join(lib, "experiments/definitions.js"));
const S = require(path.join(lib, "experiments/store.js"));
const AN = require(path.join(lib, "experiments/analysis.js"));
const FT = require(path.join(lib, "feedback/types.js"));
const R = require(path.join(lib, "feedback/rice.js"));
const FS = require(path.join(lib, "feedback/summary.js"));
const V = require(path.join(lib, "visitor.js"));
const { RunTracker, runWithTracker, hashVisitor } = require(path.join(lib, "observability/run-tracker.js"));
const rec = require(path.join(lib, "observability/record.js"));

const { test } = require("node:test");
const subjects = (n) => Array.from({ length: n }, (_, i) => createHmac("sha256", "s").update(String(i)).digest("hex"));
const UUID = "123e4567-e89b-42d3-a456-426614174000";
const UUID2 = "223e4567-e89b-42d3-a456-426614174000";

(async () => {
  const subs = subjects(100_000);
  await test("deterministic and in range", () => {
    for (const s of subs.slice(0, 200)) { const b = A.bucketOf("email_gate", s); assert.equal(b, A.bucketOf("email_gate", s)); assert.ok(b >= 0 && b < 10000 && Number.isInteger(b)); }
  });
  await test("buckets are uniform (each decile within 1 point of 10 %)", () => {
    const deciles = new Array(10).fill(0);
    for (const s of subs) deciles[Math.floor(A.bucketOf("extraction_model", s) / 1000)]++;
    for (const d of deciles) assert.ok(Math.abs(d / subs.length - 0.1) < 0.01, deciles.join(","));
  });
  await test("treatment share matches the configured allocation (1 %, 10 %, 50 %, 90 %)", () => {
    for (const pct of [1, 10, 50, 90]) {
      const t = subs.filter((s) => A.variantFor("extraction_model", s, pct) === "treatment").length / subs.length;
      assert.ok(Math.abs(t - pct / 100) < 0.005, `${pct}% -> ${t}`);
    }
    assert.equal(subs.filter((s) => A.variantFor("email_gate", s, 0) === "treatment").length, 0, "0 % = nobody");
    assert.equal(subs.filter((s) => A.variantFor("email_gate", s, 100) === "treatment").length, subs.length, "100 % = everybody");
  });
  await test("ramping up only ADDS subjects to treatment (10 % ⊂ 25 % ⊂ 50 %), nobody flips back", () => {
    const at = (p) => new Set(subs.filter((s) => A.variantFor("vision_sampling", s, p) === "treatment"));
    const [a, b, c] = [at(10), at(25), at(50)];
    for (const s of a) assert.ok(b.has(s)); for (const s of b) assert.ok(c.has(s));
    assert.ok(a.size < b.size && b.size < c.size);
  });
  await test("different experiments are bucketed independently (joint share ≈ product)", () => {
    let both = 0;
    for (const s of subs) {
      const a = A.variantFor("extraction_model", s, 20) === "treatment", b = A.variantFor("vision_sampling", s, 20) === "treatment";
      if (a && b) both++;
    }
    assert.ok(Math.abs(both / subs.length - 0.04) < 0.005, String(both / subs.length));
    assert.notEqual(A.bucketOf("extraction_model", subs[1]), A.bucketOf("vision_sampling", subs[1]) + 0.5);
  });

  const cfg = {
    extraction_model: { treatmentPercent: 100, params: { model: "glm-x" } },
    vision_sampling: { treatmentPercent: 0, params: { intervalSec: 4, maxFrames: 10 } },
    email_gate: { treatmentPercent: 100, params: {} },
  };
  await test("omits experiments at 0 %, gives treatment its params and control none", () => {
    const all = A.assignAll(cfg, subs[0]);
    assert.deepEqual(Object.keys(all).sort(), ["email_gate", "extraction_model"]);
    assert.deepEqual(all.extraction_model, { variant: "treatment", params: { model: "glm-x" } });
    const ctrl = A.assignAll({ extraction_model: { treatmentPercent: 0.01, params: { model: "glm-x" } } }, subs[0]);
    assert.deepEqual(ctrl.extraction_model, { variant: "control", params: {} });
  });
  await test("`only` filters and `disabled` forces everyone out", () => {
    assert.deepEqual(Object.keys(A.assignAll(cfg, subs[0], { only: ["email_gate"] })), ["email_gate"]);
    assert.deepEqual(A.assignAll(cfg, subs[0], { disabled: true }), {});
    assert.deepEqual(A.assignAll({}, subs[0]), {});
  });
  await test("EXPERIMENTS_DISABLED env parsing", () => {
    for (const v of ["true", "1", "ON", " yes "]) assert.equal(C.experimentsDisabledByEnv({ EXPERIMENTS_DISABLED: v }), true, v);
    for (const v of [undefined, "", "false", "0"]) assert.equal(C.experimentsDisabledByEnv({ EXPERIMENTS_DISABLED: v }), false, String(v));
  });

  await test("percent: bounds, decimals, garbage", () => {
    const ok = (p, params) => C.validateSetting("email_gate", { treatmentPercent: p, params });
    for (const p of [0, 10, "25", 99.5, 100, 0.01]) assert.equal(ok(p).ok, true, String(p));
    for (const p of [-1, 100.1, "abc", NaN, "", null, 12.345]) assert.equal(ok(p).ok, false, String(p));
  });
  await test("a running experiment needs valid params; at 0 % they're optional but kept if valid", () => {
    const v = (pct, params) => C.validateSetting("vision_sampling", { treatmentPercent: pct, params });
    assert.equal(v(10, {}).ok, false);
    assert.equal(v(10, { intervalSec: 4 }).ok, false, "maxFrames missing");
    assert.equal(v(10, { intervalSec: 0, maxFrames: 10 }).ok, false, "below min");
    assert.equal(v(10, { intervalSec: 4.5, maxFrames: 10 }).ok, false, "not an integer");
    assert.equal(v(10, { intervalSec: 11, maxFrames: 10 }).ok, false, "above max");
    assert.deepEqual(v(10, { intervalSec: "4", maxFrames: "10" }).value.params, { intervalSec: 4, maxFrames: 10 });
    assert.equal(v(0, {}).ok, true); assert.deepEqual(v(0, { intervalSec: 3, maxFrames: 8 }).value.params, { intervalSec: 3, maxFrames: 8 });
    assert.equal(v(0, { intervalSec: 99, maxFrames: 8 }).ok, false, "invalid params are rejected even when off");
  });
  await test("model id must match the safe pattern (no injection through the model name)", () => {
    const v = (m) => C.validateSetting("extraction_model", { treatmentPercent: 10, params: { model: m } });
    for (const m of ["glm-4-air", "GLM_4.5", "a"]) assert.equal(v(m).ok, true, m);
    for (const m of ["", "has space", "a/b", "x;y", "<script>", "x".repeat(65), '"quoted"']) assert.equal(v(m).ok, false, m);
  });
  await test("note is trimmed and capped at 200; isRunning", () => {
    assert.equal(C.validateSetting("email_gate", { treatmentPercent: 5, note: "  " + "n".repeat(300) }).value.note.length, 200);
    assert.equal(C.validateSetting("email_gate", { treatmentPercent: 5, note: "   " }).value.note, undefined);
    assert.equal(C.isRunning({ treatmentPercent: 0.01, params: {} }), true); assert.equal(C.isRunning({ treatmentPercent: 0, params: {} }), false); assert.equal(C.isRunning(undefined), false);
  });

  const mem = (initial = {}) => ({ data: initial, reads: 0, writes: [], failRead: false,
    async read() { this.reads++; if (this.failRead) throw new Error("down"); return this.data; },
    async write(key, setting, previous, now, meta) { this.writes.push({ key, setting, previous, now, meta }); this.data = { ...this.data, [key]: setting }; } });
  await test("cached for 10 s, then re-read; read failure -> no experiments (control for all)", async () => {
    S.resetExperimentCache(); const st = mem({ email_gate: { treatmentPercent: 10, params: {} } });
    await S.getExperimentConfig(st, 1000); await S.getExperimentConfig(st, 5000); assert.equal(st.reads, 1);
    await S.getExperimentConfig(st, 1000 + S.EXPERIMENT_CACHE_MS + 1); assert.equal(st.reads, 2);
    S.resetExperimentCache(); st.failRead = true;
    assert.deepEqual(await S.getExperimentConfig(st, 99999999), {});
  });
  await test("updateExperiment validates, passes the previous value, and busts the cache", async () => {
    S.resetExperimentCache(); const st = mem({ email_gate: { treatmentPercent: 10, params: {} } });
    await S.getExperimentConfig(st, 1000);
    const bad = await S.updateExperiment(st, "email_gate", { treatmentPercent: 250 }, { actor: "alice" });
    assert.equal(bad.ok, false); assert.equal(st.writes.length, 0, "invalid change writes nothing");
    const good = await S.updateExperiment(st, "email_gate", { treatmentPercent: 25, note: "ramp" }, { actor: "alice", undoes: "audit-1" }, new Date("2026-12-03T00:00:00Z"));
    assert.equal(good.ok, true); assert.equal(st.writes[0].previous.treatmentPercent, 10); assert.equal(st.writes[0].setting.updatedAt, "2026-12-03T00:00:00.000Z");
    assert.deepEqual(st.writes[0].meta, { actor: "alice", undoes: "audit-1" }, "who made the change (and what it reverses) reaches the store");
    assert.equal((await S.getExperimentConfig(st, 1500)).email_gate.treatmentPercent, 25, "visible immediately");
    S.resetExperimentCache();
  });

  await test("only running experiments are recorded; params only for treatment", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok", subjectHash: "s", emailHash: null });
    t.setExperiments(A.assignAll({ extraction_model: { treatmentPercent: 100, params: { model: "glm-x" } }, email_gate: { treatmentPercent: 0.01, params: {} } }, subs[7]));
    const r = t.finish();
    assert.equal(r.experiments.extraction_model.variant, "treatment"); assert.deepEqual(r.experiments.extraction_model.params, { model: "glm-x" });
    assert.ok(!("vision_sampling" in r.experiments));
    assert.equal(r.subject_hash, "s"); assert.equal(r.email_hash, null); assert.equal(r.itinerary_id, null);
  });
  await test("subject_hash falls back to email_hash; itinerary_id comes from attributes", () => {
    const t = new RunTracker({ goal: "places", platform: "tiktok", emailHash: "e" }); t.setAttributes({ itinerary_id: UUID });
    const r = t.finish(); assert.equal(r.subject_hash, "e"); assert.equal(r.itinerary_id, UUID);
  });
  await test("experimentParam: treatment value, undefined for control / not running / outside a run", async () => {
    assert.equal(rec.experimentParam("extraction_model", "model"), undefined);
    const run = (assign) => { const t = new RunTracker({ goal: "places", platform: "x" }); t.setExperiments(assign); return runWithTracker(t, async () => rec.experimentParam("extraction_model", "model")); };
    assert.equal(await run({ extraction_model: { variant: "treatment", params: { model: "glm-x" } } }), "glm-x");
    assert.equal(await run({ extraction_model: { variant: "control", params: {} } }), undefined);
    assert.equal(await run({}), undefined);
  });
  await test("hashVisitor is namespaced (differs from the email hash of the same string)", () => {
    const { hashEmail } = require(path.join(lib, "observability/run-tracker.js"));
    assert.notEqual(hashVisitor(UUID), hashEmail(UUID)); assert.equal(hashVisitor(UUID), hashVisitor(UUID));
  });

  await test("compareProportions: known example", () => {
    const t = AN.compareProportions(80, 100, 90, 100); // 80 % vs 90 %
    assert.ok(Math.abs(t.diff - 0.1) < 1e-9); assert.ok(Math.abs(t.z - 1.9803) < 0.01, String(t.z)); assert.equal(t.significant, true);
    assert.ok(t.ciLow > 0 && t.ciHigh > t.diff);
    assert.equal(AN.compareProportions(80, 100, 82, 100).significant, false);
    assert.equal(AN.compareProportions(0, 0, 5, 10), null);
    assert.equal(AN.compareProportions(10, 10, 10, 10).z, 0, "no variance -> z 0, no NaN");
  });
  await test("requiredSampleSize: 80 % -> 85 % needs about 900 per arm; null for impossible inputs", () => {
    const n = AN.requiredSampleSize(0.8, 0.05); assert.ok(n >= 895 && n <= 915, String(n));
    assert.ok(AN.requiredSampleSize(0.5, 0.1) > 380 && AN.requiredSampleSize(0.5, 0.1) < 400);
    assert.equal(AN.requiredSampleSize(0.99, 0.05), null); assert.equal(AN.requiredSampleSize(0.5, 0), null); assert.equal(AN.requiredSampleSize(0, 0.1), null);
    assert.ok(AN.requiredSampleSize(0.8, 0.025) > 3 * AN.requiredSampleSize(0.8, 0.05), "halving the effect ~quadruples n");
  });
  await test("sampleRatioCheck: healthy split passes, broken split is flagged", () => {
    assert.equal(AN.sampleRatioCheck(900, 100, 10).mismatch, false);
    const bad = AN.sampleRatioCheck(700, 300, 10); assert.equal(bad.mismatch, true); assert.ok(bad.chi2 > 10.83);
    assert.equal(AN.sampleRatioCheck(5, 5, 10), null, "too few runs"); assert.equal(AN.sampleRatioCheck(500, 500, 0), null);
  });

  const run = (over) => ({ created_at: "2026-12-03T10:00:00Z", status: "success", mode: "live", cache_hit: false, used_vision: false, total_ms: 1000, places_extracted: 3, itinerary_id: null, experiments: null, ...over });
  const arm = (key, variant, over = {}) => run({ experiments: { [key]: { variant } }, ...over });
  await test("selectRuns: cache hits excluded from pipeline experiments but kept for email_gate; mock excluded; vision filter; since", () => {
    const rows = [arm("extraction_model", "control"), arm("extraction_model", "treatment", { cache_hit: true }), arm("extraction_model", "treatment", { mode: "mock" }),
      arm("extraction_model", "treatment", { created_at: "2026-12-01T00:00:00Z" }), arm("vision_sampling", "control"), arm("vision_sampling", "treatment", { used_vision: true }), arm("email_gate", "treatment", { cache_hit: true })];
    let s = AN.selectRuns(rows, "extraction_model"); assert.equal(s.control.length, 1); assert.equal(s.treatment.length, 1, "cache hit and mock dropped");
    s = AN.selectRuns(rows, "extraction_model", "2026-12-02T00:00:00Z"); assert.equal(s.treatment.length, 0, "older than the allocation change");
    s = AN.selectRuns(rows, "vision_sampling"); assert.equal(s.control.length, 0, "no vision -> excluded"); assert.equal(s.treatment.length, 1);
    s = AN.selectRuns(rows, "email_gate"); assert.equal(s.treatment.length, 1, "served-from-cache still counts");
  });
  await test("armStats: rates, latency, rejected split out, quality signals joined via itinerary id", () => {
    const runs = [run({ itinerary_id: UUID, total_ms: 1000 }), run({ itinerary_id: UUID2, status: "degraded", total_ms: 3000, places_extracted: 5 }), run({ status: "failed" }), run({ status: "rejected" })];
    const sig = [{ type: "rating", itinerary_id: UUID, rating: "up", kept_count: null, total_count: null }, { type: "rating", itinerary_id: UUID2, rating: "down", kept_count: null, total_count: null },
      { type: "export_outcome", itinerary_id: UUID, rating: null, kept_count: 2, total_count: 4 }, { type: "rating", itinerary_id: "other", rating: "up", kept_count: null, total_count: null }];
    const a = AN.armStats(runs, sig);
    assert.equal(a.n, 3); assert.equal(a.rejected, 1); assert.equal(a.completed, 2); assert.equal(a.completionPct, 66.7); assert.equal(a.cleanPct, 33.3);
    assert.equal(a.p50Ms, 2000); assert.equal(a.avgPlaces, 4);
    assert.equal(a.thumbsUp, 1); assert.equal(a.thumbsDown, 1); assert.equal(a.thumbsUpPct, 50); assert.equal(a.keptPct, 50); assert.equal(a.keptSamples, 1);
  });
  await test("analyzeExperiment: guardrail fires when treatment completes significantly less; SRM mismatch warned", () => {
    const rows = [];
    for (let i = 0; i < 400; i++) rows.push(arm("extraction_model", "control", { status: i < 340 ? "success" : "failed" })); // 85 %
    for (let i = 0; i < 100; i++) rows.push(arm("extraction_model", "treatment", { status: i < 60 ? "success" : "failed" })); // 60 %
    const r = AN.analyzeExperiment(rows, [], { key: "extraction_model", treatmentPercent: 20 });
    assert.equal(r.completion.significant, true); assert.ok(r.completion.diff < 0);
    assert.ok(r.warnings.some((w) => /rolling back/i.test(w))); assert.equal(r.srm.mismatch, false);
    const skewed = AN.analyzeExperiment(rows, [], { key: "extraction_model", treatmentPercent: 50 });
    assert.ok(skewed.warnings.some((w) => /Sample-ratio mismatch/.test(w)));
  });
  await test("analyzeExperiment: no overclaiming on small samples; p95 guardrail needs enough runs", () => {
    const small = AN.analyzeExperiment([arm("vision_sampling", "control", { used_vision: true }), arm("vision_sampling", "treatment", { used_vision: true, total_ms: 99999 })], [], { key: "vision_sampling", treatmentPercent: 50 });
    assert.equal(small.warnings.length, 0); assert.ok(small.notes.some((n) => /No significant difference|Not enough/.test(n)));
    assert.ok(small.notes.some((n) => /runs per arm/.test(n)));
    const slow = [];
    for (let i = 0; i < 40; i++) slow.push(arm("extraction_model", "control", { total_ms: 1000 })); for (let i = 0; i < 40; i++) slow.push(arm("extraction_model", "treatment", { total_ms: 2000 }));
    assert.ok(AN.analyzeExperiment(slow, [], { key: "extraction_model", treatmentPercent: 50 }).warnings.some((w) => /p95 latency is 100% higher/.test(w)));
    const empty = AN.analyzeExperiment([], [], { key: "email_gate", treatmentPercent: 0 }); assert.equal(empty.completion, null); assert.equal(empty.control.n, 0);
  });
  await test("definitions: every experiment is well-formed", () => {
    for (const k of D.EXPERIMENT_KEYS) { const d = D.EXPERIMENTS[k]; assert.equal(d.key, k); assert.ok(d.hypothesis.length > 20 && d.primaryMetric && d.controlDescription); assert.ok(d.guardrails.length >= 2); }
    assert.equal(D.isExperimentKey("email_gate"), true); assert.equal(D.isExperimentKey("__proto__"), false); assert.equal(D.isExperimentKey("toString"), false);
  });

  const fb = (o) => FT.parseFeedback({ visitorId: UUID, ...o });
  await test("rating: up/down, reasons filtered + deduped, only kept for thumbs-down", () => {
    const down = fb({ type: "rating", itineraryId: UUID2, rating: "down", reasons: ["wrong_places", "wrong_places", "nope", "too_slow"], comment: "  bad\n\tlist  " });
    assert.equal(down.ok, true); assert.deepEqual(down.value.reasons, ["wrong_places", "too_slow"]); assert.equal(down.value.comment, "bad list");
    assert.deepEqual(fb({ type: "rating", itineraryId: UUID2, rating: "up", reasons: ["wrong_places"] }).value.reasons, []);
    for (const bad of [{ rating: "meh" }, { rating: undefined }, { itineraryId: "x" }]) assert.equal(fb({ type: "rating", itineraryId: UUID2, rating: "up", ...bad }).ok, false);
  });
  await test("wrong_place: needs a place and a known reason; text is cleaned and capped", () => {
    const ok = fb({ type: "wrong_place", itineraryId: UUID2, placeName: "x".repeat(300), reason: "duplicate" });
    assert.equal(ok.ok, true); assert.equal(ok.value.placeName.length, 120);
    assert.equal(fb({ type: "wrong_place", itineraryId: UUID2, placeName: "A", reason: "bogus" }).ok, false);
    assert.equal(fb({ type: "wrong_place", itineraryId: UUID2, placeName: "  ", reason: "duplicate" }).ok, false);
  });
  await test("suggestion: free text 3–500 chars, control characters stripped, list id optional", () => {
    assert.equal(fb({ type: "suggestion", comment: "hi" }).ok, false);
    const ok = fb({ type: "suggestion", comment: "a".repeat(900) }); assert.equal(ok.value.comment.length, 500); assert.ok(!("itineraryId" in ok.value));
    assert.equal(fb({ type: "suggestion", comment: "bell\u0007 and\u0000nul" }).value.comment, "bell and nul");
  });
  await test("export_outcome: integers, 0 ≤ kept ≤ total ≤ 200, known method", () => {
    const base = { type: "export_outcome", itineraryId: UUID2, method: "kml" };
    assert.equal(fb({ ...base, keptCount: 3, totalCount: 5 }).ok, true); assert.equal(fb({ ...base, keptCount: 0, totalCount: 1 }).ok, true);
    for (const bad of [{ keptCount: 6, totalCount: 5 }, { keptCount: -1, totalCount: 5 }, { keptCount: 1.5, totalCount: 5 }, { keptCount: 1, totalCount: 0 }, { keptCount: 1, totalCount: 201 }, { keptCount: "1", totalCount: 5 }, { keptCount: 1, totalCount: 5, method: "email" }]) assert.equal(fb({ ...base, ...bad }).ok, false, JSON.stringify(bad));
  });
  await test("requires a visitor UUID; rejects non-objects and unknown types", () => {
    assert.equal(FT.parseFeedback({ type: "suggestion", comment: "hello" }).ok, false);
    assert.equal(FT.parseFeedback({ visitorId: "123", type: "suggestion", comment: "hello" }).ok, false);
    for (const b of [null, "x", 5, []]) assert.equal(FT.parseFeedback(b).ok, false);
    assert.equal(fb({ type: "delete_everything" }).ok, false);
    assert.equal(fb({ type: "rating", itineraryId: UUID2, rating: "up", __proto__: { admin: true }, status: "actioned" }).value.status, undefined, "unknown fields never pass through");
    assert.equal(V.isVisitorId(UUID), true); assert.equal(V.isVisitorId("nope"), false); assert.equal(V.isVisitorId(undefined), false);
  });
  await test("summarizeFeedback", () => {
    const rows = [{ type: "rating", rating: "up", reasons: [], reason: null, kept_count: null, total_count: null, status: "new" }, { type: "rating", rating: "down", reasons: ["wrong_places", "too_slow"], reason: null, kept_count: null, total_count: null, status: "new" },
      { type: "rating", rating: "down", reasons: ["wrong_places"], reason: null, kept_count: null, total_count: null, status: "triaged" }, { type: "wrong_place", rating: null, reasons: [], reason: "duplicate", kept_count: null, total_count: null, status: "new" },
      { type: "export_outcome", rating: null, reasons: [], reason: null, kept_count: 3, total_count: 4, status: "new" }, { type: "export_outcome", rating: null, reasons: [], reason: null, kept_count: 1, total_count: 4, status: "new" }];
    const s = FS.summarizeFeedback(rows);
    assert.equal(s.total, 6); assert.equal(s.thumbsUpPct, 33.3); assert.equal(s.topRatingReasons[0].key, "wrong_places"); assert.equal(s.topRatingReasons[0].count, 2);
    assert.equal(s.keptPct, 50); assert.equal(s.keptSamples, 2); assert.equal(s.newCount, 5); assert.equal(FS.summarizeFeedback([]).thumbsUpPct, null);
  });

  await test("riceScore = reach × impact × confidence ÷ effort, 2 decimals", () => {
    assert.equal(R.riceScore(1000, 2, 0.8, 4), 400); assert.equal(R.riceScore(100, 0.5, 0.5, 3), 8.33); assert.equal(R.riceScore(500, 1, 1, 0), 0);
  });
  await test("parseBacklogInput: scales enforced, theme slugged, bounds, ids", () => {
    const base = { title: "Cache place photos", reach: "1200", impact: "2", confidence: "0.8", effort: "2.5", status: "planned", theme: " Speed & Cost! " };
    const ok = R.parseBacklogInput(base); assert.equal(ok.ok, true); assert.equal(ok.value.theme, "speed-cost-"); assert.equal(ok.value.effort, 2.5); assert.equal(ok.value.reach, 1200);
    for (const bad of [{ title: "ab" }, { reach: "-1" }, { reach: "1.5" }, { impact: "4" }, { confidence: "0.9" }, { effort: "0" }, { effort: "999" }, { status: "done" }]) assert.equal(R.parseBacklogInput({ ...base, ...bad }).ok, false, JSON.stringify(bad));
    assert.equal(R.parseBacklogInput({ ...base, id: UUID }).value.id, UUID); assert.equal(R.parseBacklogInput({ ...base, id: "not-a-uuid" }).value.id, undefined);
  });

})();
