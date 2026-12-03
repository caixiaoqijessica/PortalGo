// The demo's synthetic data (lib/demo/seed.ts). Checks that it is well-formed, clearly synthetic,
// deterministic, and, using the app's OWN analysis code, that it tells the story the demo relies on.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;
const lib = (p) => require(path.join(out, "lib", p));

const { buildDemoData, buildIncident, loadDemoData } = lib("demo/seed.js");
const { MemoryFirestore } = lib("demo/memory-firestore.js");
const { MemorySupabase } = lib("demo/memory-supabase.js");
const { summarizeRuns } = lib("observability/stats.js");
const { evaluateAlerts } = lib("observability/alerts.js");
const G = lib("decisions/gates.js");
const A = lib("experiments/analysis.js");
const { planUndo } = lib("guardrails/undo.js");

const NOW = new Date("2026-12-02T15:00:00Z");
const DAY = 86_400_000;
const data = buildDemoData(NOW);
const live = data.runs.filter((r) => r.mode === "live");
const doc = (p) => data.docs.find(([k]) => k === p)?.[1];
const lastHour = (rows) => rows.filter((r) => Date.parse(r.created_at) >= NOW.getTime() - 3_600_000);

test("it is deterministic: the same seed and clock give the same data, a different seed does not", () => {
  const again = buildDemoData(NOW);
  assert.deepEqual(again.runs, data.runs); assert.deepEqual(again.feedback, data.feedback);
  assert.notDeepEqual(buildDemoData(NOW, 1).runs.slice(0, 5), data.runs.slice(0, 5));
});

test("it is the right size: about two weeks of a small product", () => {
  assert.ok(data.runs.length >= 400 && data.runs.length <= 800, `${data.runs.length} runs`);
  assert.ok(data.feedback.length >= 300, `${data.feedback.length} feedback rows`);
  assert.equal(data.backlog.length, 8); assert.equal(data.costRates.length, 7);
  const oldest = Math.min(...data.runs.map((r) => Date.parse(r.created_at)));
  assert.ok(oldest >= NOW.getTime() - 14 * DAY && oldest <= NOW.getTime() - 10 * DAY, "spans about 14 days");
  assert.ok(data.runs.every((r) => Date.parse(r.created_at) <= NOW.getTime()), "nothing from the future");
});

