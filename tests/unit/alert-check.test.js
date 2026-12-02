// The alert check flow (lib/observability/alert-check.ts) with every external dependency faked:
// what gets sent, what is remembered, and what happens when sources, state or the webhook fail.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");

const out = require("../helpers/paths").OUT;
const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks } = require("../helpers/mocks");
installMocks({ db: new FakeDb() });

const C = require(path.join(out, "lib/observability/alert-check.js"));

const NOW = new Date("2026-12-02T12:00:00Z");
const minutes = (n) => new Date(NOW.getTime() + n * 60_000);
const ok = (over = {}) => ({ status: "success", mode: "live", total_ms: 30_000, failure_stage: null, error_code: null, cache_hit: false, stage_ms: {}, issues: [], ...over });
const many = (n, over) => Array.from({ length: n }, () => ok(over));
const BAD_HOUR = [...many(5), ...many(5, { status: "failed", failure_stage: "caption", error_code: "PLATFORM_BLOCKED" })]; // 50 %
const GOOD_HOUR = many(12);

class MemState {
  constructor(initial = {}) { this.value = initial; this.writes = 0; this.failRead = false; this.failWrite = false; }
  async read() { if (this.failRead) throw new Error("firestore down"); return structuredClone(this.value); }
  async write(s) { if (this.failWrite) throw new Error("firestore down"); this.writes++; this.value = structuredClone(s); }
}

function harness({ runs = GOOD_HOUR, budget = { used: 10, limit: 300 }, health = { status: "ok" }, state = new MemState(), webhook = true } = {}) {
  const h = { runs, budget, health, state, sent: [], failSend: false, now: NOW };
  h.deps = () => ({
    loadRuns: async () => (typeof h.runs === "function" ? h.runs() : h.runs),
    loadBudget: async () => (typeof h.budget === "function" ? h.budget() : h.budget),
    health: () => h.health,
    state: h.state,
    send: webhook ? async (text) => { if (h.failSend) throw new Error("The webhook answered HTTP 500."); h.sent.push(text); } : null,
    consoleUrl: "https://example.test/admin/runs",
    now: h.now,
  });
  h.check = (at) => { h.now = at ?? h.now; return C.runAlertCheck(h.deps()); };
  return h;
}

test("all clear: nothing sent, report says so, nothing remembered", async () => {
  const h = harness();
  const r = await h.check();
  assert.deepEqual([r.active, r.skipped, r.notified, r.resolved, r.warnings], [[], [], [], [], []]);
  assert.equal(r.webhook, "nothing_to_send"); assert.equal(h.sent.length, 0); assert.equal(h.state.writes, 0, "no state churn when nothing happened");
  assert.equal(r.liveRuns, 12); assert.equal(r.windowMinutes, 60); assert.equal(r.checkedAt, NOW.toISOString());
});

test("a new problem is sent once, with the console link, and remembered", async () => {
  const h = harness({ runs: BAD_HOUR });
  const r = await h.check();
  assert.equal(r.webhook, "sent"); assert.deepEqual(r.notified, ["completion_low"]);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0], /🔴 PortalGo: Completion rate is low/); assert.match(h.sent[0], /50% of 10 live runs/); assert.match(h.sent[0], /Console: https:\/\/example\.test\/admin\/runs/);
  assert.equal(h.state.value.completion_low.lastNotifiedAt, NOW.toISOString());
});

test("checking again straight away sends nothing (idempotent: safe to call from two schedulers)", async () => {
  const h = harness({ runs: BAD_HOUR });
  await h.check(); const again = await h.check(minutes(5)); const third = await h.check(minutes(10));
  assert.equal(h.sent.length, 1); assert.equal(again.webhook, "nothing_to_send"); assert.equal(third.webhook, "nothing_to_send");
  assert.equal(again.active.length, 1, "but the report still shows it is active");
});

