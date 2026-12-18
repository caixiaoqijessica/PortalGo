// The small, pure pieces of the account system: the cross-site request check, the safe "where to go
// after sign-in" path, the on/off switch and limits, and the sign-in exchange rate limit.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach, afterEach } = require("node:test");
const out = require("../helpers/paths").OUT;
const { installMocks } = require("../helpers/mocks");
const { MemStore } = require("../helpers/mem-store");

installMocks({ db: {} }); // lib/auth/config.ts imports firebase-admin; its functions here never touch a database

const { isSameOrigin } = require(path.join(out, "lib/auth/same-origin.js"));
const { safeNextPath } = require(path.join(out, "lib/auth/next-path.js"));
const config = require(path.join(out, "lib/auth/config.js"));
const { reserveAuthExchange, authExchangeKey } = require(path.join(out, "lib/guardrails/auth-limit.js"));

const req = (headers, url = "http://localhost/api/auth/session") => new Request(url, { method: "POST", headers });

// ---------------------------------------------------------------- cross-site request check

test("isSameOrigin trusts Sec-Fetch-Site when the browser sends it, and only 'same-origin'", () => {
  assert.equal(isSameOrigin(req({ "sec-fetch-site": "same-origin" })), true);
  for (const site of ["cross-site", "same-site", "none"]) {
    assert.equal(isSameOrigin(req({ "sec-fetch-site": site, origin: "http://localhost" })), false, site);
  }
});

test("isSameOrigin falls back to comparing Origin with the host", () => {
  assert.equal(isSameOrigin(req({ origin: "http://localhost" })), true);
  assert.equal(isSameOrigin(req({ origin: "https://portal.example" }, "https://portal.example/x")), true);
  assert.equal(isSameOrigin(req({ origin: "https://evil.example" })), false);
  assert.equal(isSameOrigin(req({ origin: "http://localhost:8080" })), false, "a different port is a different origin");
  assert.equal(isSameOrigin(req({ origin: "http://localhost.evil.example" })), false);
  assert.equal(isSameOrigin(req({ origin: "null" })), false);
  assert.equal(isSameOrigin(req({ origin: "not a url" })), false);
});

test("isSameOrigin honours the forwarded host behind a proxy", () => {
  assert.equal(
    isSameOrigin(req({ origin: "https://portal.example", "x-forwarded-host": "portal.example" })),
    true
  );
  assert.equal(
    isSameOrigin(req({ origin: "https://evil.example", "x-forwarded-host": "portal.example" })),
    false
  );
});

test("isSameOrigin refuses a request with neither header (not a browser page)", () => {
  assert.equal(isSameOrigin(req({})), false);
});

// ---------------------------------------------------------------- safe redirect path

test("safeNextPath keeps real paths on this site", () => {
  for (const ok of ["/", "/account", "/places/abc-123", "/places/abc?x=1&y=2#top"]) {
    assert.equal(safeNextPath(ok), ok);
  }
});

test("safeNextPath never lets the address bar send someone to another site", () => {
  for (const bad of [
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\\/evil.example",
    "javascript:alert(1)",
    "evil.example/path",
    "/ok\nSet-Cookie: x=1",
    "/ok\u0000",
    "/path\\with\\backslash",
    `/${"a".repeat(600)}`,
  ]) {
    assert.equal(safeNextPath(bad), "/", JSON.stringify(bad.slice(0, 40)));
  }
});

test("safeNextPath handles missing values, custom fallbacks, and never loops back into sign-in", () => {
  assert.equal(safeNextPath(null), "/");
  assert.equal(safeNextPath(undefined), "/");
  assert.equal(safeNextPath(""), "/");
  assert.equal(safeNextPath("https://evil.example", "/account"), "/account");
  for (const loop of ["/signin", "/signin?next=/x", "/signin/complete", "/signin/complete?x=1"]) {
    assert.equal(safeNextPath(loop, "/account"), "/account", loop);
  }
  assert.equal(safeNextPath("/signin-help"), "/signin-help", "only the sign-in pages themselves are excluded");
});

// ---------------------------------------------------------------- switches and limits

