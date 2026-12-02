// Alert rules and notification planning (lib/observability/alerts.ts). Pure: no I/O.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const A = require(path.join(require("../helpers/paths").OUT, "lib/observability/alerts.js"));

const NOW = new Date("2026-12-02T12:00:00Z");
const minutes = (n) => new Date(NOW.getTime() + n * 60_000);

function run(over = {}) {
  return { status: "success", mode: "live", total_ms: 30_000, failure_stage: null, error_code: null, cache_hit: false, stage_ms: {}, issues: [], ...over };
}
const many = (n, over) => Array.from({ length: n }, () => run(over));
const failed = (code = "LLM_REQUEST_FAILED", stage = "extract") => run({ status: "failed", failure_stage: stage, error_code: code });
const withIssue = (code, over = {}) => run({ status: "degraded", issues: [{ stage: "geocode", code, count: 1 }], ...over });
const OK_HEALTH = { status: "ok" };
const inputs = (over = {}) => ({ runs: [], budget: { used: 0, limit: 300 }, health: OK_HEALTH, ...over });
const keys = (ev) => ev.alerts.map((a) => a.key);

test("a healthy hour raises nothing", () => {
  const ev = A.evaluateAlerts(inputs({ runs: many(20) }));
  assert.deepEqual(ev, { alerts: [], skipped: [] });
});

test("completion below 80 % over at least 10 attempted runs is critical, and names the top failure", () => {
  const runs = [...many(7), ...Array.from({ length: 3 }, () => failed("PLATFORM_BLOCKED", "caption"))]; // 70 %
  const ev = A.evaluateAlerts(inputs({ runs }));
  assert.deepEqual(keys(ev).filter((k) => k === "completion_low"), ["completion_low"]);
  const a = ev.alerts.find((x) => x.key === "completion_low");
  assert.equal(a.severity, "critical");
  assert.match(a.detail, /70% of 10 live runs/); assert.match(a.detail, /caption · PLATFORM_BLOCKED \(3\)/);
});

test("completion boundary: exactly 80 % is fine, just below is not; degraded still counts as completed", () => {
  assert.deepEqual(keys(A.evaluateAlerts(inputs({ runs: [...many(8), ...Array.from({ length: 2 }, () => failed())] }))), []);
  assert.deepEqual(keys(A.evaluateAlerts(inputs({ runs: [...many(7), ...many(1, { status: "degraded" }), ...Array.from({ length: 2 }, () => failed())] }))), []);
  assert.ok(keys(A.evaluateAlerts(inputs({ runs: [...many(7), ...Array.from({ length: 3 }, () => failed())] }))).includes("completion_low"));
});

test("rate rules need a minimum sample: 2 failures in 2 runs is not an incident", () => {
  const ev = A.evaluateAlerts(inputs({ runs: [failed(), failed()] }));
  assert.deepEqual(ev.alerts, []);
  const nine = A.evaluateAlerts(inputs({ runs: many(9, { status: "failed", error_code: "PLATFORM_PARSE_FAILED", failure_stage: "caption" }) }));
  assert.deepEqual(nine.alerts.filter((x) => x.key !== "config_regression"), [], "9 attempted runs is below the minimum of 10");
});

test("demo runs and refused runs are not part of the reliability sample", () => {
  const demo = A.evaluateAlerts(inputs({ runs: many(20, { mode: "mock", status: "failed", error_code: "INTERNAL_ERROR" }) }));
  assert.deepEqual(demo.alerts, []);
  const refused = A.evaluateAlerts(inputs({ runs: [...many(10), ...many(30, { status: "rejected", error_code: "DAILY_QUOTA_EXCEEDED" })] }));
  assert.deepEqual(refused.alerts, [], "refusals by a quota are the system working, not failing");
});

test("scraper failing: more than 20 % of runs hit PLATFORM_PARSE_FAILED, as the error or as a fallback issue", () => {
  const asError = [...many(7), ...many(3, { status: "failed", error_code: "PLATFORM_PARSE_FAILED", failure_stage: "caption" })];
  assert.ok(keys(A.evaluateAlerts(inputs({ runs: asError }))).includes("scraper_failing"));
  const asIssue = [...many(7), ...Array.from({ length: 3 }, () => withIssue("PLATFORM_PARSE_FAILED"))];
  assert.ok(keys(A.evaluateAlerts(inputs({ runs: asIssue }))).includes("scraper_failing"));
  const exactly20 = [...many(8), ...many(2, { status: "failed", error_code: "PLATFORM_PARSE_FAILED", failure_stage: "caption" })];
  assert.ok(!keys(A.evaluateAlerts(inputs({ runs: exactly20 }))).includes("scraper_failing"), "20 % is not above 20 %");
});

