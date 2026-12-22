// The REAL account routes (/api/account, /export, /lists, /lists/:id): who may call them, that every
// lookup is scoped to the signed-in person, and that deleting an account leaves nothing behind.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { FakeAuth } = require("../helpers/fake-auth");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");

const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
  set: (n, v) => jar.set(n, v),
  delete: (n) => jar.delete(typeof n === "string" ? n : n.name),
};
const db = new FakeDb();
const auth = new FakeAuth();
const afterTasks = [];
installMocks({ db, auth, cookieStore, afterTasks });

const route = (p) => require(path.join(out, "app/api", p, "route.js"));
const account = route("account");
const exportRoute = route("account/export");
const lists = route("account/lists");
const one = route("account/lists/[id]");
const session = route("auth/session");
const store = require(path.join(out, "lib/accounts/store.js"));
const { saveLeadEmail, getLeadByEmail } = require(path.join(out, "lib/firebase-admin.js"));

beforeEach(() => {
  db.docs.clear(); jar.clear();
  db.failTransactions = false; db.failGets = false;
  auth.deleted.clear(); auth.revokedAtSeq.clear();
  auth.calls = { revoke: [], delete: [], createSessionCookie: [] };
  setFakeFirebaseEnv();
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.RUN_LOG_HASH_SALT = "account-test-salt";
});

const SAME = { "sec-fetch-site": "same-origin" };
const CROSS = { "sec-fetch-site": "cross-site" };
async function call(fn, { method = "GET", headers = SAME, body, params } = {}) {
  const res = await fn(new Request("http://localhost/api/account", {
    method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), params ? { params: Promise.resolve(params) } : undefined);
  await Promise.all(afterTasks.splice(0).map((t) => t())); // work scheduled for after the response
  return res;
}

async function signInAs(identity) {
  jar.clear();
  const r = await session.POST(new Request("http://localhost/api/auth/session", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "7.7.7.7", ...SAME },
    body: JSON.stringify({ idToken: auth.idToken(identity) }),
  }));
  assert.equal(r.status, 200);
  return jar.get("pg_session");
}
const ALICE = { uid: "alice", email: "alice@example.com", provider: "google.com" };
const BOB = { uid: "bob", email: "bob@example.com", provider: "apple.com" };
const UNVERIFIED = { uid: "pw", email: "pw@example.com", emailVerified: false, provider: "password" };

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const itinerary = (o = {}) => ({ id: uuid(), title: "Trip", destination: "Lisbon", places: [{ name: "A" }, { name: "B" }], ...o });
const publish = (it) => { db.docs.set(`itineraries/${it.id}`, { payload: JSON.stringify(it), expireAt: new Date(Date.now() + 86_400_000) }); return it; };

// ---------------------------------------------------------------- who may call what

const ROUTES = [
  ["GET /api/account", () => call(account.GET), false],
  ["DELETE /api/account", () => call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } }), true],
  ["GET /export", () => call(exportRoute.GET), false],
  ["GET /lists", () => call(lists.GET), false],
  ["POST /lists", () => call(lists.POST, { method: "POST", body: { ids: [uuid()] } }), true],
  ["GET /lists/:id", () => call(one.GET, { params: { id: uuid() } }), false],
  ["DELETE /lists/:id", () => call(one.DELETE, { method: "DELETE", params: { id: uuid() } }), true],
];

test("with accounts off every account route is a 404", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "false";
  for (const [name, run] of ROUTES) assert.equal((await run()).status, 404, name);
});

test("anonymous callers get 401 from every account route", async () => {
  for (const [name, run] of ROUTES) {
    const r = await run();
    assert.equal(r.status, 401, name);
    assert.equal((await r.json()).code, "NOT_SIGNED_IN");
  }
});

test("a cancelled session gets 401 straight away", async () => {
  await signInAs(ALICE);
  await auth.revokeRefreshTokens("alice");
  for (const [name, run] of ROUTES) assert.equal((await run()).status, 401, name);
});

test("changing routes refuse requests from other sites, even when signed in", async () => {
  await signInAs(ALICE);
  const mine = itinerary();
  await store.saveListsForUser(ALICE, [mine]);
  const attempts = [
    () => call(account.DELETE, { method: "DELETE", headers: CROSS, body: { confirm: "DELETE" } }),
    () => call(lists.POST, { method: "POST", headers: CROSS, body: { ids: [uuid()] } }),
    () => call(one.DELETE, { method: "DELETE", headers: CROSS, params: { id: mine.id } }),
  ];
  for (const attempt of attempts) {
    const r = await attempt();
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "FORBIDDEN_ORIGIN");
  }
  assert.equal((await store.getUserLists("alice")).length, 1, "nothing was deleted");
  assert.equal(auth.calls.delete.length, 0);
});