const SAVED = {};
const KEYS = ["NEXT_PUBLIC_ACCOUNTS_ENABLED", "AUTH_SESSION_DAYS", "AUTH_EXCHANGES_PER_IP_HOUR", "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "DEMO_MODE", "SUPABASE_SERVICE_ROLE_KEY"];
beforeEach(() => { for (const k of KEYS) { SAVED[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { for (const k of KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; } });

function withFirebase() {
  process.env.FIREBASE_PROJECT_ID = "p"; process.env.FIREBASE_CLIENT_EMAIL = "e@x"; process.env.FIREBASE_PRIVATE_KEY = "k";
}

test("accounts are off unless the flag is on AND a backend exists", () => {
  assert.equal(config.accountsEnabled(), false, "nothing set");
  withFirebase();
  assert.equal(config.accountsEnabled(), false, "backend but no flag: ships dark");
  for (const off of ["", "false", "0", "off", "no", "maybe"]) {
    process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = off;
    assert.equal(config.accountsEnabled(), false, `flag=${off}`);
  }
  for (const on of ["true", "TRUE", " on ", "1", "yes"]) {
    process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = on;
    assert.equal(config.accountsEnabled(), true, `flag=${on}`);
  }
  for (const k of ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"]) delete process.env[k];
  assert.equal(config.accountsEnabled(), false, "flag on but no backend");
});

test("accounts work in demo mode with no credentials (in-memory backend)", () => {
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.DEMO_MODE = "true";
  assert.equal(config.accountsEnabled(), true);
  withFirebase(); // demo mode refuses to run next to real credentials
  assert.equal(config.accountsEnabled(), true, "the flag and Firebase are both on, so the real backend is used");
});

test("sessionMaxAgeMs defaults to a week and never exceeds Firebase's 14-day limit", () => {
  const DAY = 86_400_000;
  assert.equal(config.sessionMaxAgeMs(), 7 * DAY);
  assert.equal(config.sessionMaxAgeMs({ AUTH_SESSION_DAYS: "3" }), 3 * DAY);
  assert.equal(config.sessionMaxAgeMs({ AUTH_SESSION_DAYS: "30" }), 14 * DAY);
  for (const bad of ["0", "-2", "abc", "1.5", ""]) {
    assert.equal(config.sessionMaxAgeMs({ AUTH_SESSION_DAYS: bad }), 7 * DAY, bad);
  }
});

test("exchangesPerIpPerHour has a safe default and ignores nonsense", () => {
  assert.equal(config.exchangesPerIpPerHour(), 30);
  assert.equal(config.exchangesPerIpPerHour({ AUTH_EXCHANGES_PER_IP_HOUR: "5" }), 5);
  for (const bad of ["0", "-1", "x", ""]) assert.equal(config.exchangesPerIpPerHour({ AUTH_EXCHANGES_PER_IP_HOUR: bad }), 30, bad);
});

// ---------------------------------------------------------------- exchange rate limit

test("reserveAuthExchange allows the limit per network per hour, then refuses with a retry time", async () => {
  const store = new MemStore();
  const now = new Date("2026-12-18T10:20:00Z");
  for (let i = 0; i < 3; i++) assert.deepEqual(await reserveAuthExchange(store, "ip-a", 3, now), { ok: true });
  const refused = await reserveAuthExchange(store, "ip-a", 3, now);
  assert.equal(refused.ok, false);
  assert.equal(refused.retryAfterSec, 40 * 60, "until the top of the hour");
  assert.deepEqual(await reserveAuthExchange(store, "ip-b", 3, now), { ok: true }, "another network is unaffected");
});

test("reserveAuthExchange starts fresh the next hour, and unknown networks share one strict bucket", async () => {
  const store = new MemStore();
  const t1 = new Date("2026-12-18T10:59:00Z");
  const t2 = new Date("2026-12-18T11:00:00Z");
  await reserveAuthExchange(store, "ip-a", 1, t1);
  assert.equal((await reserveAuthExchange(store, "ip-a", 1, t1)).ok, false);
  assert.equal((await reserveAuthExchange(store, "ip-a", 1, t2)).ok, true, "new hour, new allowance");

  await reserveAuthExchange(store, null, 1, t1);
  assert.equal((await reserveAuthExchange(store, null, 1, t1)).ok, false);
  assert.match(authExchangeKey(null, t1), /_unknown$/);
});
