// The browser-side account helpers that don't need a browser: error wording, public config
// parsing, and the calls to PortalGo's own routes (fetch is stubbed).
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, afterEach } = require("node:test");
const out = require("../helpers/paths").OUT;
const { installMocks } = require("../helpers/mocks");

installMocks({ db: {} });

const errors = require(path.join(out, "lib/auth/errors.js"));
const clientConfig = require(path.join(out, "lib/auth/client-config.js"));
const serverConfig = require(path.join(out, "lib/auth/config.js"));
const sessionClient = require(path.join(out, "lib/auth/session-client.js"));

const err = (code) => Object.assign(new Error("firebase text we must never show"), { code });

// ---------------------------------------------------------------- error wording

test("every wrong-credentials code gets the same sentence, so nothing reveals which emails have accounts", () => {
  const messages = ["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-login-credentials"]
    .map((c) => errors.firebaseErrorMessage(err(c)));
  assert.equal(new Set(messages).size, 1);
  assert.match(messages[0], /don't match/);
});

test("'email already in use' does not confirm that an account exists", () => {
  const m = errors.firebaseErrorMessage(err("auth/email-already-in-use"));
  assert.doesNotMatch(m, /already (registered|exists|in use)/i);
  assert.match(m, /If you already have one/);
});

test("closing the sign-in window is silent; provider text is never shown", () => {
  for (const c of ["auth/popup-closed-by-user", "auth/cancelled-popup-request"]) {
    assert.equal(errors.firebaseErrorMessage(err(c)), null);
    assert.equal(errors.isUserCancel(err(c)), true);
  }
  for (const e of [err("auth/something-new"), new Error("boom"), null, undefined, "x", { code: 5 }]) {
    const m = errors.firebaseErrorMessage(e);
    assert.equal(m, "Something went wrong signing in. Please try again.");
  }
  for (const c of ["auth/too-many-requests", "auth/network-request-failed", "auth/weak-password", "auth/expired-action-code", "auth/user-disabled", "auth/unauthorized-domain"]) {
    const m = errors.firebaseErrorMessage(err(c));
    assert.ok(m && !m.includes("firebase text"), c);
  }
});

test("only popup problems fall back to the redirect flow, and only where it can finish", () => {
  for (const c of ["auth/popup-blocked", "auth/operation-not-supported-in-this-environment", "auth/web-storage-unsupported"]) {
    assert.equal(errors.shouldFallBackToRedirect(err(c), true), true, c);
    assert.equal(errors.shouldFallBackToRedirect(err(c), false), false, c);
    assert.match(errors.firebaseErrorMessage(err(c)), /browser/, c);
  }
  for (const c of ["auth/invalid-credential", "auth/popup-closed-by-user", "auth/network-request-failed"]) {
    assert.equal(errors.shouldFallBackToRedirect(err(c), true), false, c);
  }
});

// ---------------------------------------------------------------- public config

test("the browser and the server agree on what switches accounts on", () => {
  // The server also needs a backend; demo mode supplies one, so the flag alone decides.
  const saved = { demo: process.env.DEMO_MODE, id: process.env.FIREBASE_PROJECT_ID, sb: process.env.SUPABASE_SERVICE_ROLE_KEY };
  process.env.DEMO_MODE = "true"; delete process.env.FIREBASE_PROJECT_ID; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    for (const v of ["true", "TRUE", " 1 ", "yes", "on", "false", "0", "", "maybe", undefined]) {
      const client = clientConfig.accountsFlagOn({ NEXT_PUBLIC_ACCOUNTS_ENABLED: v });
      const server = serverConfig.accountsEnabled({ NEXT_PUBLIC_ACCOUNTS_ENABLED: v });
      assert.equal(client, server, JSON.stringify(v));
    }
  } finally {
    for (const [k, v] of [["DEMO_MODE", saved.demo], ["FIREBASE_PROJECT_ID", saved.id], ["SUPABASE_SERVICE_ROLE_KEY", saved.sb]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("the Firebase web config needs all four parts", () => {
  const full = {
    NEXT_PUBLIC_FIREBASE_API_KEY: " key ",
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "p.firebaseapp.com",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: "p",
    NEXT_PUBLIC_FIREBASE_APP_ID: "1:2:web:3",
  };
  assert.deepEqual(clientConfig.firebaseClientConfig(full), { apiKey: "key", authDomain: "p.firebaseapp.com", projectId: "p", appId: "1:2:web:3" });
  for (const missing of Object.keys(full)) {
    assert.equal(clientConfig.firebaseClientConfig({ ...full, [missing]: "  " }), null, missing);
    const { [missing]: _drop, ...rest } = full; void _drop;
    assert.equal(clientConfig.firebaseClientConfig(rest), null, missing);
  }
});

test("the auth emulator host is only honoured outside production and only when well formed", () => {
  const env = { NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" };
  assert.equal(clientConfig.authEmulatorHost(env, "development"), "127.0.0.1:9099");
  assert.equal(clientConfig.authEmulatorHost(env, undefined), "127.0.0.1:9099");
  assert.equal(clientConfig.authEmulatorHost(env, "production"), null, "never in a production build");
  for (const bad of ["evil.example/path", "http://x:1", "x", "x:99999999", "", " "]) {
    assert.equal(clientConfig.authEmulatorHost({ NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: bad }, "development"), null, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------- calls to PortalGo

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("exchangeIdToken posts the token and returns the user, or the server's own message", async () => {
  let call;
  global.fetch = async (url, init) => { call = { url, init }; return json({ ok: true, user: { email: "a@b.c", emailVerified: true } }); };
  assert.deepEqual(await sessionClient.exchangeIdToken("tok"), { ok: true, user: { email: "a@b.c", emailVerified: true } });
  assert.equal(call.url, "/api/auth/session");
  assert.equal(call.init.method, "POST");
  assert.deepEqual(JSON.parse(call.init.body), { idToken: "tok" });

  global.fetch = async () => json({ error: "That sign-in has expired. Please sign in again.", code: "STALE_SIGN_IN" }, 401);
  assert.deepEqual(await sessionClient.exchangeIdToken("tok"), { ok: false, message: "That sign-in has expired. Please sign in again.", code: "STALE_SIGN_IN" });
});

test("exchange failures that aren't JSON, or never arrive, become readable messages", async () => {
  global.fetch = async () => new Response("<html>502</html>", { status: 502 });
  const bad = await sessionClient.exchangeIdToken("tok");
  assert.equal(bad.ok, false);
  assert.match(bad.message, /couldn't sign you in/);

  global.fetch = async () => { throw new TypeError("fetch failed"); };
  const offline = await sessionClient.exchangeIdToken("tok");
  assert.equal(offline.ok, false);
  assert.equal(offline.code, "NETWORK_ERROR");
  assert.match(offline.message, /couldn't reach PortalGo/);
});

test("a 200 without a user is not treated as signed in", async () => {
  global.fetch = async () => json({ ok: true });
  assert.equal((await sessionClient.exchangeIdToken("tok")).ok, false);
});

test("signOutOnServer and fetchMe never throw", async () => {
  const urls = [];
  global.fetch = async (url, init) => { urls.push([url, init?.method]); return json({ ok: true }); };
  assert.deepEqual(await sessionClient.signOutOnServer(), { ok: true });
  assert.deepEqual(await sessionClient.signOutOnServer(true), { ok: true });
  assert.deepEqual(urls, [["/api/auth/session", "DELETE"], ["/api/auth/session?all=1", "DELETE"]]);

  global.fetch = async () => json({ error: "nope" }, 502);
  assert.deepEqual(await sessionClient.signOutOnServer(true), { ok: false, message: "nope" });
  global.fetch = async () => { throw new Error("offline"); };
  assert.equal((await sessionClient.signOutOnServer()).ok, false);
  assert.equal(await sessionClient.fetchMe(), null);

  global.fetch = async () => json({ enabled: true, signedIn: true, user: { email: "a@b.c", emailVerified: true } });
  assert.equal((await sessionClient.fetchMe()).signedIn, true);
  global.fetch = async () => json({}, 500);
  assert.equal(await sessionClient.fetchMe(), null);
});

test("the sign-in page offers the listed methods, and all but Apple when none are", () => {
  const methods = (v) => clientConfig.signInMethods({ NEXT_PUBLIC_SIGN_IN_METHODS: v });
  for (const none of [undefined, "", " , ", "facebook"]) assert.deepEqual(methods(none), ["google", "email_link", "password"]);
  assert.deepEqual(methods("password"), ["password"]);
  assert.deepEqual(methods(" Password , APPLE, facebook"), ["apple", "password"]);
});