test("an unverified account can see its own summary but not the data routes", async () => {
  await signInAs(UNVERIFIED);
  const summary = await call(account.GET);
  assert.equal(summary.status, 200);
  assert.deepEqual(await summary.json(), {
    email: "pw@example.com", emailVerified: false, provider: "password", listCount: 0, displayName: null,
    profile: { handle: null, bio: null, public: false },
  });
  for (const [name, run] of ROUTES.filter(([n]) => /export|lists/.test(n))) {
    const r = await run();
    assert.equal(r.status, 403, name);
    assert.equal((await r.json()).code, "EMAIL_NOT_VERIFIED");
  }
});

// ---------------------------------------------------------------- lists

test("GET /lists returns only this person's lists, newest first, without their content", async () => {
  const a = itinerary(); const b = itinerary();
  await store.saveListsForUser(ALICE, [a], new Date("2026-12-01T00:00:00Z"));
  await store.saveListsForUser(ALICE, [b], new Date("2026-12-02T00:00:00Z"));
  await store.saveListsForUser(BOB, [itinerary()]);
  await signInAs(ALICE);
  const body = await (await call(lists.GET)).json();
  assert.deepEqual(body.lists.map((l) => l.id), [b.id, a.id]);
  assert.equal(JSON.stringify(body).includes("places"), false, "titles and counts only");
});

test("POST /lists copies lists from the server's store and reports what it could not", async () => {
  await signInAs(ALICE);
  const real = publish(itinerary());
  const ghost = uuid();
  const r = await call(lists.POST, { method: "POST", body: { ids: [real.id, ghost] } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.saved, [real.id]);
  assert.deepEqual(body.notFound, [ghost]);
  assert.deepEqual((await store.getUserLists("alice")).map((l) => l.id), [real.id]);

  const claimed = () => [...db.docs.entries()].filter(([k]) => k.startsWith("metric_counters/lists_claimed_")).map(([, v]) => v.count);
  assert.deepEqual(claimed(), [1]);

  const again = await (await call(lists.POST, { method: "POST", body: { ids: [real.id] } })).json();
  assert.deepEqual(again.alreadySaved, [real.id]);
  assert.deepEqual(claimed(), [1], "nothing new was claimed, so nothing is counted");
});

test("POST /lists rejects malformed requests", async () => {
  await signInAs(ALICE);
  const bad = [
    undefined, {}, { ids: "x" }, { ids: [] }, { ids: [1, 2] }, { ids: [null] }, { ids: [{}] },
    { ids: ["x".repeat(65)] },
    { ids: Array.from({ length: 51 }, () => uuid()) },
  ];
  for (const body of bad) {
    const r = await call(lists.POST, { method: "POST", body });
    assert.equal(r.status, 400, JSON.stringify(body)?.slice(0, 40));
  }
  const ok = await call(lists.POST, { method: "POST", body: { ids: Array.from({ length: 50 }, () => uuid()) } });
  assert.equal(ok.status, 200, "exactly 50 is allowed");
});

test("one person cannot read or delete another's list, even knowing its id", async () => {
  const secret = itinerary({ title: "Bob's private plan" });
  await store.saveListsForUser(BOB, [secret]);
  await signInAs(ALICE);

  const read = await call(one.GET, { params: { id: secret.id } });
  assert.equal(read.status, 404);
  assert.equal((await read.text()).includes("Bob"), false);
  assert.equal((await call(one.DELETE, { method: "DELETE", params: { id: secret.id } })).status, 404);
  assert.equal((await store.getSavedList("bob", secret.id)).title, "Bob's private plan", "untouched");

  await signInAs(BOB);
  assert.equal((await (await call(one.GET, { params: { id: secret.id } })).json()).title, "Bob's private plan");
});

test("GET/DELETE /lists/:id refuse ids that are not list ids", async () => {
  await signInAs(ALICE);
  for (const id of ["../users/bob", "bob_x", "1", "%2e%2e", "a".repeat(200)]) {
    assert.equal((await call(one.GET, { params: { id } })).status, 404, id);
    assert.equal((await call(one.DELETE, { method: "DELETE", params: { id } })).status, 404, id);
  }
});

test("DELETE /lists/:id removes just that list and leaves the public share copy", async () => {
  const a = publish(itinerary()); const b = itinerary();
  await store.saveListsForUser(ALICE, [a, b]);
  await signInAs(ALICE);
  const r = await call(one.DELETE, { method: "DELETE", params: { id: a.id } });
  assert.deepEqual(await r.json(), { ok: true });
  assert.deepEqual((await store.getUserLists("alice")).map((l) => l.id), [b.id]);
  assert.ok(db.docs.has(`itineraries/${a.id}`));
  assert.equal((await call(one.DELETE, { method: "DELETE", params: { id: a.id } })).status, 404, "already gone");
});

test("a storage outage is a clear 503, not a crash or an empty list", async () => {
  await signInAs(ALICE);
  db.failGets = true;
  const r = await call(lists.GET);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, "LISTS_UNAVAILABLE");
});

// ---------------------------------------------------------------- export

