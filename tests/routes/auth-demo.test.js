// "Continue as demo user": the demo's stand-in for signing in. It runs on the in-memory auth twin
// and Firestore that `npm run demo` uses (no mocks of either), goes through the same
// session-establishing path as a real sign-in, and does not exist anywhere else.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;
const { installMocks } = require("../helpers/mocks");

const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n).value } : undefined),
  set: (n, v, options) => jar.set(n, { value: v, options }),
  delete: (n) => jar.delete(typeof n === "string" ? n : n.name),
};
installMocks({ cookieStore }); // framework only: no firebase, no supabase

const REAL = ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
function setup({ demo = true, accounts = true, realBackend = false } = {}) {
  for (const k of REAL) delete process.env[k];
  delete process.env.DEMO_MODE; delete process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED;
  if (demo) process.env.DEMO_MODE = "true";
  if (accounts) process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  if (realBackend) { process.env.FIREBASE_PROJECT_ID = "p"; process.env.FIREBASE_CLIENT_EMAIL = "e@x"; process.env.FIREBASE_PRIVATE_KEY = "k"; }
  process.env.RUN_LOG_HASH_SALT = "demo-auth-salt";
  jar.clear();
}

const route = (p) => require(path.join(out, "app/api/auth", p, "route.js"));
const lib = (p) => require(path.join(out, "lib", p));
const SAME = { "sec-fetch-site": "same-origin" };
const demoPost = (headers = SAME) => route("demo").POST(new Request("http://localhost/api/auth/demo", { method: "POST", headers }));

test("in demo mode, one click signs in as the demo traveller with a real session", async () => {
  setup();
  const r = await demoPost();
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, user: { email: "demo.traveller@example.com", emailVerified: true } });
  assert.equal(jar.get("pg_session").options.httpOnly, true);
  assert.ok(jar.has("pg_signed_in"));

  const body = await (await route("me").GET()).json();
  assert.deepEqual(body, { enabled: true, signedIn: true, user: { email: "demo.traveller@example.com", emailVerified: true, provider: "demo" } });

  const s = await lib("auth/session.js").getSession({ checkRevoked: true });
  assert.equal(s.uid, "demo-traveller");

  // The account record lives in the demo's in-memory Firestore.
  const { getFirestoreDb } = lib("firebase-admin.js");
  assert.equal((await getFirestoreDb().collection("users").doc("demo-traveller").get()).exists, true);
});

test("the demo session can be cancelled and deleted like a real one", async () => {
  setup();
  await demoPost();
  const cookie = jar.get("pg_session").value;
  const { getAuthBackend } = lib("auth/server.js");
  await getAuthBackend().revokeUserSessions("demo-traveller");
  jar.set("pg_session", { value: cookie, options: {} });
  assert.equal(await lib("auth/session.js").getSession({ checkRevoked: true }), null);

  await demoPost(); // a fresh sign-in after revocation works
  assert.equal((await lib("auth/session.js").getSession({ checkRevoked: true }))?.uid, "demo-traveller");
  await getAuthBackend().deleteUser("demo-traveller");
  assert.equal(await lib("auth/session.js").getSession({ checkRevoked: true }), null);

  // Like signing up again with the real provider, the demo traveller can come back after deletion.
  assert.equal((await demoPost()).status, 200);
  assert.equal((await lib("auth/session.js").getSession({ checkRevoked: true }))?.uid, "demo-traveller");
});

test("a demo session cookie is not accepted when forged or from another process", async () => {
  setup();
  await demoPost();
  const [kind, payload, signature] = jar.get("pg_session").value.split(".");
  assert.equal((await lib("auth/session.js").getSession())?.uid, "demo-traveller", "the real cookie works");
  jar.set("pg_session", { value: `${kind}.${payload}.AAAA`, options: {} });
  assert.equal(await lib("auth/session.js").getSession(), null, "bad signature");
  const forged = Buffer.from(JSON.stringify({ uid: "admin", email: "a@b.c", email_verified: true, auth_time: 1, seq: 1, expMs: Date.now() + 1e9 })).toString("base64url");
  jar.set("pg_session", { value: `${kind}.${forged}.${signature}`, options: {} });
  assert.equal(await lib("auth/session.js").getSession(), null, "edited claims");
});

test("the demo sign-in does not exist outside demo mode, or with accounts off, or next to real credentials", async () => {
  for (const opts of [{ demo: false }, { accounts: false }, { realBackend: true }]) {
    setup(opts);
    const r = await demoPost();
    assert.equal(r.status, 404, JSON.stringify(opts));
    assert.equal(jar.size, 0);
  }
});

test("the demo sign-in refuses requests from other sites", async () => {
  setup();
  for (const headers of [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }, {}]) {
    assert.equal((await demoPost(headers)).status, 403);
  }
  assert.equal(jar.size, 0);
});

// ---------------------------------------------------------------- accounts in the demo

test("in demo mode the demo traveller can keep lists (everything in the demo is sample data), and nobody else can read them", async () => {
  setup();
  const generate = require(path.join(out, "app/api/generate/route.js"));
  const lists = route("../account/lists");
  const one = route("../account/lists/[id]");
  const DEMO_LINK = "https://www.tiktok.com/@traveltokyo/video/7123456789012345678";

  await demoPost();
  const res = await generate.POST(new Request("http://localhost/api/generate", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" },
    body: JSON.stringify({ videoUrl: DEMO_LINK }),
  }));
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  const done = lines[lines.length - 1];
  assert.equal(done.type, "complete");
  assert.equal(done.itinerary.isDemo, true);
  assert.equal(done.savedToAccount, true);

  const listed = await (await lists.GET(new Request("http://localhost/api/account/lists", { headers: SAME }))).json();
  assert.deepEqual(listed.lists.map((l) => l.id), [done.itinerary.id]);
  const read = await one.GET(new Request("http://localhost/x", { headers: SAME }), { params: Promise.resolve({ id: done.itinerary.id }) });
  assert.equal((await read.json()).isDemo, true, "still labelled as sample data");

  // Signed out, the same routes are closed.
  jar.clear();
  assert.equal((await lists.GET(new Request("http://localhost/api/account/lists", { headers: SAME }))).status, 401);
  assert.equal((await one.GET(new Request("http://localhost/x", { headers: SAME }), { params: Promise.resolve({ id: done.itinerary.id }) })).status, 401);
});
