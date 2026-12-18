// The REAL /api/generate with signed-in people, against the in-memory Firestore, the fake sign-in
// provider and a stubbed network: who counts as signed in, whose quota is used, the email gate,
// and the automatic saving of finished lists.
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { FakeAuth } = require("../helpers/fake-auth");
const { createFakeSupabase } = require("../helpers/fake-supabase");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");

const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
  set: (n, v) => jar.set(n, v),
  delete: (n) => jar.delete(typeof n === "string" ? n : n.name),
};
const db = new FakeDb();
const auth = new FakeAuth();
const supabase = createFakeSupabase();
const sb = supabase.tables;
const afterTasks = [];
installMocks({ db, auth, supabase, afterTasks, cookieStore });

setFakeFirebaseEnv();
process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
process.env.SUPABASE_URL = "http://sb.local"; process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
process.env.DAILY_RUNS_PER_USER = "1000"; process.env.DAILY_RUNS_PER_ANON = "1000"; process.env.HOURLY_RUNS_PER_IP = "100000"; process.env.DAILY_RUN_BUDGET = "100000";
process.env.RUN_LOG_HASH_SALT = "harness-salt"; process.env.ZHIPU_API_KEY = "test-key";
delete process.env.DEMO_MODE;

const generate = require(path.join(out, "app/api/generate/route.js"));
const expStore = require(path.join(out, "lib/experiments/store.js"));
const flags = require(path.join(out, "lib/guardrails/flags.js"));
const store = require(path.join(out, "lib/accounts/store.js"));
const { hashEmail } = require(path.join(out, "lib/observability/run-tracker.js"));
const { DEMO_VIDEO_URLS } = require(path.join(out, "lib/mock-data.js"));

// ---------- network stub ----------
let fetchCalls = [];
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
global.fetch = async (input) => {
  const url = String(input); fetchCalls.push(new URL(url).host);
  if (url.includes("youtube.com/oembed")) return json({ title: "3 hidden Tokyo bars: Bar Trench, Bar Benfiddich, Gen Yamamoto - follow for more", author_name: "creator" });
  if (url.includes("open.bigmodel.cn")) {
    return json({ choices: [{ message: { content: JSON.stringify({ destination: "Tokyo", country: "Japan", title: "Tokyo bars", days: [], places: [
      { name: "Bar Trench", confidence: 95, whyVisit: "Absinthe-led cocktails in a tiny Ebisu bar.", evidence: "Bar Trench", order: 1 },
      { name: "Bar Benfiddich", confidence: 95, whyVisit: "Herb-garden cocktails made from scratch in Shinjuku.", evidence: "Bar Benfiddich", order: 2 },
      { name: "Gen Yamamoto", confidence: 92, whyVisit: "Omakase-style tasting cocktails at a quiet counter.", evidence: "Gen Yamamoto", order: 3 }] }) } }] });
  }
  if (url.includes("nominatim.openstreetmap.org")) return json([{ lat: "35.6467", lon: "139.7100" }]);
  return new Response("unexpected " + url, { status: 500 });
};
const origLog = console.log;
console.log = (...a) => { const s = a.join(" "); if (!(s.startsWith("{") && s.includes('"event":"generation_run"'))) origLog(...a); };

let uniq = 0;
const yt = () => `https://www.youtube.com/shorts/ACC-${++uniq}`;
const SAME = { "sec-fetch-site": "same-origin" };

/** Sign in through the real exchange route, so the cookie is exactly what a browser would hold. */
async function signInAs(identity) {
  const session = require(path.join(out, "app/api/auth/session/route.js"));
  const r = await session.POST(new Request("http://localhost/api/auth/session", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "7.7.7.7", ...SAME },
    body: JSON.stringify({ idToken: auth.idToken(identity) }),
  }));
  assert.equal(r.status, 200);
}

