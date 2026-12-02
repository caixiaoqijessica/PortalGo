// Lockout for failed admin sign-ins (lib/guardrails/login-limit.ts). Pure logic over an in-memory store.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { MemStore } = require("../helpers/mem-store");
const L = require(path.join(require("../helpers/paths").OUT, "lib/guardrails/login-limit.js"));
const { clientIpFromHeaders } = require(path.join(require("../helpers/paths").OUT, "lib/guardrails/client-ip.js"));

const CFG = { maxFailures: 3, windowMinutes: 15 };
const T0 = new Date("2026-12-02T10:00:00Z");
const at = (minutes, seconds = 0) => new Date(T0.getTime() + minutes * 60_000 + seconds * 1000);
const fail = (store, ip, now = T0, cfg = CFG) => L.recordLoginFailure(store, ip, cfg, now);

test("defaults, and env overrides that must be positive integers", () => {
  assert.deepEqual(L.getLoginLimitConfig({}), { maxFailures: 5, windowMinutes: 15 });
  assert.deepEqual(L.getLoginLimitConfig({ ADMIN_LOGIN_MAX_FAILURES: "3", ADMIN_LOGIN_WINDOW_MINUTES: "30" }), { maxFailures: 3, windowMinutes: 30 });
  for (const bad of ["0", "-1", "abc", "1.5", "", " "]) {
    assert.deepEqual(L.getLoginLimitConfig({ ADMIN_LOGIN_MAX_FAILURES: bad, ADMIN_LOGIN_WINDOW_MINUTES: bad }), { maxFailures: 5, windowMinutes: 15 }, JSON.stringify(bad));
  }
});

test("a fresh network may try; failures below the limit don't block it", async () => {
  const store = new MemStore();
  assert.deepEqual(await L.checkLoginAllowed(store, "ip1", CFG, T0), { allowed: true });
  await fail(store, "ip1"); await fail(store, "ip1");
  assert.deepEqual(await L.checkLoginAllowed(store, "ip1", CFG, T0), { allowed: true });
});

test("at the limit the network is locked out, with a retry time that ends at the window boundary", async () => {
  const store = new MemStore();
  for (let i = 0; i < 3; i++) await fail(store, "ip1", at(2));
  const decision = await L.checkLoginAllowed(store, "ip1", CFG, at(2));
  assert.equal(decision.allowed, false);
  assert.equal(decision.retryAfterSec, 13 * 60, "window is 10:00-10:15, now 10:02");
  const nearEnd = await L.checkLoginAllowed(store, "ip1", CFG, at(14, 59));
  assert.equal(nearEnd.allowed, false);
  assert.equal(nearEnd.retryAfterSec, 1);
});

test("the count never goes above the limit, however many wrong tokens arrive", async () => {
  const store = new MemStore();
  for (let i = 0; i < 20; i++) await fail(store, "ip1");
  assert.equal(await store.get(L.loginKey("ip1", CFG, T0)), 3);
});

test("a new window starts clean", async () => {
  const store = new MemStore();
  for (let i = 0; i < 3; i++) await fail(store, "ip1", at(2));
  assert.equal((await L.checkLoginAllowed(store, "ip1", CFG, at(2))).allowed, false);
  assert.deepEqual(await L.checkLoginAllowed(store, "ip1", CFG, at(15)), { allowed: true });
});

test("networks are independent: one attacker can't lock out the operator on another network", async () => {
  const store = new MemStore();
  for (let i = 0; i < 3; i++) await fail(store, "attacker");
  assert.equal((await L.checkLoginAllowed(store, "attacker", CFG, T0)).allowed, false);
  assert.deepEqual(await L.checkLoginAllowed(store, "operator", CFG, T0), { allowed: true });
});

test("a network we can't identify shares one bucket (stricter, never looser)", async () => {
  const store = new MemStore();
  for (let i = 0; i < 3; i++) await fail(store, null);
  assert.equal((await L.checkLoginAllowed(store, null, CFG, T0)).allowed, false);
  assert.match(L.loginKey(null, CFG, T0), /_unknown$/);
});

test("keys carry the window so counters can expire; the stored expiry outlives the window", async () => {
  const seen = [];
  const store = { reserve: async (specs) => { seen.push(...specs); return { ok: true }; }, get: async () => 0, release: async () => {} };
  await L.recordLoginFailure(store, "ip1", CFG, T0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].limit, 3);
  assert.ok(seen[0].expiresAt.getTime() >= T0.getTime() + 15 * 60_000, "kept at least a full window");
  assert.notEqual(L.loginKey("ip1", CFG, T0), L.loginKey("ip1", CFG, at(15)));
});

test("store errors propagate (the caller decides the failure policy)", async () => {
  const store = new MemStore(); store.failReads = true; store.failWrites = true;
  await assert.rejects(L.checkLoginAllowed(store, "ip1", CFG, T0), /store down/);
  await assert.rejects(fail(store, "ip1"), /store down/);
});

test("clientIpFromHeaders: first forwarded address, then x-real-ip, else null", () => {
  const h = (o) => new Headers(o);
  assert.equal(clientIpFromHeaders(h({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" })), "1.1.1.1");
  assert.equal(clientIpFromHeaders(h({ "x-forwarded-for": " 3.3.3.3 " })), "3.3.3.3");
  assert.equal(clientIpFromHeaders(h({ "x-real-ip": "4.4.4.4" })), "4.4.4.4");
  assert.equal(clientIpFromHeaders(h({ "x-forwarded-for": "", "x-real-ip": "5.5.5.5" })), "5.5.5.5");
  assert.equal(clientIpFromHeaders(h({})), null);
});
