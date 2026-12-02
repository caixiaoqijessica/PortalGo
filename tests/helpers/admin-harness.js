/**
 * Shared setup for tests that drive the REAL admin server actions as different people:
 * a cookie jar, a fake Firestore, three named users (owner, operator, viewer) and small helpers.
 * Call once per test file, before requiring anything under test.
 */
const path = require("node:path");
const { OUT } = require("./paths");
const { FakeDb } = require("./fake-firestore");
const { installMocks, Redirect, setFakeFirebaseEnv } = require("./mocks");

const TOKENS = {
  alice: "alice-owner-token-0123456789abc",
  bob: "bob-operator-token-0123456789ab",
  carol: "carol-viewer-token-0123456789a",
};

function createAdminHarness() {
  const jar = new Map();
  const cookieStore = {
    get: (n) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
    set: (n, v, o) => { jar.set(n, v); cookieStore.lastOptions = o; },
    delete: (o) => jar.delete(typeof o === "string" ? o : o.name),
  };
  const db = new FakeDb();
  const { requestHeaders } = installMocks({ db, cookieStore });
  setFakeFirebaseEnv();

  const usersEnv = () => `alice:owner:${TOKENS.alice},bob:operator:${TOKENS.bob},carol:viewer:${TOKENS.carol}`;
  process.env.ADMIN_USERS = usersEnv();
  delete process.env.ADMIN_TOKEN;
  delete process.env.ADMIN_LOGIN_MAX_FAILURES;
  process.env.RUN_LOG_HASH_SALT = "admin-harness-salt";

  const actions = require(path.join(OUT, "app/admin/actions.js"));
  const auth = require(path.join(OUT, "lib/admin-auth.js"));
  const flags = require(path.join(OUT, "lib/guardrails/flags.js"));
  const stores = require(path.join(OUT, "lib/guardrails/firestore-stores.js"));
  const expStore = require(path.join(OUT, "lib/experiments/store.js"));

  const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
  async function run(fn, ...args) {
    try { await fn(...args); return { redirect: null }; }
    catch (e) { if (e instanceof Redirect) return { redirect: e.url }; throw e; }
  }

  return {
    TOKENS, db, jar, cookieStore, requestHeaders, actions, auth, flags, stores, expStore, form, run,
    usersEnv,
    /** Sign in by setting the session cookie directly (login itself is tested separately). */
    as(name) { jar.set(auth.ADMIN_COOKIE, auth.adminSessionValue(name)); },
    signOut() { jar.clear(); },
    reset() { db.docs.clear(); flags.resetFlagCache(); expStore.resetExperimentCache(); db.failBatch = false; db.failGets = false; process.env.ADMIN_USERS = usersEnv(); },
    flagDoc: () => db.docs.get("config/runtime"),
    expDoc: () => db.docs.get("config/experiments"),
    /** Audit entries, oldest first, with their ids. */
    audit: () => [...db.docs.entries()].filter(([k]) => k.startsWith("admin_audit/")).map(([k, v]) => ({ id: k.slice("admin_audit/".length), ...v })),
  };
}

module.exports = { createAdminHarness, TOKENS };