test("config regression: a single GEOCODE_DENIED or PLACES_ENRICH_FAILED is enough, with counts", () => {
  const ev = A.evaluateAlerts(inputs({ runs: [...many(3), withIssue("GEOCODE_DENIED"), withIssue("GEOCODE_DENIED"), withIssue("PLACES_ENRICH_FAILED")] }));
  const a = ev.alerts.find((x) => x.key === "config_regression");
  assert.ok(a); assert.equal(a.severity, "warning");
  assert.match(a.detail, /GEOCODE_DENIED in 2 runs/); assert.match(a.detail, /PLACES_ENRICH_FAILED in 1 run\b/);
  assert.ok(!keys(A.evaluateAlerts(inputs({ runs: [withIssue("GEOCODE_NO_RESULT")] }))).includes("config_regression"), "other geocode issues are not config problems");
});

test("users turned away: any CAPACITY_REACHED or GUARDRAIL_CHECK_FAILED; ordinary quota refusals don't count", () => {
  const rejected = (code) => run({ status: "rejected", error_code: code });
  const ev = A.evaluateAlerts(inputs({ runs: [rejected("CAPACITY_REACHED"), rejected("GUARDRAIL_CHECK_FAILED"), rejected("GUARDRAIL_CHECK_FAILED")] }));
  const a = ev.alerts.find((x) => x.key === "users_turned_away");
  assert.ok(a); assert.match(a.detail, /3 requests were refused/);
  for (const code of ["DAILY_QUOTA_EXCEEDED", "RATE_LIMITED", "GENERATION_PAUSED"]) {
    assert.ok(!keys(A.evaluateAlerts(inputs({ runs: [rejected(code)] }))).includes("users_turned_away"), code);
  }
});

test("latency: p95 above 120 s over at least 10 completed runs", () => {
  const slow = [...many(8, { total_ms: 20_000 }), ...many(4, { total_ms: 200_000 })];
  const a = A.evaluateAlerts(inputs({ runs: slow })).alerts.find((x) => x.key === "latency_high");
  assert.ok(a); assert.match(a.detail, /p95 end-to-end latency is 200s/);
  assert.ok(!keys(A.evaluateAlerts(inputs({ runs: many(12, { total_ms: 119_000 }) }))).includes("latency_high"));
  assert.ok(!keys(A.evaluateAlerts(inputs({ runs: many(9, { total_ms: 300_000 }) }))).includes("latency_high"), "9 completed runs is too few");
});