test("a reminder after six hours, then the all-clear when it ends", async () => {
  const h = harness({ runs: BAD_HOUR });
  await h.check(); await h.check(minutes(120));
  assert.equal(h.sent.length, 1);
  await h.check(minutes(360)); assert.equal(h.sent.length, 2, "reminder");
  h.runs = GOOD_HOUR;
  const r = await h.check(minutes(365));
  assert.deepEqual(r.resolved, ["completion_low"]); assert.equal(h.sent.length, 3);
  assert.match(h.sent[2], /^🟢 PortalGo: resolved, completion rate is low/);
  assert.deepEqual(h.state.value, {});
  await h.check(minutes(370)); assert.equal(h.sent.length, 3, "and nothing more");
});

test("no webhook configured: alerts are still evaluated and reported, nothing is stored or sent", async () => {
  const h = harness({ runs: BAD_HOUR, webhook: false });
  const r = await h.check();
  assert.equal(r.webhook, "not_configured"); assert.equal(r.active.length, 1); assert.equal(h.state.writes, 0);
});

test("a failed delivery is retried on the next check, and only then remembered", async () => {
  const h = harness({ runs: BAD_HOUR }); h.failSend = true;
  const r = await h.check();
  assert.equal(r.webhook, "failed"); assert.deepEqual(r.notified, []); assert.match(r.warnings.join(" "), /webhook answered HTTP 500/);
  assert.equal(h.state.value.completion_low.lastNotifiedAt, undefined, "still unannounced");
  h.failSend = false;
  const retry = await h.check(minutes(5));
  assert.equal(retry.webhook, "sent"); assert.equal(h.sent.length, 1);
  assert.equal(h.state.value.completion_low.since, NOW.toISOString(), "episode start survived the failure");
});

test("a failed 'resolved' message is retried too", async () => {
  const h = harness({ runs: BAD_HOUR });
  await h.check(); h.runs = GOOD_HOUR; h.failSend = true;
  assert.equal((await h.check(minutes(5))).webhook, "failed");
  assert.ok(h.state.value.completion_low, "end not yet announced, so the episode is still open");
  h.failSend = false;
  assert.deepEqual((await h.check(minutes(10))).resolved, ["completion_low"]);
});

test("without alert state (no Firebase) it refuses to send rather than repeat itself every check", async () => {
  const h = harness({ runs: BAD_HOUR }); h.state = null;
  const r = await h.check();
  assert.equal(h.sent.length, 0); assert.equal(r.webhook, "not_configured"); assert.match(r.warnings.join(" "), /Firebase is not configured/);
  assert.equal(r.active.length, 1, "the problem is still reported");
});

test("unreadable alert state also means no send (a duplicate storm is worse than a late message)", async () => {
  const h = harness({ runs: BAD_HOUR }); h.state.failRead = true;
  const r = await h.check();
  assert.equal(h.sent.length, 0); assert.match(r.warnings.join(" "), /state could not be read/);
});

test("an unsaveable state still delivers the message, and says the next check may repeat it", async () => {
  const h = harness({ runs: BAD_HOUR }); h.state.failWrite = true;
  const r = await h.check();
  assert.equal(r.webhook, "sent"); assert.match(r.warnings.join(" "), /may repeat a message/);
});

test("an unreadable run log is a warning and 'not judged', not an all-clear and not a false resolution", async () => {
  const h = harness({ runs: BAD_HOUR });
  await h.check(); assert.equal(h.sent.length, 1);
  h.runs = () => { throw new Error("supabase down"); };
  const r = await h.check(minutes(5));
  assert.deepEqual(r.active, []); assert.ok(r.skipped.includes("completion_low")); assert.match(r.warnings.join(" "), /run log could not be read/);
  assert.equal(h.sent.length, 1, "no 'resolved' message just because we went blind");
  assert.ok(h.state.value.completion_low, "the episode is kept open");
  h.runs = null; await h.check(minutes(10)); assert.equal(h.sent.length, 1, "null (not configured) behaves the same");
});

