// Demo mode's switch and its safety rules (lib/demo/mode.ts), and how it touches admin users, health
// and counters. The rule that matters most: it must never shadow a real backend.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { OUT, ROOT } = require("../helpers/paths");
const M = require(path.join(OUT, "lib/demo/mode.js"));
const U = require(path.join(OUT, "lib/admin-users.js"));

const REAL_FIREBASE = { FIREBASE_PROJECT_ID: "p", FIREBASE_CLIENT_EMAIL: "e@x.iam", FIREBASE_PRIVATE_KEY: "key" };

test("off unless explicitly asked for", () => {
  assert.equal(M.isDemoMode({}), false);
  for (const v of ["", "false", "0", "no", "off", "demo", "2"]) assert.equal(M.isDemoMode({ DEMO_MODE: v }), false, JSON.stringify(v));
});

test("on for the usual truthy spellings", () => {
  for (const v of ["true", "TRUE", " True ", "1", "yes", "on"]) assert.equal(M.isDemoMode({ DEMO_MODE: v }), true, JSON.stringify(v));
});

test("SAFETY: real Firebase credentials keep demo mode OFF, so it can't hide real data", () => {
  assert.equal(M.isDemoMode({ DEMO_MODE: "true", ...REAL_FIREBASE }), false);
  assert.match(M.demoModeConflict({ DEMO_MODE: "true", ...REAL_FIREBASE }), /stays off so it can't hide your real data/);
});

test("SAFETY: a real Supabase service key does the same", () => {
  assert.equal(M.isDemoMode({ DEMO_MODE: "true", SUPABASE_SERVICE_ROLE_KEY: "service-key" }), false);
});

test("partial or blank credentials don't count as real (that is how the demo script blanks them)", () => {
  assert.equal(M.isDemoMode({ DEMO_MODE: "true", FIREBASE_PROJECT_ID: "p" }), true);
  assert.equal(M.isDemoMode({ DEMO_MODE: "true", FIREBASE_PROJECT_ID: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", SUPABASE_SERVICE_ROLE_KEY: "  " }), true);
  assert.equal(M.hasRealBackends({}), false);
});

test("a conflict is only reported when demo mode was asked for", () => {
  assert.equal(M.demoModeConflict({}), null); assert.equal(M.demoModeConflict(REAL_FIREBASE), null); assert.equal(M.demoModeConflict({ DEMO_MODE: "true" }), null);
});

test("the published demo accounts are valid admin users: three roles, unique tokens long enough to be accepted", () => {
  assert.deepEqual(M.DEMO_USERS.map((u) => u.role).sort(), ["operator", "owner", "viewer"]);
  assert.equal(new Set(M.DEMO_USERS.map((u) => u.token)).size, 3);
  for (const u of M.DEMO_USERS) assert.ok(u.token.length >= U.MIN_TOKEN_LENGTH && /^[a-z0-9_-]{1,32}$/.test(u.name), u.name);
});

test("demo mode with nothing configured signs people in with the demo accounts", () => {
  const r = U.parseAdminUsers({ DEMO_MODE: "true" });
  assert.deepEqual(r.users.map((u) => `${u.name}:${u.role}`), ["alice:owner", "bob:operator", "carol:viewer"]);
});

test("demo accounts exist ONLY in demo mode: a normal deployment gets no console from them", () => {
  assert.deepEqual(U.parseAdminUsers({}).users, []);
  assert.deepEqual(U.parseAdminUsers({ DEMO_MODE: "false" }).users, []);
  assert.deepEqual(U.parseAdminUsers({ DEMO_MODE: "true", ...REAL_FIREBASE }).users, [], "demo is off when real credentials exist, and so are its accounts");
});

test("explicitly configured users win over the demo accounts", () => {
  const token = "my-own-owner-token-0123456789";
  const r = U.parseAdminUsers({ DEMO_MODE: "true", ADMIN_USERS: `zed:owner:${token}` });
  assert.deepEqual(r.users.map((u) => u.name), ["zed"]);
  assert.deepEqual(U.parseAdminUsers({ DEMO_MODE: "true", ADMIN_TOKEN: token }).users.map((u) => u.name), ["admin"]);
});

test("the demo launcher blanks every real credential, so a developer's .env.local can't leak into a demo", () => {
  const script = fs.readFileSync(path.join(ROOT, "scripts/demo.js"), "utf8");
  const blanked = script.slice(script.indexOf("const BLANKED"), script.indexOf("const env = "));
  for (const name of [
    "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL",
    "ZHIPU_API_KEY", "GOOGLE_PLACES_API_KEY", "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY", "NEXT_PUBLIC_GA_MEASUREMENT_ID", "ADMIN_TOKEN", "ADMIN_USERS", "ALERT_WEBHOOK_URL",
  ]) assert.ok(blanked.includes(`"${name}"`), `${name} must be blanked`);
  assert.match(script, /DEMO_MODE: "true"/);
});

test("package.json offers `npm run demo`", () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts.demo, "node scripts/demo.js");
});
