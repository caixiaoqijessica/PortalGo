// The REAL loginAction (app/admin/actions.ts) with the failed-sign-in lockout, against a fake
// Firestore: lockout, no information while locked, fail-open on an outage, nothing sensitive stored or logged.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks, Redirect, setFakeFirebaseEnv } = require("../helpers/mocks");

const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
  set: (n, v) => jar.set(n, v),
  delete: (n) => jar.delete(typeof n === "string" ? n : n.name),
};
const db = new FakeDb();
const { requestHeaders } = installMocks({ db, cookieStore });
setFakeFirebaseEnv();

const TOKEN = "a-sufficiently-long-test-token-1234";
process.env.ADMIN_TOKEN = TOKEN;
process.env.RUN_LOG_HASH_SALT = "login-test-salt";
delete process.env.ADMIN_LOGIN_MAX_FAILURES; delete process.env.ADMIN_LOGIN_WINDOW_MINUTES;

const actions = require(path.join(out, "app/admin/actions.js"));
const auth = require(path.join(out, "lib/admin-auth.js"));

const warnings = [];
const realWarn = console.warn;
console.warn = (...a) => { const s = a.join(" "); try { warnings.push(JSON.parse(s)); } catch { realWarn(...a); } };

const form = (token) => { const f = new FormData(); f.set("token", token); return f; };
async function login(token, ip) {
  if (ip === undefined) requestHeaders.delete("x-forwarded-for"); else requestHeaders.set("x-forwarded-for", ip);
  try { await actions.loginAction(form(token)); return { redirect: null }; }
  catch (e) { if (e instanceof Redirect) return { redirect: e.url }; throw e; }
}
const counterDocs = () => [...db.docs.entries()].filter(([k]) => k.startsWith("usage_counters/login_"));
const WRONG = "wrong-wrong-wrong-wrong-wrong";
const fresh = () => { db.docs.clear(); jar.clear(); warnings.length = 0; db.failGets = false; db.failTransactions = false; process.env.ADMIN_TOKEN = TOKEN; setFakeFirebaseEnv(); };

test("five wrong tokens are answered normally; the sixth attempt is locked out", async () => {
  fresh();
  for (let i = 1; i <= 5; i++) assert.equal((await login(WRONG + i, "7.7.7.7")).redirect, "/admin/runs?error=1", `attempt ${i}`);
  assert.equal((await login(WRONG, "7.7.7.7")).redirect, "/admin/runs?error=locked");
  assert.equal(counterDocs().length, 1); assert.equal(counterDocs()[0][1].count, 5, "the count stops at the limit");
});

test("while locked out even the CORRECT token is refused, and no session is created (guesses learn nothing)", async () => {
  fresh();
  for (let i = 0; i < 5; i++) await login(WRONG, "7.7.7.7");
  const r = await login(TOKEN, "7.7.7.7");
  assert.equal(r.redirect, "/admin/runs?error=locked"); assert.equal(jar.size, 0);
});

test("lockout is per network: another IP signs in normally while the first is locked", async () => {
  fresh();
  for (let i = 0; i < 5; i++) await login(WRONG, "7.7.7.7");
  const r = await login(TOKEN, "8.8.8.8");
  assert.equal(r.redirect, "/admin/runs"); assert.equal(jar.get(auth.ADMIN_COOKIE), auth.adminSessionValue());
});

test("a correct token still works after a few typos, and a success is not counted as a failure", async () => {
  fresh();
  for (let i = 0; i < 4; i++) await login(WRONG, "7.7.7.7");
  assert.equal((await login(TOKEN, "7.7.7.7")).redirect, "/admin/runs"); assert.ok(jar.has(auth.ADMIN_COOKIE));
  assert.equal(counterDocs()[0][1].count, 4);
});

test("the limit is configurable by environment", async () => {
  fresh(); process.env.ADMIN_LOGIN_MAX_FAILURES = "2";
  try {
    await login(WRONG, "7.7.7.7"); await login(WRONG, "7.7.7.7");
    assert.equal((await login(TOKEN, "7.7.7.7")).redirect, "/admin/runs?error=locked");
  } finally { delete process.env.ADMIN_LOGIN_MAX_FAILURES; }
});

test("only a hash of the IP is stored or logged, and a submitted token is never logged", async () => {
  fresh();
  await login("super-secret-wrong-guess-xyz", "203.0.113.77");
  for (let i = 0; i < 5; i++) await login(WRONG, "203.0.113.77");
  const everything = JSON.stringify([...db.docs.entries()]) + JSON.stringify(warnings);
  assert.ok(!everything.includes("203.0.113.77"), "raw IP found");
  assert.ok(!everything.includes("super-secret-wrong-guess-xyz") && !everything.includes(TOKEN), "token found");
  assert.ok(warnings.some((w) => w.event === "admin_login_failed" && /^[0-9a-f]{64}$/.test(w.ip_hash)));
  assert.ok(warnings.some((w) => w.event === "admin_login_locked"));
});

test("with no identifiable IP, attempts share one bucket (stricter, not looser)", async () => {
  fresh();
  for (let i = 0; i < 5; i++) await login(WRONG, undefined);
  assert.equal((await login(TOKEN, undefined)).redirect, "/admin/runs?error=locked");
  assert.match(counterDocs()[0][0], /_unknown$/);
});

test("Firestore down: sign-in still works (fail open, logged) so an outage can't lock the operator out", async () => {
  fresh(); db.failGets = true; db.failTransactions = true;
  assert.equal((await login(WRONG, "7.7.7.7")).redirect, "/admin/runs?error=1", "wrong token is still just a wrong token");
  assert.equal((await login(TOKEN, "7.7.7.7")).redirect, "/admin/runs"); assert.ok(jar.has(auth.ADMIN_COOKIE));
  assert.ok(warnings.some((w) => w.event === "admin_login_limit_unavailable"));
  db.failGets = false; db.failTransactions = false;
});

test("without ADMIN_TOKEN the console doesn't exist: no database work is spent on the attempt", async () => {
  fresh(); delete process.env.ADMIN_TOKEN;
  assert.equal((await login(WRONG, "7.7.7.7")).redirect, "/admin/runs?error=1");
  assert.equal(counterDocs().length, 0); assert.equal(warnings.length, 0); process.env.ADMIN_TOKEN = TOKEN;
});

test("without Firebase (local development) there is no limiter and nothing breaks", async () => {
  fresh(); const keep = ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"].map((k) => [k, process.env[k]]);
  for (const [k] of keep) delete process.env[k];
  try {
    for (let i = 0; i < 8; i++) assert.equal((await login(WRONG, "7.7.7.7")).redirect, "/admin/runs?error=1");
    assert.equal((await login(TOKEN, "7.7.7.7")).redirect, "/admin/runs");
    assert.equal(counterDocs().length, 0);
  } finally { for (const [k, v] of keep) process.env[k] = v; }
});