test("export is a downloadable file of everything held about the person, and nobody else's", async () => {
  const mine = itinerary({ title: "Mine" }); const theirs = itinerary({ title: "Theirs" });
  await store.saveListsForUser(ALICE, [mine]);
  await store.saveListsForUser(BOB, [theirs]);
  await saveLeadEmail("alice@example.com", { source: "account" });
  await signInAs(ALICE);

  const r = await call(exportRoute.GET);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition"), /^attachment; filename=".+\.json"$/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const data = JSON.parse(await r.text());
  assert.equal(data.account.email, "alice@example.com");
  assert.deepEqual(data.lists.map((l) => l.title), ["Mine"]);
  assert.equal(data.lead.source, "account");
  assert.equal(JSON.stringify(data).includes("Theirs"), false);
  assert.equal(JSON.stringify(data).includes("bob"), false);
});

// ---------------------------------------------------------------- delete account

test("deleting needs the typed confirmation; without it nothing happens", async () => {
  await store.saveListsForUser(ALICE, [itinerary()]);
  await signInAs(ALICE);
  for (const body of [undefined, {}, { confirm: "delete" }, { confirm: "yes" }, { confirm: true }]) {
    const r = await call(account.DELETE, { method: "DELETE", body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal((await r.json()).code, "CONFIRMATION_REQUIRED");
  }
  assert.equal((await store.getUserLists("alice")).length, 1);
  assert.deepEqual(auth.calls.delete, []);
  assert.ok(jar.has("pg_session"));
});

test("deleting the account removes the record, every list, the lead and the sign-in, and signs out everywhere", async () => {
  const a = itinerary(); const b = itinerary();
  await store.saveListsForUser(ALICE, [a, b]);
  await store.saveListsForUser(BOB, [itinerary()]);
  await saveLeadEmail("alice@example.com", { source: "account" });
  await saveLeadEmail("bob@example.com", { source: "account" });
  const cookie = (await signInAs(ALICE));

  const r = await call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });

  assert.deepEqual(auth.calls.delete, ["alice"]);
  assert.equal(jar.has("pg_session"), false);
  assert.equal(jar.has("pg_signed_in"), false);
  assert.equal([...db.docs.keys()].some((k) => k.includes("alice")), false, "nothing under her id remains");
  assert.equal(await getLeadByEmail("alice@example.com"), null);
  assert.equal((await store.getUserLists("bob")).length, 1, "Bob is untouched");
  assert.ok(await getLeadByEmail("bob@example.com"));
  const metric = [...db.docs.entries()].find(([k]) => k.startsWith("metric_counters/account_deleted_"));
  assert.ok(metric, "the deletion is counted (no identity)");
  assert.equal(JSON.stringify(metric[1]).includes("alice"), false);

  // The cookie an old device still holds is dead.
  jar.set("pg_session", cookie);
  assert.equal((await call(account.GET)).status, 401);
});

test("an unverified account can delete itself, but cannot delete someone else's lead by typing their address", async () => {
  await saveLeadEmail("pw@example.com", { source: "gate_before" }); // the real owner of this address gave it to us earlier
  await store.saveListsForUser({ uid: "pw", email: null, provider: "password" }, [], new Date());
  await signInAs(UNVERIFIED);

  const r = await call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } });
  assert.equal(r.status, 200);
  assert.deepEqual(auth.calls.delete, ["pw"]);
  assert.equal(db.docs.has("users/pw"), false);
  assert.ok(await getLeadByEmail("pw@example.com"), "the lead belongs to whoever really owns the address");
});

test("if the final step fails the person is still signed in and can simply try again", async () => {
  await store.saveListsForUser(ALICE, [itinerary()]);
  await saveLeadEmail("alice@example.com", { source: "account" });
  await signInAs(ALICE);

  const realDelete = auth.deleteUser;
  auth.deleteUser = async () => { throw new Error("auth/internal-error"); };
  try {
    const failed = await call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).code, "DELETE_FAILED");
    assert.ok(jar.has("pg_session"), "still signed in, so the retry needs no new sign-in");
    assert.equal(db.docs.has("users/alice"), false, "the data is already gone, which is safe to repeat");
  } finally { auth.deleteUser = realDelete; }

  const retry = await call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } });
  assert.equal(retry.status, 200);
  assert.deepEqual(auth.calls.delete, ["alice"]);
});

test("if deleting the data fails nothing else is touched and the sign-in identity is kept", async () => {
  await store.saveListsForUser(ALICE, [itinerary()]);
  await signInAs(ALICE);
  const realCollection = db.collection.bind(db);
  db.collection = (name) => { if (name === "saved_lists") throw new Error("firestore unavailable"); return realCollection(name); };
  let r;
  try { r = await call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } }); } finally { db.collection = realCollection; }
  assert.equal(r.status, 502);
  assert.deepEqual(auth.calls.delete, [], "the identity is only removed after the data is gone");
  assert.ok(jar.has("pg_session"));
});
