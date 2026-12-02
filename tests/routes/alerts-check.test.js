// Runs the REAL GET/POST /api/alerts/check handler: authorisation, the real wiring to the
// counters, health and the webhook, and the state it keeps in Firestore. Fake Firestore, stubbed network.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");

const db = new FakeDb();
installMocks({ db });
setFakeFirebaseEnv();
for (const k of ["ZHIPU_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "ADMIN_TOKEN", "CRON_SECRET", "ALERT_WEBHOOK_URL", "ALERT_CONSOLE_URL"]) delete process.env[k];
process.env.DAILY_RUN_BUDGET = "300";

const route = require(path.join(out, "app/api/alerts/check/route.js"));
const limits = require(path.join(out, "lib/guardrails/limits.js"));

const ADMIN = "a-sufficiently-long-test-token-1234";
const CRON = "cron-secret-with-enough-length-99";
const HOOK = "https://hooks.example.test/services/T000/B000/very-secret-token";

let hookCalls = [];
global.fetch = async (url, init) => { hookCalls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null }); return new Response("ok", { status: 200 }); };

const req = (method = "GET", auth) => new Request("http://localhost/api/alerts/check", { method, headers: auth === undefined ? {} : { authorization: auth } });
// An AI key is set by default so health is "ok"; the health test removes it.
const reset = () => { process.env.ZHIPU_API_KEY = "test-key"; db.docs.clear(); hookCalls = []; db.failGets = false; delete process.env.ADMIN_TOKEN; delete process.env.CRON_SECRET; delete process.env.ALERT_WEBHOOK_URL; delete process.env.ALERT_CONSOLE_URL; };
const alertsDoc = () => db.docs.get("config/alerts");

test("disabled (404) until a secret is configured: it must not exist on a fresh deployment", async () => {
  reset();
  for (const method of ["GET", "POST"]) {
    const r = await route[method](req(method, `Bearer ${ADMIN}`));
    assert.equal(r.status, 404, method);
  }
  process.env.CRON_SECRET = "short"; // too short to count as a secret
  assert.equal((await route.GET(req("GET", "Bearer short"))).status, 404);
});

test("configured: no header, wrong secret or wrong scheme are all 401 and run nothing", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = HOOK;
  for (const auth of [undefined, "", "Bearer", "Bearer ", "Bearer wrong-wrong-wrong-wrong", `Basic ${ADMIN}`, ADMIN, `Bearer ${ADMIN}x`]) {
    const r = await route.GET(req("GET", auth));
    assert.equal(r.status, 401, JSON.stringify(auth));
    assert.deepEqual(await r.json(), { error: "unauthorized" });
  }
  assert.equal(alertsDoc(), undefined, "nothing was evaluated or stored"); assert.equal(hookCalls.length, 0);
});

test("the admin token authorises a check (GET and POST); the answer is a report, never cached", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN;
  for (const method of ["GET", "POST"]) {
    const r = await route[method](req(method, `Bearer ${ADMIN}`));
    assert.equal(r.status, 200, method); assert.equal(r.headers.get("cache-control"), "no-store");
    const body = await r.json();
    assert.equal(typeof body.checkedAt, "string"); assert.equal(body.windowMinutes, 60);
    assert.ok(Array.isArray(body.active) && Array.isArray(body.warnings));
    assert.match(body.warnings.join(" "), /run log could not be read/, "no run log configured: said so, not 'all clear'");
    assert.ok(body.skipped.includes("completion_low"));
    assert.equal(body.webhook, "not_configured");
  }
});

test("CRON_SECRET works on its own (what Vercel Cron sends), and ADMIN_TOKEN still works beside it", async () => {
  reset(); process.env.CRON_SECRET = CRON;
  assert.equal((await route.GET(req("GET", `Bearer ${CRON}`))).status, 200);
  assert.equal((await route.GET(req("GET", `Bearer ${ADMIN}`))).status, 401, "admin token is not a secret here until it is configured");
  process.env.ADMIN_TOKEN = ADMIN;
  assert.equal((await route.GET(req("GET", `Bearer ${CRON}`))).status, 200);
  assert.equal((await route.GET(req("GET", `Bearer ${ADMIN}`))).status, 200);
});

