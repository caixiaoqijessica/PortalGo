// The REAL sign-in routes (app/api/auth/session, app/api/auth/me) and the account guard, against the
// in-memory Firestore and a fake of Firebase Auth that keeps the behaviours that matter for
// security (token age, revocation, deleted users, verification).
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { FakeAuth } = require("../helpers/fake-auth");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");

/** A cookie jar that also remembers the options each cookie was set with. */
const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n).value } : undefined),
  set: (n, v, options) => jar.set(n, { value: v, options }),
  delete: (n) => jar.delete(typeof n === "string" ? n : n.name),
};
const db = new FakeDb();
const auth = new FakeAuth();
installMocks({ db, auth, cookieStore });

const session = require(path.join(out, "app/api/auth/session/route.js"));
const me = require(path.join(out, "app/api/auth/me/route.js"));
const { guardAccount } = require(path.join(out, "lib/auth/guard.js"));
const { getSession } = require(path.join(out, "lib/auth/session.js"));
const { getLeadByEmail } = require(path.join(out, "lib/firebase-admin.js"));

const ENV_KEYS = ["NEXT_PUBLIC_ACCOUNTS_ENABLED", "AUTH_SESSION_DAYS", "AUTH_EXCHANGES_PER_IP_HOUR", "DEMO_MODE", "SUPABASE_SERVICE_ROLE_KEY"];

function fresh() {
  db.docs.clear();
  db.failTransactions = false; db.failGets = false;
  jar.clear();
  auth.deleted.clear(); auth.revokedAtSeq.clear();
  auth.calls = { revoke: [], delete: [], createSessionCookie: [] };
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.RUN_LOG_HASH_SALT = "auth-test-salt";
  setFakeFirebaseEnv();
}
beforeEach(fresh);

const SAME = { "sec-fetch-site": "same-origin" };
function post(body, { headers = SAME, ip = "9.9.9.9", raw } = {}) {
  return session.POST(new Request("http://localhost/api/auth/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
    body: raw ?? JSON.stringify(body),
  }));
}
const signIn = (identity, opts) => post({ idToken: auth.idToken(identity) }, opts);
const del = (query = "", headers = SAME) =>
  session.DELETE(new Request(`http://localhost/api/auth/session${query}`, { method: "DELETE", headers }));
const doc = (p) => db.docs.get(p);
const metricDocs = (name) => [...db.docs.entries()].filter(([k]) => k.startsWith(`metric_counters/${name}_`));
const hasSessionCookies = () => jar.has("pg_session") || jar.has("pg_signed_in");

// ---------------------------------------------------------------- switched off

test("with accounts switched off every route is a plain 404 and /me says so", async () => {
  fresh(); delete process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED;
  assert.equal((await signIn()).status, 404);
  assert.equal((await del()).status, 404);
  assert.deepEqual(await (await me.GET()).json(), { enabled: false, signedIn: false });
  assert.equal(hasSessionCookies(), false);
  assert.equal(db.docs.size, 0, "nothing is written");
});

// ---------------------------------------------------------------- request shape

test("a request from another site is refused before the token is even looked at", async () => {
  for (const headers of [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }, {}]) {
    const r = await signIn(undefined, { headers });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "FORBIDDEN_ORIGIN");
  }
  assert.equal(hasSessionCookies(), false);
  assert.equal(auth.calls.createSessionCookie.length, 0);
});

test("a missing, malformed or oversized token is a 400", async () => {
  for (const opts of [
    { raw: "not json" },
    { raw: "" },
    { raw: JSON.stringify({}) },
    { raw: JSON.stringify({ idToken: 123 }) },
    { raw: JSON.stringify({ idToken: "" }) },
    { raw: JSON.stringify({ idToken: "x".repeat(8193) }) },
  ]) {
    const r = await post(null, opts);
    assert.equal(r.status, 400, opts.raw.slice(0, 30));
    assert.equal((await r.json()).code, "BAD_REQUEST");
  }
  assert.equal(hasSessionCookies(), false);
});