async function gen(body, { ip = "9.9.9.9" } = {}) {
  fetchCalls = []; afterTasks.length = 0;
  const res = await generate.POST(new Request("http://localhost/api/generate", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body),
  }));
  let lines = null; let body_ = null;
  if ((res.headers.get("content-type") ?? "").includes("ndjson")) lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  else body_ = await res.json().catch(() => null);
  await Promise.all(afterTasks.map((t) => t()));
  return { status: res.status, lines, body: body_, calls: [...fetchCalls] };
}
const complete = (r) => r.lines[r.lines.length - 1];
const lastRun = () => sb.generation_runs[sb.generation_runs.length - 1];
const counter = (hash) => [...db.docs.entries()].filter(([k]) => k.startsWith("usage_counters/user_") && k.endsWith(hash)).reduce((n, [, v]) => n + (v.count ?? 0), 0);
const lead = (email) => db.docs.get(`leads/${createHash("sha256").update(email).digest("hex")}`);
const setExp = (cfg) => { expStore.resetExperimentCache(); flags.resetFlagCache(); db.docs.set("config/experiments", cfg); };

const ALICE = { uid: "alice", email: "Alice@Example.com", provider: "google.com" };

beforeEach(() => {
  db.docs.clear(); jar.clear();
  db.failTransactions = false; db.failGets = false;
  auth.deleted.clear(); auth.revokedAtSeq.clear();
  sb.generation_runs.length = 0;
  setExp({});
});

// ---------------------------------------------------------------- identity

test("a signed-in person generates with no email field: the gate is skipped and the account's address is used", async () => {
  await signInAs(ALICE);
  const r = await gen({ videoUrl: yt() });
  assert.equal(r.status, 200);
  assert.equal(complete(r).type, "complete");
  assert.equal(complete(r).itinerary.places.length, 3);
  assert.equal(counter(hashEmail("alice@example.com")), 1, "quota is the same counter a typed email would use");
  assert.equal(lead("alice@example.com").generationCount, 1);
  assert.equal(lastRun().email_hash, hashEmail("alice@example.com"));
  assert.equal(lastRun().status, "success");
});

test("what the page sends is ignored for a signed-in person: nobody can spend someone else's quota", async () => {
  await signInAs(ALICE);
  const r = await gen({ videoUrl: yt(), email: "victim@example.com" });
  assert.equal(r.status, 200);
  assert.equal(counter(hashEmail("victim@example.com")), 0);
  assert.equal(lead("victim@example.com"), undefined);
  assert.equal(counter(hashEmail("alice@example.com")), 1);

  // Even a malformed typed address is not an error: it is not used at all.
  assert.equal((await gen({ videoUrl: yt(), email: "not an email" })).status, 200);
});

test("signed-in people are in neither arm of the email-gate experiment", async () => {
  setExp({ email_gate: { treatmentPercent: 100, params: {}, updatedAt: "2026-12-03T00:00:00.000Z" } });
  const visitorId = randomUUID();
  const anon = await gen({ videoUrl: yt(), visitorId });
  assert.equal(anon.status, 200);
  assert.equal(lastRun().experiments.email_gate.variant, "treatment", "an anonymous visitor is assigned");

  await signInAs(ALICE);
  assert.equal((await gen({ videoUrl: yt(), visitorId })).status, 200);
  assert.equal("email_gate" in lastRun().experiments, false, "a signed-in person is not counted in the experiment");
});

test("an anonymous visitor still has to give an email (the account feature never loosens the gate)", async () => {
  const r = await gen({ videoUrl: yt() });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "email is required");
  assert.equal(r.calls.length, 0);
  assert.equal((await gen({ videoUrl: yt(), email: "typed@example.com" })).status, 200);
  assert.equal(counter(hashEmail("typed@example.com")), 1);
});

test("an unverified password account is treated as anonymous: it must type an email and nothing is saved to it", async () => {
  await signInAs({ uid: "pw", email: "pw@example.com", emailVerified: false, provider: "password" });
  const none = await gen({ videoUrl: yt() });
  assert.equal(none.status, 400, "no free pass without a verified address");

  const r = await gen({ videoUrl: yt(), email: "typed@example.com" });
  assert.equal(r.status, 200);
  assert.equal("savedToAccount" in complete(r), false);
  assert.equal(counter(hashEmail("typed@example.com")), 1);
  assert.equal(counter(hashEmail("pw@example.com")), 0);
  assert.equal(db.docs.has("users/pw"), false);
});

test("a cancelled session stops counting as signed in immediately", async () => {
  await signInAs(ALICE);
  assert.equal((await gen({ videoUrl: yt() })).status, 200);
  await auth.revokeRefreshTokens("alice");
  const r = await gen({ videoUrl: yt() });
  assert.equal(r.status, 400, "back to anonymous: an email is required");
});