test("budget and health rules still work when the run log is down", async () => {
  const h = harness({ runs: null, budget: { used: 290, limit: 300 } });
  const r = await h.check();
  assert.deepEqual(r.notified, ["budget_burn"]);
  assert.equal(h.sent.length, 1);
});

test("an unreadable budget counter is reported, not guessed", async () => {
  const h = harness({ budget: () => { throw new Error("nope"); } });
  const r = await h.check();
  assert.ok(r.skipped.includes("budget_burn")); assert.match(r.warnings.join(" "), /budget counter/);
});

test("health needs two consecutive bad checks before a message, then it is sent once", async () => {
  const h = harness({ health: { status: "degraded", reason: "AI key is missing: only demo data is being served." } });
  assert.equal((await h.check()).webhook, "nothing_to_send");
  const second = await h.check(minutes(5));
  assert.deepEqual(second.notified, ["health_not_ok"]);
  assert.match(h.sent[0], /AI key is missing/);
  assert.equal((await h.check(minutes(10))).webhook, "nothing_to_send");
});

test("demo runs are excluded from the live count in the report", async () => {
  const h = harness({ runs: [...many(3), ...many(5, { mode: "mock" })] });
  assert.equal((await h.check()).liveRuns, 3);
});

test("loadAlertStatus (the console banner) evaluates without sending and reports unreadable sources", async () => {
  const sources = { loadRuns: async () => BAD_HOUR, loadBudget: async () => null, health: () => ({ status: "ok" }) };
  const s = await C.loadAlertStatus(sources);
  assert.deepEqual(s.alerts.map((a) => a.key), ["completion_low"]);
  assert.deepEqual(s.skipped, ["budget_burn"]); assert.equal(s.windowMinutes, 60); assert.match(s.warnings.join(" "), /budget counter/);
});

// ---------- the real webhook sender ----------

const SECRET_URL = "https://hooks.example.test/services/T000/B000/very-secret-token";

test("webhook sender posts Slack- and Discord-compatible JSON over https", async () => {
  const real = global.fetch; const calls = [];
  global.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response("ok", { status: 200 }); };
  try {
    await C.createWebhookSender(SECRET_URL)("hello\nworld");
  } finally { global.fetch = real; }
  assert.equal(calls.length, 1); assert.equal(calls[0].url, SECRET_URL);
  assert.equal(calls[0].init.method, "POST"); assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { text: "hello\nworld", content: "hello\nworld" });
});

test("webhook sender errors never contain the URL (it holds the secret)", async () => {
  const real = global.fetch;
  try {
    global.fetch = async () => new Response("no", { status: 400 });
    await assert.rejects(C.createWebhookSender(SECRET_URL)("x"), (e) => { assert.match(e.message, /answered HTTP 400/); assert.ok(!e.message.includes("secret") && !e.message.includes("hooks.example")); return true; });
    global.fetch = async () => { throw new Error(`connect ECONNREFUSED ${SECRET_URL}`); };
    await assert.rejects(C.createWebhookSender(SECRET_URL)("x"), (e) => { assert.match(e.message, /network error or timeout/); assert.ok(!e.message.includes("very-secret-token")); return true; });
  } finally { global.fetch = real; }
});

test("webhookUrlFromEnv accepts only https URLs", () => {
  const u = (v) => C.webhookUrlFromEnv({ ALERT_WEBHOOK_URL: v });
  assert.equal(u(SECRET_URL), SECRET_URL); assert.equal(u(`  ${SECRET_URL}  `), SECRET_URL);
  for (const bad of ["http://hooks.example.test/x", "ftp://x", "not a url", "", "   ", "javascript:alert(1)", "//hooks.example.test/x"]) assert.equal(u(bad), null, JSON.stringify(bad));
  assert.equal(C.webhookUrlFromEnv({}), null);
});