// ---------------------------------------------------------------- a good sign-in

test("a verified sign-in sets a locked-down session cookie and creates the account exactly once", async () => {
  const r = await signIn({ uid: "u1", email: "Traveller@Example.com", provider: "google.com" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(await r.json(), { ok: true, user: { email: "traveller@example.com", emailVerified: true } });

  const s = jar.get("pg_session");
  assert.ok(s.value.startsWith("fake-sess."));
  assert.equal(s.options.httpOnly, true, "scripts can never read the session");
  assert.equal(s.options.sameSite, "lax");
  assert.equal(s.options.path, "/");
  assert.equal(s.options.maxAge, 7 * 86_400);
  assert.equal(auth.calls.createSessionCookie[0].expiresIn, 7 * 86_400_000);
  const hint = jar.get("pg_signed_in");
  assert.equal(hint.value, "1");
  assert.equal(hint.options.httpOnly, false, "the page needs to read the hint");
  assert.equal(hint.options.maxAge, 7 * 86_400);

  const user = doc("users/u1");
  assert.equal(user.email, "traveller@example.com");
  assert.deepEqual(user.providers, ["google.com"]);
  assert.deepEqual(user.lists, []);
  const lead = await getLeadByEmail("traveller@example.com");
  assert.equal(lead.source, "account");
  assert.equal(metricDocs("account_created").length, 1);
  assert.equal(metricDocs("account_created")[0][1].count, 1);

  // Signing in again is not a new account.
  await signIn({ uid: "u1", email: "traveller@example.com", provider: "apple.com" });
  assert.equal(metricDocs("account_created")[0][1].count, 1, "counted once");
  assert.deepEqual(doc("users/u1").providers, ["google.com", "apple.com"], "providers accumulate");
});

test("the session cookie is Secure in production and its lifetime follows AUTH_SESSION_DAYS", async () => {
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  process.env.AUTH_SESSION_DAYS = "2";
  try {
    await signIn();
    assert.equal(jar.get("pg_session").options.secure, true);
    assert.equal(jar.get("pg_signed_in").options.secure, true);
    assert.equal(jar.get("pg_session").options.maxAge, 2 * 86_400);
  } finally {
    if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was;
  }
});

test("an unverified password sign-up gets a session but no account record, lead or metric", async () => {
  const r = await signIn({ uid: "u2", email: "new@example.com", emailVerified: false, provider: "password" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user.emailVerified, false);
  assert.ok(jar.has("pg_session"));
  assert.equal(doc("users/u2"), undefined, "no personal data stored for an unproven address");
  assert.equal(await getLeadByEmail("new@example.com"), null);
  assert.equal(metricDocs("account_created").length, 0);
});

test("a database failure while creating the account never blocks sign-in", async () => {
  db.failTransactions = true; // also takes the rate-limit counters down
  const r = await signIn({ uid: "u3" });
  assert.equal(r.status, 200);
  assert.ok(jar.has("pg_session"));
  assert.equal(doc("users/u3"), undefined);
});

// ---------------------------------------------------------------- refusals

test("a sign-in older than five minutes cannot start a session (a stolen token buys nothing)", async () => {
  const now = Math.floor(Date.now() / 1000);
  const stale = await signIn({ authTime: now - 600 });
  assert.equal(stale.status, 401);
  assert.equal((await stale.json()).code, "STALE_SIGN_IN");
  assert.equal(hasSessionCookies(), false);
  assert.equal(auth.calls.createSessionCookie.length, 0);
  assert.equal(db.docs.size > 0 && [...db.docs.keys()].some((k) => k.startsWith("users/")), false, "no account either");

  assert.equal((await signIn({ authTime: now - 290 })).status, 200, "just inside the window is fine");
});

test("a sign-in with no email is refused, with the reason", async () => {
  const r = await signIn({ email: null });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, "NO_EMAIL");
  assert.equal(hasSessionCookies(), false);
});

test("every kind of bad token gets the same generic answer (nothing to learn about accounts)", async () => {
  const revokedToken = auth.idToken({ uid: "gone" });
  await auth.revokeRefreshTokens("gone");
  const deletedToken = auth.idToken({ uid: "deleted" });
  await auth.deleteUser("deleted");

  const bodies = [];
  for (const idToken of ["garbage", "fake-id.%%%", revokedToken, deletedToken]) {
    const r = await post({ idToken });
    assert.equal(r.status, 401);
    bodies.push(await r.text());
  }
  assert.equal(new Set(bodies).size, 1, "identical responses");
  assert.equal(JSON.parse(bodies[0]).code, "SIGN_IN_FAILED");
  assert.equal(hasSessionCookies(), false);
});

test("an exchange failing at the provider is the same generic answer", async () => {
  const original = auth.createSessionCookie;
  auth.createSessionCookie = async () => { throw new Error("auth/internal-error"); };
  try {
    const r = await signIn();
    assert.equal(r.status, 401);
    assert.equal((await r.json()).code, "SIGN_IN_FAILED");
    assert.equal(hasSessionCookies(), false);
  } finally { auth.createSessionCookie = original; }
});

// ---------------------------------------------------------------- rate limit

test("one network is limited per hour (failed attempts count too); another network is not", async () => {
  process.env.AUTH_EXCHANGES_PER_IP_HOUR = "3";
  for (let i = 0; i < 3; i++) assert.equal((await post({ idToken: "garbage" }, { ip: "5.5.5.5" })).status, 401);
  const limited = await signIn({ uid: "u9" }, { ip: "5.5.5.5" });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, "RATE_LIMITED");
  const wait = Number(limited.headers.get("retry-after"));
  assert.ok(wait > 0 && wait <= 3600, `Retry-After ${wait}`);
  assert.equal(hasSessionCookies(), false, "a limited attempt gets nothing, even with a valid token");

  assert.equal((await signIn({ uid: "u9" }, { ip: "6.6.6.6" })).status, 200);

  const keys = [...db.docs.keys()].filter((k) => k.startsWith("usage_counters/authx_"));
  assert.equal(keys.length, 2);
  assert.ok(keys.every((k) => !k.includes("5.5.5.5") && !k.includes("6.6.6.6")), "only a hash of the address is stored");
});

test("if the counters are unreachable the attempt is let through (still fully verified)", async () => {
  db.failTransactions = true;
  assert.equal((await post({ idToken: "garbage" })).status, 401, "a bad token is still refused");
  assert.equal((await signIn({ uid: "u4" })).status, 200);
});

// ---------------------------------------------------------------- /me

test("/me reports who is signed in, and drops the hint when the session is gone", async () => {
  assert.deepEqual(await (await me.GET()).json(), { enabled: true, signedIn: false });

  await signIn({ uid: "u5", email: "Me@Example.com", provider: "apple.com" });
  const body = await (await me.GET()).json();
  assert.deepEqual(body, { enabled: true, signedIn: true, user: { email: "me@example.com", emailVerified: true, provider: "apple.com" } });
  assert.equal(JSON.stringify(body).includes("u5"), false, "the user id is not exposed to the page");

  jar.set("pg_session", { value: "fake-sess.forged", options: {} }); // a forged or expired cookie
  assert.deepEqual(await (await me.GET()).json(), { enabled: true, signedIn: false });
  assert.equal(jar.has("pg_signed_in"), false, "the hint is cleared so the page stops asking");
});

test("/me ignores an expired session", async () => {
  await signIn({ uid: "u6" });
  const real = Date.now;
  Date.now = () => real() + 8 * 86_400_000;
  try { assert.equal((await (await me.GET()).json()).signedIn, false); }
  finally { Date.now = real; }
});

// ---------------------------------------------------------------- sign-out

test("sign-out clears this browser's cookies but leaves other devices signed in", async () => {
  await signIn({ uid: "u7" });
  const cookie = jar.get("pg_session").value;
  const r = await del();
  assert.equal(r.status, 200);
  assert.equal(hasSessionCookies(), false);
  assert.deepEqual(auth.calls.revoke, []);
  // Another device still holds the cookie, and it still works.
  jar.set("pg_session", { value: cookie, options: {} });
  assert.equal((await getSession({ checkRevoked: true }))?.uid, "u7");
});

test("sign-out everywhere cancels every session, including one that was already open elsewhere", async () => {
  await signIn({ uid: "u8" });
  const otherDevice = jar.get("pg_session").value;
  const r = await del("?all=1");
  assert.equal(r.status, 200);
  assert.deepEqual(auth.calls.revoke, ["u8"]);
  assert.equal(hasSessionCookies(), false);

  jar.set("pg_session", { value: otherDevice, options: {} });
  assert.equal(await getSession({ checkRevoked: true }), null, "refused when checked");
  assert.equal((await getSession())?.uid, "u8", "an unchecked read still verifies, which is why sensitive routes check");
  assert.equal((await guardAccount(new Request("http://localhost/x"))).ok, false);
});

test("sign-out from another site is refused and changes nothing", async () => {
  await signIn({ uid: "u10" });
  const r = await del("?all=1", { origin: "https://evil.example" });
  assert.equal(r.status, 403);
  assert.ok(jar.has("pg_session"), "still signed in");
  assert.deepEqual(auth.calls.revoke, []);
});

test("sign-out everywhere without a session revokes nothing; a provider failure is reported but this browser is still signed out", async () => {
  assert.equal((await del("?all=1")).status, 200);
  assert.deepEqual(auth.calls.revoke, []);

  await signIn({ uid: "u11" });
  const original = auth.revokeRefreshTokens;
  auth.revokeRefreshTokens = async () => { throw new Error("auth/internal-error"); };
  try {
    const r = await del("?all=1");
    assert.equal(r.status, 502);
    assert.equal((await r.json()).code, "REVOKE_FAILED");
    assert.equal(hasSessionCookies(), false);
  } finally { auth.revokeRefreshTokens = original; }
});

// ---------------------------------------------------------------- the guard

const req = (headers = SAME) => new Request("http://localhost/api/account", { method: "POST", headers });

test("guardAccount: off -> 404, anonymous -> 401, cross-site (mutating) -> 403, unverified -> 403", async () => {
  delete process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED;
  assert.equal((await guardAccount(req())).response.status, 404);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";

  const anon = await guardAccount(req());
  assert.equal(anon.ok, false); assert.equal(anon.response.status, 401);
  assert.equal((await anon.response.json()).code, "NOT_SIGNED_IN");

  await signIn({ uid: "u12", email: "pw@example.com", emailVerified: false, provider: "password" });
  const cross = await guardAccount(req({ origin: "https://evil.example" }), { mutating: true });
  assert.equal(cross.response.status, 403);
  assert.equal((await cross.response.json()).code, "FORBIDDEN_ORIGIN");
  assert.equal((await guardAccount(req({ origin: "https://evil.example" }))).ok, true, "reads don't need the origin check");

  const unverified = await guardAccount(req(), { verifiedOnly: true });
  assert.equal(unverified.response.status, 403);
  assert.equal((await unverified.response.json()).code, "EMAIL_NOT_VERIFIED");
  assert.equal((await guardAccount(req())).ok, true, "an unverified session is still a session");
});

test("guardAccount hands back the verified identity and refuses a cancelled session on the very next request", async () => {
  await signIn({ uid: "u13", email: "ok@example.com" });
  const g = await guardAccount(req(), { mutating: true, verifiedOnly: true });
  assert.equal(g.ok, true);
  assert.equal(g.session.uid, "u13");
  assert.equal(g.session.email, "ok@example.com");

  await auth.revokeRefreshTokens("u13");
  assert.equal((await guardAccount(req())).response.status, 401);

  await signIn({ uid: "u14" });
  await auth.deleteUser("u14");
  assert.equal((await guardAccount(req())).response.status, 401, "a deleted account is signed out immediately");
});