test("every run is well-formed and internally consistent", () => {
  const ids = new Set();
  for (const r of data.runs) {
    assert.ok(!ids.has(r.id), "unique id"); ids.add(r.id);
    assert.match(r.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(["success", "degraded", "failed", "rejected"].includes(r.status)); assert.ok(["live", "mock"].includes(r.mode));
    assert.ok(["tiktok", "instagram", "youtube"].includes(r.platform));
    assert.ok(Date.parse(r.finished_at) >= Date.parse(r.created_at), "finished after it started");
    assert.equal(r.total_ms, Date.parse(r.finished_at) - Date.parse(r.created_at));
    assert.equal(r.email_hash, null); assert.match(r.subject_hash, /^[0-9a-f]{64}$/);
    if (r.status === "failed") assert.ok(r.error_code && r.failure_stage && !r.itinerary_id, "failed runs say why and saved nothing");
    if (r.status === "success" || r.status === "degraded") assert.ok(!r.error_code);
    if (r.status === "rejected") assert.deepEqual([r.api_calls, r.issues], [{}, []], "a refusal did no paid work");
    if (r.cache_hit) assert.deepEqual(r.api_calls, {}, "a cache hit costs nothing");
    if (r.status === "degraded") assert.ok(r.issues.some((i) => i.code !== "UPSTREAM_RETRIED"), "degraded means a fallback was used");
  }
});

test("it is clearly SYNTHETIC: reserved-domain emails, made-up links, prices labelled illustrative", () => {
  const leads = data.docs.filter(([p]) => p.startsWith("leads/"));
  assert.equal(leads.length, 78); assert.ok(leads.every(([, l]) => /^demo\.user\d{3}@example\.invalid$/.test(l.email)));
  assert.ok(data.runs.every((r) => /demo\d{7}$/.test(r.video_url)), "video links are fake");
  for (const rate of data.costRates) if (rate.usd_per_call > 0) assert.match(rate.note, /ILLUSTRATIVE/);
  assert.equal(leads.filter(([, l]) => l.proWaitlist).length, 11);
});

test("the shape of a small real product: healthy, a believable failure rate, realistic latency, a mix of platforms", () => {
  const s = summarizeRuns(live);
  assert.ok(s.completionPct >= 86 && s.completionPct <= 96, `completion ${s.completionPct}`);
  assert.ok(s.cleanPct >= 70 && s.cleanPct <= 90, `clean ${s.cleanPct}`);
  assert.ok(s.cacheHitPct >= 8 && s.cacheHitPct <= 18, `cache ${s.cacheHitPct}`);
  assert.ok(s.p95Ms >= 30_000 && s.p95Ms <= 110_000, `p95 ${s.p95Ms}`);
  assert.ok(s.rejected / s.total >= 0.03 && s.rejected / s.total <= 0.12, "some refusals, not many");
  assert.ok(s.topFailures.length >= 3 && s.topFailures[0].key.includes("NO_PLACES_FOUND"), s.topFailures.map((f) => f.key).join(", "));
  const share = (p) => live.filter((r) => r.platform === p).length / live.length;
  assert.ok(share("tiktok") > share("instagram") && share("instagram") > 0.1 && share("youtube") > 0.1);
});

test("STORY: it opens on all-clear (a real sample in the last hour, nothing crossed)", () => {
  const hour = lastHour(data.runs);
  assert.ok(hour.filter((r) => r.mode === "live" && r.status !== "rejected").length >= 10, "enough runs for the rate rules to judge");
  const ev = evaluateAlerts({ runs: hour, budget: { used: 118, limit: 300 }, health: { status: "ok" } });
  assert.deepEqual(ev, { alerts: [], skipped: [] });
});

test("STORY: the replayable incident fires exactly one warning, naming the real error code", () => {
  const incident = buildIncident(NOW);
  assert.equal(incident.length, 14);
  for (const r of incident) {
    assert.equal(r.status, "degraded"); assert.equal(r.mode, "live");
    assert.ok(r.issues.some((i) => i.code === "GEOCODE_DENIED"));
    assert.ok(Date.parse(r.created_at) > NOW.getTime() - 12 * 60_000, "recent enough to be inside the alert window");
  }
  assert.equal(new Set(incident.map((r) => r.subject_hash)).size, 14, "distinct visitors");
  const ev = evaluateAlerts({ runs: [...lastHour(data.runs), ...incident], budget: { used: 118, limit: 300 }, health: { status: "ok" } });
  assert.deepEqual(ev.alerts.map((a) => [a.key, a.severity]), [["config_regression", "warning"]]);
  assert.match(ev.alerts[0].detail, /GEOCODE_DENIED in 14 runs/);
});

test("STORY: the decision gates say 'not yet' for accounts, with one payments signal met", () => {
  const activity = data.runs.map((r) => ({ subject_hash: r.subject_hash, status: r.status, mode: r.mode, cache_hit: r.cache_hit, api_calls: r.api_calls }));
  const repeat = G.repeatUseGate(activity);
  assert.equal(repeat.status, "not_met"); assert.ok(parseFloat(repeat.value) >= 10 && parseFloat(repeat.value) <= 17, `repeat use ${repeat.value}, clearly short of 20%`);
  const survey = data.feedback.filter((f) => f.type === "pmf" || f.type === "price_interest");
  assert.equal(G.pmfGate(survey).status, "not_met");
  const table = G.priceInterestTable(survey);
  assert.deepEqual(table.map((t) => t.priceUsd), [3, 5, 8]); assert.ok(table.every((t) => t.n >= 30), "enough answers per price");
  assert.equal(G.priceGate(table, 5).status, "met");
  assert.ok(table[0].yesPct > table[1].yesPct && table[1].yesPct > table[2].yesPct, "interest falls as the price rises");
  assert.equal(G.waitlistGate(11).status, "not_met");
});

test("STORY: two experiments are running, their arms follow the real bucketing, and the page can analyse them", () => {
  const config = doc("config/experiments");
  assert.deepEqual([config.email_gate.treatmentPercent, config.extraction_model.treatmentPercent, config.extraction_model.params], [20, 10, { model: "glm-4-air" }]);
  const arms = (key) => live.filter((r) => r.experiments[key]);
  const sixDaysAgo = NOW.getTime() - 6 * DAY; const threeDaysAgo = NOW.getTime() - 3 * DAY;
  assert.ok(arms("email_gate").every((r) => Date.parse(r.created_at) >= sixDaysAgo), "no arm before the experiment started");
  assert.ok(arms("extraction_model").every((r) => Date.parse(r.created_at) >= threeDaysAgo));
  assert.ok(arms("vision_sampling").length === 0, "an experiment that is off leaves no trace");

  const signals = data.feedback.filter((f) => ["rating", "export_outcome"].includes(f.type)).map((f) => ({ type: f.type, itinerary_id: f.itinerary_id, rating: f.rating ?? null, kept_count: f.kept_count ?? null, total_count: f.total_count ?? null }));
  for (const key of ["email_gate", "extraction_model"]) {
    const r = A.analyzeExperiment(live, signals, { key, treatmentPercent: config[key].treatmentPercent, since: config[key].updatedAt });
    assert.ok(r.control.n > 30 && r.treatment.n > 5, `${key}: control ${r.control.n}, treatment ${r.treatment.n}`);
    assert.ok(r.notes.length > 0);
  }
  const treatment = arms("extraction_model").filter((r) => r.experiments.extraction_model.variant === "treatment");
  assert.ok(treatment.length > 0 && treatment.every((r) => r.experiments.extraction_model.params.model === "glm-4-air"), "treatment carries its parameters");
});

test("feedback is realistic and cross-linked: valid kinds, real run ids, real backlog ids, partly triaged", () => {
  const itineraries = new Set(data.runs.map((r) => r.itinerary_id).filter(Boolean));
  const backlogIds = new Set(data.backlog.map((b) => b.id));
  const kinds = new Set();
  for (const f of data.feedback) {
    kinds.add(f.type);
    assert.ok(["rating", "wrong_place", "suggestion", "export_outcome", "pmf", "price_interest"].includes(f.type));
    assert.match(f.visitor_hash, /^[0-9a-f]{64}$/);
    if (["rating", "wrong_place", "export_outcome"].includes(f.type)) assert.ok(itineraries.has(f.itinerary_id), "points at a real list");
    if (f.backlog_id) assert.ok(backlogIds.has(f.backlog_id));
    if (f.type === "rating") assert.ok(f.rating === "up" || (f.rating === "down" && f.reasons.length >= 1));
    if (f.type === "export_outcome") assert.ok(f.kept_count >= 1 && f.kept_count <= f.total_count && ["kml", "copy", "tabs"].includes(f.method));
  }
  assert.equal(kinds.size, 6);
  const status = (s) => data.feedback.filter((f) => f.type !== "pmf" && f.type !== "price_interest" && f.type !== "export_outcome" && f.status === s).length;
  assert.ok(status("new") > 0 && status("triaged") > 0 && status("actioned") > 0, "a triage queue with something in every state");
  assert.ok(data.feedback.some((f) => f.backlog_id), "some feedback is linked to the backlog");
});

test("backlog items carry the RICE inputs, and the database column computes the score", () => {
  const db = new MemorySupabase(); loadDemoData(new MemoryFirestore(), db, data);
  return db.from("backlog_items").select("title,rice_score,reach,impact,confidence,effort").order("rice_score", { ascending: false }).then(({ data: rows }) => {
    assert.equal(rows.length, 8); assert.ok(rows.every((r) => r.rice_score > 0));
    assert.equal(rows[0].rice_score, Math.round(((rows[0].reach * rows[0].impact * rows[0].confidence) / rows[0].effort) * 100) / 100);
    assert.deepEqual(rows.map((r) => r.rice_score), [...rows.map((r) => r.rice_score)].sort((a, b) => b - a));
  });
});

test("the change history is consistent with the live config, so Undo is offered where it should be, and only there", () => {
  const entries = data.docs.filter(([p]) => p.startsWith("admin_audit/")).map(([p, d]) => ({ id: p.split("/")[1], ...d })).sort((a, b) => b.at.localeCompare(a.at));
  assert.equal(entries.length, 5); assert.ok(entries.every((e) => ["alice", "bob"].includes(e.actor) && e.note && e.target && e.before !== undefined && e.after));
  // The app maps the stored flag ("generationEnabled") to { enabled }; do the same here.
  const runtime = doc("config/runtime");
  const current = { generation: { enabled: runtime.generationEnabled, until: runtime.until ?? undefined }, experiments: doc("config/experiments") };
  const ok = (id) => planUndo(id, entries, current).ok;
  assert.equal(ok("demo-a5"), true, "latest kill-switch change"); assert.equal(ok("demo-a2"), true, "latest email-gate change"); assert.equal(ok("demo-a3"), true, "latest model change");
  assert.equal(ok("demo-a4"), false, "an older kill-switch change"); assert.equal(ok("demo-a1"), false, "an older email-gate change");
});

test("counters match the run log: today's budget use is today's real work", () => {
  const todayStart = Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate());
  const expected = live.filter((r) => r.status !== "rejected" && !r.cache_hit && Date.parse(r.created_at) >= todayStart).length;
  const key = `usage_counters/global_${NOW.toISOString().slice(0, 10).replaceAll("-", "")}`;
  assert.equal(doc(key).count, expected);
  assert.ok(data.docs.filter(([p]) => p.startsWith("metric_counters/list_remote_open_")).length === 28);
});

