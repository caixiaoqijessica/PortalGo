// Verifies the kill-switch server action (app/admin/actions.ts) with mocked cookies, redirect and Firestore.
const assert = require("node:assert/strict");
const path = require("node:path");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks, Redirect } = require("../helpers/mocks");

const cookieJar = new Map();
const store = {
  get: (n) => (cookieJar.has(n) ? { name: n, value: cookieJar.get(n) } : undefined),
  set: (n, v, o) => { cookieJar.set(n, v); store.lastSetOptions = o; },
  delete: (o) => cookieJar.delete(typeof o === "string" ? o : o.name),
};
const db = new FakeDb();
installMocks({ db, cookieStore: store });

process.env.FIREBASE_PROJECT_ID = "x"; process.env.FIREBASE_CLIENT_EMAIL = "y@z"; process.env.FIREBASE_PRIVATE_KEY = "k";
const TOKEN = "a-sufficiently-long-test-token-1234"; process.env.ADMIN_TOKEN = TOKEN;

const actions = require(path.join(out, "app/admin/actions.js"));
const auth = require(path.join(out, "lib/admin-auth.js"));
const flags = require(path.join(out, "lib/guardrails/flags.js"));

const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
async function run(fn, ...args) { try { await fn(...args); return { redirect: null }; } catch (e) { if (e instanceof Redirect) return { redirect: e.url }; throw e; } }
const flagDoc = () => db.docs.get("config/runtime"); const audit = () => [...db.docs.entries()].filter(([k]) => k.startsWith("admin_audit/"));
const signIn = () => cookieJar.set(auth.ADMIN_COOKIE, auth.adminSessionValue());
const signOut = () => cookieJar.clear();

const { test } = require("node:test");

(async () => {
  await test("wrong token: redirected back with error, no cookie", async () => {
    signOut(); const r = await run(actions.loginAction, form({ token: "wrong-wrong-wrong-wrong" }));
    assert.equal(r.redirect, "/admin/runs?error=1"); assert.equal(cookieJar.size, 0);
  });
  await test("right token: session cookie is httpOnly, strict, /admin-scoped, 8 h, and not the token", async () => {
    signOut(); const r = await run(actions.loginAction, form({ token: TOKEN }));
    assert.equal(r.redirect, "/admin/runs"); const o = store.lastSetOptions;
    assert.equal(o.httpOnly, true); assert.equal(o.sameSite, "strict"); assert.equal(o.path, "/admin"); assert.equal(o.maxAge, 8 * 3600);
    assert.notEqual(cookieJar.get(auth.ADMIN_COOKIE), TOKEN);
  });
  await test("login is impossible when ADMIN_TOKEN is unset or too short", async () => {
    signOut(); const keep = process.env.ADMIN_TOKEN; process.env.ADMIN_TOKEN = "short";
    const r = await run(actions.loginAction, form({ token: "short" })); process.env.ADMIN_TOKEN = keep;
    assert.equal(r.redirect, "/admin/runs?error=1"); assert.equal(cookieJar.size, 0);
  });

  await test("NOT signed in: refused, flag and audit untouched (server actions are public endpoints)", async () => {
    signOut(); flags.resetFlagCache();
    const r = await run(actions.setGenerationAction, form({ enable: "false", confirm: "on", note: "evil" }));
    assert.equal(r.redirect, "/admin/runs"); assert.equal(flagDoc(), undefined); assert.equal(audit().length, 0);
  });
  await test("forged/stale cookie value is refused too", async () => {
    cookieJar.set(auth.ADMIN_COOKIE, "deadbeef");
    const r = await run(actions.setGenerationAction, form({ enable: "false", confirm: "on" }));
    assert.equal(flagDoc(), undefined); assert.equal(r.redirect, "/admin/runs");
  });
  await test("pausing without the confirmation box is refused", async () => {
    signIn(); const r = await run(actions.setGenerationAction, form({ enable: "false", note: "x" }));
    assert.equal(r.redirect, "/admin/runs?controls=confirm"); assert.equal(flagDoc(), undefined); assert.equal(audit().length, 0);
  });
  await test("pausing with confirmation writes the flag AND an audit entry (note truncated to 200 chars)", async () => {
    const r = await run(actions.setGenerationAction, form({ enable: "false", confirm: "on", note: "  " + "x".repeat(300) + "  " }));
    assert.equal(r.redirect, "/admin/runs"); assert.equal(flagDoc().generationEnabled, false);
    assert.equal(audit().length, 1); const a = audit()[0][1];
    assert.equal(a.action, "pause_generation"); assert.equal(a.enabled, false); assert.equal(a.note.length, 200); assert.ok(a.at);
    assert.equal(flagDoc().note.length, 200);
  });
  await test("the pause takes effect immediately for the request path (flag cache is busted)", async () => {
    const { FirestoreFlagStore } = require(path.join(out, "lib/guardrails/firestore-stores.js"));
    const s = await flags.getGenerationState(new FirestoreFlagStore(), { generationEnabledByEnv: true });
    assert.equal(s.enabled, false); assert.equal(s.source, "flag");
  });
  await test("resuming needs no confirmation and is audited", async () => {
    const r = await run(actions.setGenerationAction, form({ enable: "true", note: "fixed" }));
    assert.equal(r.redirect, "/admin/runs"); assert.equal(flagDoc().generationEnabled, true);
    assert.equal(audit().length, 2); assert.ok(audit().some(([, a]) => a.action === "resume_generation" && a.note === "fixed"));
  });
  await test("storage failure -> error notice and NOTHING changed", async () => {
    db.failBatch = true; const before = JSON.stringify([...db.docs.entries()]);
    const r = await run(actions.setGenerationAction, form({ enable: "false", confirm: "on", note: "incident" })); db.failBatch = false;
    assert.equal(r.redirect, "/admin/runs?controls=error"); assert.equal(JSON.stringify([...db.docs.entries()]), before);
  });
  await test("missing Firebase config -> clear notice", async () => {
    const keep = process.env.FIREBASE_PROJECT_ID; delete process.env.FIREBASE_PROJECT_ID;
    const r = await run(actions.setGenerationAction, form({ enable: "false", confirm: "on", note: "incident" })); process.env.FIREBASE_PROJECT_ID = keep;
    assert.equal(r.redirect, "/admin/runs?controls=nofirebase");
  });
  await test("logout clears the session cookie", async () => {
    signIn(); await run(actions.logoutAction); assert.equal(cookieJar.has(auth.ADMIN_COOKIE), false);
  });

})().catch((e) => { console.error("HARNESS ERROR", e); process.exitCode = 1; });