test("budget burn: above 80 % of the daily budget; 80 % exactly is fine; a zero limit is ignored", () => {
  const burn = (used, limit) => keys(A.evaluateAlerts(inputs({ budget: { used, limit } }))).includes("budget_burn");
  assert.equal(burn(241, 300), true); assert.equal(burn(240, 300), false); assert.equal(burn(300, 300), true); assert.equal(burn(5, 0), false);
  const a = A.evaluateAlerts(inputs({ budget: { used: 270, limit: 300 } })).alerts.find((x) => x.key === "budget_burn");
  assert.match(a.detail, /270 of 300 runs used today \(90%/);
});

test("health: degraded is a warning, unavailable is critical, ok is quiet, with the reason", () => {
  const ev = (health) => A.evaluateAlerts(inputs({ health })).alerts.find((x) => x.key === "health_not_ok");
  assert.equal(ev({ status: "ok" }), undefined);
  assert.equal(ev({ status: "degraded", reason: "AI key is missing." }).severity, "warning");
  const down = ev({ status: "unavailable", reason: "Firebase is not configured." });
  assert.equal(down.severity, "critical"); assert.match(down.detail, /unavailable.*Firebase/);
});

test("data we couldn't read is reported as skipped, never as all clear", () => {
  const noRuns = A.evaluateAlerts(inputs({ runs: null }));
  assert.deepEqual(noRuns.skipped.sort(), ["completion_low", "config_regression", "latency_high", "scraper_failing", "users_turned_away"]);
  assert.deepEqual(noRuns.alerts, []);
  const noBudget = A.evaluateAlerts(inputs({ budget: null }));
  assert.deepEqual(noBudget.skipped, ["budget_burn"]);
  const noHealth = A.evaluateAlerts(inputs({ health: null }));
  assert.deepEqual(noHealth.alerts, []);
});

test("several things wrong at once are all reported, and details carry no personal data", () => {
  const runs = [...many(5), ...many(5, { status: "failed", error_code: "PLATFORM_PARSE_FAILED", failure_stage: "caption", video_url: "https://example.com/private", email_hash: "x" })];
  const ev = A.evaluateAlerts(inputs({ runs, budget: { used: 290, limit: 300 }, health: { status: "degraded", reason: "AI key is missing." } }));
  assert.deepEqual(keys(ev).sort(), ["budget_burn", "completion_low", "health_not_ok", "scraper_failing"]);
  for (const a of ev.alerts) assert.ok(!/example\.com|@|email|https?:/.test(a.detail), a.detail);
});

// ---------- notification planning ----------

const alert = (key, severity = "warning") => ({ key, severity, title: A.ALERT_TITLES[key], detail: `${key} detail` });
const plan = (active, prev = {}, now = NOW, opts) => A.planNotifications(active, prev, now, opts);

test("a new alert is announced once, and remembered", () => {
  const p = plan([alert("budget_burn")]);
  assert.deepEqual(p.notify.map((a) => a.key), ["budget_burn"]);
  assert.deepEqual(p.nextState.budget_burn, { since: NOW.toISOString(), streak: 1, lastNotifiedAt: NOW.toISOString() });
  assert.deepEqual(p.resolved, []);
});

test("the same alert on the next check is not announced again", () => {
  const first = plan([alert("budget_burn")]);
  const second = plan([alert("budget_burn")], first.nextState, minutes(5));
  assert.deepEqual(second.notify, []);
  assert.equal(second.nextState.budget_burn.streak, 2);
  assert.equal(second.nextState.budget_burn.since, NOW.toISOString(), "episode start is kept");
  assert.equal(second.nextState.budget_burn.lastNotifiedAt, NOW.toISOString(), "last notification time is kept");
});

test("a long-running alert is repeated as a reminder after the interval, not before", () => {
  const first = plan([alert("budget_burn")]);
  assert.deepEqual(plan([alert("budget_burn")], first.nextState, minutes(359)).notify, []);
  const reminder = plan([alert("budget_burn")], first.nextState, minutes(360));
  assert.deepEqual(reminder.notify.map((a) => a.key), ["budget_burn"]);
  assert.equal(reminder.nextState.budget_burn.lastNotifiedAt, minutes(360).toISOString());
  assert.deepEqual(plan([alert("budget_burn")], first.nextState, minutes(60), { reminderMinutes: 60 }).notify.map((a) => a.key), ["budget_burn"], "interval is configurable");
});

test("when an announced alert clears, the end is announced once and the state is dropped", () => {
  const first = plan([alert("completion_low", "critical")]);
  const cleared = plan([], first.nextState, minutes(10));
  assert.deepEqual(cleared.resolved, [{ key: "completion_low", title: A.ALERT_TITLES.completion_low, since: NOW.toISOString() }]);
  assert.deepEqual(cleared.nextState, {});
  assert.deepEqual(plan([], cleared.nextState, minutes(15)).resolved, [], "and not again");
});

test("an alert that was never announced is dropped silently when it clears", () => {
  const first = plan([alert("health_not_ok")]); // needs 2 checks, so not announced yet
  assert.deepEqual(first.notify, []);
  const cleared = plan([], first.nextState, minutes(5));
  assert.deepEqual(cleared.resolved, []); assert.deepEqual(cleared.nextState, {});
});

test("health must fail twice in a row before anyone is told; other alerts don't wait", () => {
  const one = plan([alert("health_not_ok", "critical"), alert("budget_burn")]);
  assert.deepEqual(one.notify.map((a) => a.key), ["budget_burn"]);
  assert.equal(one.nextState.health_not_ok.lastNotifiedAt, undefined);
  const two = plan([alert("health_not_ok", "critical")], one.nextState, minutes(5));
  assert.deepEqual(two.notify.map((a) => a.key), ["health_not_ok"]);
  assert.equal(two.nextState.health_not_ok.since, NOW.toISOString(), "episode began at the first failure");
});

test("a flapping health check that recovers between checks never notifies", () => {
  let state = {}; let sent = 0;
  for (const bad of [true, false, true, false, true, false]) {
    const p = plan(bad ? [alert("health_not_ok")] : [], state, minutes(sent++ * 5));
    assert.deepEqual(p.notify, []); state = p.nextState;
  }
});

test("rules whose data was unavailable keep their state: no false 'resolved'", () => {
  const first = plan([alert("completion_low", "critical")]);
  const blind = plan([], first.nextState, minutes(5), { skipped: ["completion_low"] });
  assert.deepEqual(blind.resolved, []);
  assert.deepEqual(blind.nextState.completion_low, first.nextState.completion_low);
  const later = plan([], blind.nextState, minutes(10));
  assert.equal(later.resolved.length, 1, "once we can see again and it's gone, it resolves");
});

test("revertUnsent: a message that wasn't delivered leaves everything looking unsent", () => {
  const prev = plan([alert("budget_burn")]).nextState; // announced earlier
  const p = plan([alert("budget_burn"), alert("completion_low", "critical")], prev, minutes(400)); // reminder + new
  assert.equal(p.notify.length, 2);
  const state = A.revertUnsent(p, prev);
  assert.equal(state.completion_low.lastNotifiedAt, undefined, "new alert still counts as unannounced");
  assert.equal(state.budget_burn.lastNotifiedAt, NOW.toISOString(), "reminder timer is back where it was");
  assert.equal(state.completion_low.streak, 1);
  // and the next attempt announces both again
  assert.equal(plan([alert("budget_burn"), alert("completion_low", "critical")], state, minutes(405)).notify.length, 2);
});

test("revertUnsent also restores an announced end that wasn't delivered", () => {
  const prev = plan([alert("completion_low", "critical")]).nextState;
  const p = plan([], prev, minutes(10));
  assert.equal(p.resolved.length, 1);
  const state = A.revertUnsent(p, prev);
  assert.deepEqual(state.completion_low, prev.completion_low);
  assert.equal(plan([], state, minutes(15)).resolved.length, 1, "retried next time");
});

test("formatNotification: severity marker, detail, console link only for new alerts, resolution line", () => {
  const text = A.formatNotification({ notify: [alert("completion_low", "critical"), alert("budget_burn")], resolved: [] }, "https://example.test/admin/runs");
  assert.match(text, /^🔴 PortalGo: Completion rate is low\ncompletion_low detail\n🟠 PortalGo: Daily run budget is nearly used up\nbudget_burn detail\nConsole: https:\/\/example\.test\/admin\/runs$/);
  const resolved = A.formatNotification({ notify: [], resolved: [{ key: "completion_low", title: A.ALERT_TITLES.completion_low, since: "2026-12-02T11:05:00.000Z" }] }, "https://example.test/admin/runs");
  assert.equal(resolved, "🟢 PortalGo: resolved, completion rate is low (since 2026-12-02 11:05 UTC)");
  assert.ok(!A.formatNotification({ notify: [alert("budget_burn")], resolved: [] }).includes("Console:"), "no link without a URL");
});

test("sanitizeAlertState survives garbage and keeps only valid known entries", () => {
  assert.deepEqual(A.sanitizeAlertState(null), {}); assert.deepEqual(A.sanitizeAlertState("x"), {}); assert.deepEqual(A.sanitizeAlertState([]), {});
  const s = A.sanitizeAlertState({
    budget_burn: { since: "2026-12-02T10:00:00Z", streak: 3, lastNotifiedAt: "2026-12-02T10:00:00Z" },
    completion_low: { since: "not a date", streak: 2 },
    latency_high: { since: "2026-12-02T10:00:00Z", streak: -4, lastNotifiedAt: "garbage" },
    made_up_alert: { since: "2026-12-02T10:00:00Z", streak: 1 },
    updatedAt: "2026-12-02T10:00:00Z",
  });
  assert.deepEqual(Object.keys(s).sort(), ["budget_burn", "latency_high"]);
  assert.equal(s.latency_high.streak, 1); assert.equal(s.latency_high.lastNotifiedAt, undefined);
  assert.equal(s.budget_burn.streak, 3);
});

test("every rule has a neutral subject for 'not judged' lists, distinct from its problem-statement title", () => {
  for (const key of A.ALERT_KEYS) {
    assert.ok(A.ALERT_SUBJECTS[key], key);
    assert.notEqual(A.ALERT_SUBJECTS[key], A.ALERT_TITLES[key], key);
    assert.ok(!/\b(is|are|can't|being|low|slow|nearly|rejected)\b/i.test(A.ALERT_SUBJECTS[key]), `${key}: "${A.ALERT_SUBJECTS[key]}" reads like a problem`);
  }
  assert.deepEqual(Object.keys(A.ALERT_SUBJECTS).sort(), [...A.ALERT_KEYS].sort(), "no stale or missing subjects");
});