test("loadDemoData puts everything where the app looks for it", async () => {
  const fs = new MemoryFirestore(); const sb = new MemorySupabase(); loadDemoData(fs, sb, data);
  assert.equal((await sb.from("generation_runs").select("id", { count: "exact", head: true })).count, data.runs.length);
  assert.equal((await sb.from("feedback_events").select("id", { count: "exact", head: true })).count, data.feedback.length);
  assert.ok(fs.docs.has("config/experiments") && fs.docs.has("config/runtime"));
  assert.equal((await fs.collection("leads").where("proWaitlist", "==", true).count().get()).data().count, 11);
});

test("the incident can be replayed any number of times without colliding with itself", () => {
  const a = buildIncident(new Date("2026-12-02T15:00:00Z")); const b = buildIncident(new Date("2026-12-02T15:00:01Z"));
  assert.equal(new Set([...a, ...b].map((r) => r.id)).size, 28, "distinct run ids");
});

test("THE STORY DOES NOT DEPEND ON WHEN THE DEMO IS STARTED: 40 different clock times, same conclusions", () => {
  for (let i = 0; i < 40; i++) {
    const now = new Date(Date.UTC(2026, 11, 2 + Math.floor(i / 5), (i * 7) % 24, (i * 17) % 60, (i * 11) % 60));
    const d = buildDemoData(now);
    const label = now.toISOString();
    const hour = d.runs.filter((r) => Date.parse(r.created_at) >= now.getTime() - 3_600_000);
    assert.deepEqual(evaluateAlerts({ runs: hour, budget: { used: 100, limit: 300 }, health: { status: "ok" } }), { alerts: [], skipped: [] }, `opens on all-clear at ${label}`);
    assert.ok(hour.filter((r) => r.mode === "live" && r.status !== "rejected").length >= 10, `${label}: enough runs for the rate rules`);
    const act = d.runs.map((r) => ({ subject_hash: r.subject_hash, status: r.status, mode: r.mode, cache_hit: r.cache_hit, api_calls: r.api_calls }));
    const repeat = parseFloat(G.repeatUseGate(act).value);
    assert.ok(repeat >= 10 && repeat <= 17, `${label}: repeat use ${repeat}`);
    const survey = d.feedback.filter((f) => f.type === "pmf" || f.type === "price_interest");
    assert.equal(G.pmfGate(survey).status, "not_met", label); assert.equal(G.priceGate(G.priceInterestTable(survey), 5).status, "met", label);
    const completion = summarizeRuns(d.runs.filter((r) => r.mode === "live")).completionPct;
    assert.ok(completion >= 85 && completion <= 97, `${label}: completion ${completion}`);
    const withIncident = evaluateAlerts({ runs: [...hour, ...buildIncident(now)], budget: { used: 100, limit: 300 }, health: { status: "ok" } });
    assert.deepEqual(withIncident.alerts.map((a) => a.key), ["config_regression"], `${label}: the incident is exactly one warning`);
  }
});