test("budget alert: announced on the first check, silent on the second, state kept in Firestore", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = HOOK; process.env.ALERT_CONSOLE_URL = "https://portal.example.test/";
  db.docs.set(`usage_counters/${limits.globalDayKey(new Date())}`, { count: 290 });

  const first = await (await route.GET(req("GET", `Bearer ${ADMIN}`))).json();
  assert.deepEqual(first.notified, ["budget_burn"]); assert.equal(first.webhook, "sent");
  assert.equal(hookCalls.length, 1); assert.equal(hookCalls[0].url, HOOK);
  assert.match(hookCalls[0].body.text, /Daily run budget is nearly used up/); assert.match(hookCalls[0].body.text, /290 of 300 runs used today/);
  assert.match(hookCalls[0].body.text, /Console: https:\/\/portal\.example\.test\/admin\/runs$/, "trailing slash handled");
  assert.equal(hookCalls[0].body.text, hookCalls[0].body.content);
  assert.ok(alertsDoc().budget_burn.lastNotifiedAt);

  const second = await (await route.GET(req("GET", `Bearer ${ADMIN}`))).json();
  assert.equal(second.webhook, "nothing_to_send"); assert.equal(hookCalls.length, 1, "no repeat");
  assert.equal(second.active.length >= 1, true, "still reported as active");
});

test("clearing is announced once: the budget resets at midnight", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = HOOK;
  const key = `usage_counters/${limits.globalDayKey(new Date())}`;
  db.docs.set(key, { count: 290 });
  await route.GET(req("GET", `Bearer ${ADMIN}`));
  db.docs.set(key, { count: 3 });
  const r = await (await route.GET(req("GET", `Bearer ${ADMIN}`))).json();
  assert.deepEqual(r.resolved, ["budget_burn"]); assert.equal(hookCalls.length, 2);
  assert.match(hookCalls[1].body.text, /resolved, daily run budget is nearly used up/i);
  assert.equal(alertsDoc().budget_burn, undefined, "state cleared");
});

test("health: demo-only mode (no AI key) is announced on the second consecutive check, not the first", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = HOOK; delete process.env.ZHIPU_API_KEY;
  const a = await (await route.GET(req("GET", `Bearer ${ADMIN}`))).json();
  assert.equal(a.active.some((x) => x.key === "health_not_ok"), true); assert.equal(hookCalls.length, 0);
  const b = await (await route.GET(req("GET", `Bearer ${ADMIN}`))).json();
  assert.deepEqual(b.notified, ["health_not_ok"]); assert.equal(hookCalls.length, 1);
  assert.match(hookCalls[0].body.text, /AI key is missing/);
  await route.GET(req("GET", `Bearer ${ADMIN}`)); assert.equal(hookCalls.length, 1);
});

test("the webhook URL (a secret) never appears in a response, even when delivery fails", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = HOOK;
  db.docs.set(`usage_counters/${limits.globalDayKey(new Date())}`, { count: 295 });
  const real = global.fetch;
  global.fetch = async () => { throw new Error(`getaddrinfo ENOTFOUND ${HOOK}`); };
  try {
    const r = await route.GET(req("GET", `Bearer ${ADMIN}`)); const text = await r.text();
    assert.equal(r.status, 200); assert.equal(JSON.parse(text).webhook, "failed");
    assert.ok(!text.includes("very-secret-token") && !text.includes("hooks.example.test"), text);
  } finally { global.fetch = real; }
});

test("an http:// webhook is refused as insecure (treated as not configured)", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = "http://hooks.example.test/x";
  db.docs.set(`usage_counters/${limits.globalDayKey(new Date())}`, { count: 295 });
  const r = await (await route.GET(req("GET", `Bearer ${ADMIN}`))).json();
  assert.equal(r.webhook, "not_configured"); assert.equal(hookCalls.length, 0);
});

test("Firestore down: still answers 200, says it couldn't read state or budget, and sends nothing", async () => {
  reset(); process.env.ADMIN_TOKEN = ADMIN; process.env.ALERT_WEBHOOK_URL = HOOK; db.failGets = true;
  const r = await route.GET(req("GET", `Bearer ${ADMIN}`)); const body = await r.json();
  assert.equal(r.status, 200); assert.equal(hookCalls.length, 0);
  assert.match(body.warnings.join(" "), /budget counter/); assert.match(body.warnings.join(" "), /state could not be read/);
  assert.ok(body.skipped.includes("budget_burn")); db.failGets = false;
});