test("accounts switched off: a leftover cookie changes nothing", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "false";
  try {
    assert.equal((await gen({ videoUrl: yt() })).status, 400);
  } finally { process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true"; }
});

// ---------------------------------------------------------------- saving

test("a finished list is saved to the account and reported as saved", async () => {
  await signInAs(ALICE);
  const r = await gen({ videoUrl: yt() });
  const done = complete(r);
  assert.equal(done.savedToAccount, true);

  const [meta] = await store.getUserLists("alice");
  assert.equal(meta.id, done.itinerary.id);
  assert.equal(meta.placeCount, 3);
  assert.equal((await store.getSavedList("alice", done.itinerary.id)).places.length, 3);
  assert.equal(db.docs.has(`saved_lists/alice_${done.itinerary.id}`), true);
  assert.equal(JSON.stringify([...db.docs.values()].filter((v) => typeof v.payload === "string" && v.savedAt)).includes("extractionDebug"), false);
});

test("anonymous results carry no 'saved' flag at all", async () => {
  const r = await gen({ videoUrl: yt(), email: "anon@example.com" });
  assert.equal("savedToAccount" in complete(r), false);
  assert.equal([...db.docs.keys()].some((k) => k.startsWith("saved_lists/")), false);
});

test("a cache hit is saved to the second person's account too, with no upstream calls and no quota", async () => {
  const url = yt();
  await signInAs(ALICE);
  const first = await gen({ videoUrl: url });
  const id = complete(first).itinerary.id;

  jar.clear();
  await signInAs({ uid: "bob", email: "bob@example.com", provider: "apple.com" });
  const second = await gen({ videoUrl: url }, { ip: "8.8.8.8" });
  assert.equal(second.calls.length, 0);
  assert.equal(complete(second).itinerary.id, id);
  assert.equal(complete(second).savedToAccount, true);
  assert.equal(counter(hashEmail("bob@example.com")), 0, "a cache hit uses no quota");
  assert.deepEqual((await store.getUserLists("bob")).map((l) => l.id), [id]);
  assert.deepEqual((await store.getUserLists("alice")).map((l) => l.id), [id]);

  // Two separate private copies: removing Alice's leaves Bob's.
  await store.deleteSavedList("alice", id);
  assert.equal((await store.getSavedList("bob", id)).id, id);
});

test("saving failures never fail the list: it is delivered, flagged as not saved, and logged as a degrading issue", async () => {
  await signInAs(ALICE);
  const realCollection = db.collection.bind(db);
  db.collection = (name) => { if (name === "saved_lists") throw new Error("firestore unavailable"); return realCollection(name); };
  let r;
  try { r = await gen({ videoUrl: yt() }); } finally { db.collection = realCollection; }

  assert.equal(r.status, 200);
  assert.equal(complete(r).type, "complete");
  assert.equal(complete(r).savedToAccount, false);
  assert.equal(complete(r).itinerary.places.length, 3);
  assert.equal(lastRun().status, "degraded");
  assert.ok(lastRun().issues.some((i) => i.code === "LIST_SAVE_FAILED"));
  assert.equal(db.find("result_cache/").length, 1, "the result is still cached: a failed personal save is not a bad result");
  assert.deepEqual(await store.getUserLists("alice"), []);
});

test("a full account (100 lists) gets the list but is told it was not saved, and the run is not marked unhealthy", async () => {
  await signInAs(ALICE);
  const filler = Array.from({ length: store.MAX_SAVED_LISTS }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, title: "t", destination: "d", placeCount: 1, savedAt: "2026-01-01T00:00:00.000Z" }));
  db.docs.set("users/alice", { email: "alice@example.com", providers: ["google.com"], createdAt: "x", lastLoginAt: "x", lists: filler });

  const r = await gen({ videoUrl: yt() });
  assert.equal(complete(r).type, "complete");
  assert.equal(complete(r).savedToAccount, false);
  assert.equal(lastRun().status, "success", "a full account is the person's situation, not a fault");
  assert.equal((await store.getUserLists("alice")).length, 100);
});

test("sample data is never saved to an account", async () => {
  await signInAs(ALICE);
  const r = await gen({ videoUrl: DEMO_VIDEO_URLS.tokyo });
  assert.equal(complete(r).type, "complete");
  assert.equal(complete(r).itinerary.isDemo, true);
  assert.equal(complete(r).savedToAccount, false);
  assert.deepEqual(await store.getUserLists("alice"), []);
});