test("the incident is reliable: across 300 clock times every replayed run carries the geocoding error (never fails at random)", () => {
  for (let i = 0; i < 300; i++) {
    const now = new Date(Date.UTC(2026, 11, 2, 0, 0, 0) + i * 97_000);
    const runs = buildIncident(now);
    assert.equal(runs.length, 14);
    for (const r of runs) {
      assert.equal(r.status, "degraded", `${now.toISOString()}: a scripted run must not fail`);
      assert.ok(r.issues.some((x) => x.code === "GEOCODE_DENIED"), now.toISOString());
      assert.equal(r.cache_hit, false); assert.equal(r.mode, "live");
    }
  }
});

test("the healthy last hour is reliable too: across 300 clock times every baseline run completes, with no alert-worthy fallback", () => {
  for (let i = 0; i < 300; i++) {
    const now = new Date(Date.UTC(2026, 11, 2, 0, 0, 0) + i * 211_000);
    const hour = buildDemoData(now).runs.filter((r) => Date.parse(r.created_at) >= now.getTime() - 3_600_000);
    assert.equal(hour.length, 15, now.toISOString());
    for (const r of hour) {
      assert.ok(r.status === "success" || r.status === "degraded", `${now.toISOString()}: ${r.status}`);
      assert.ok(r.mode === "live" && !r.issues.some((x) => ["GEOCODE_DENIED", "PLACES_ENRICH_FAILED", "PLATFORM_PARSE_FAILED"].includes(x.code)));
    }
  }
});
