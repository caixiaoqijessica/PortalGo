// The REAL share routes (/api/account/lists/:id/share), the display-name route (PATCH /api/account)
// and saving through a link (POST /api/account/lists with shareIds): who may call them, and that a
// person can only ever change their own links.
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
const lists = route("account/lists");
const share = route("account/lists/[id]/share");
const session = route("auth/session");
const store = require(path.join(out, "lib/accounts/store.js"));
const shares = require(path.join(out, "lib/accounts/shares.js"));

beforeEach(() => {
  db.docs.clear(); jar.clear();
  db.failTransactions = false; db.failGets = false;
  auth.deleted.clear(); auth.revokedAtSeq.clear();
  auth.calls = { revoke: [], delete: [], createSessionCookie: [] };
  setFakeFirebaseEnv();
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.RUN_LOG_HASH_SALT = "share-test-salt";
});

const SAME = { "sec-fetch-site": "same-origin" };
const CROSS = { "sec-fetch-site": "cross-site" };
async function call(fn, { method = "GET", headers = SAME, body, params } = {}) {
  const res = await fn(new Request("http://localhost/api/account", {
    method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), params ? { params: Promise.resolve(params) } : undefined);
  await Promise.all(afterTasks.splice(0).map((t) => t()));
  return res;
}
async function signInAs(identity) {
  jar.clear();
  const r = await session.POST(new Request("http://localhost/api/auth/session", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "7.7.7.7", ...SAME },
    body: JSON.stringify({ idToken: auth.idToken(identity) }),
  }));
  assert.equal(r.status, 200);
}
const ALICE = { uid: "alice", email: "alice@example.com", provider: "google.com" };
const BOB = { uid: "bob", email: "bob@example.com", provider: "apple.com" };
const UNVERIFIED = { uid: "pw", email: "pw@example.com", emailVerified: false, provider: "password" };

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const itinerary = (o = {}) => ({ id: uuid(), title: "Trip", destination: "Lisbon", places: [{ id: "a", name: "A" }], ...o });
const metric = (name) => [...db.docs.entries()].filter(([k]) => k.startsWith(`metric_counters/${name}_`)).reduce((s, [, v]) => s + v.count, 0);

const shareCall = (method, id, body) => () => call(share[method], { method, params: { id }, body });

// ---------------------------------------------------------------- who may call what

function routes(id) {
  return [
    ["POST share", shareCall("POST", id, {})],
    ["PATCH share", shareCall("PATCH", id, { showName: true })],
    ["DELETE share", shareCall("DELETE", id)],
    ["PATCH /api/account", () => call(account.PATCH, { method: "PATCH", body: { displayName: "Sam" } })],
  ];
}

test("with accounts off the share and name routes are a 404", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "false";
  for (const [name, run] of routes(uuid())) assert.equal((await run()).status, 404, name);
});

test("anonymous callers get 401", async () => {
  for (const [name, run] of routes(uuid())) {
    const r = await run();
    assert.equal(r.status, 401, name);
    assert.equal((await r.json()).code, "NOT_SIGNED_IN");
  }
});

test("requests from other sites are refused, even when signed in", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  for (const method of ["POST", "PATCH", "DELETE"]) {
    const r = await call(share[method], { method, headers: CROSS, params: { id: it.id }, body: { showName: true } });
    assert.equal(r.status, 403, method);
    assert.equal((await r.json()).code, "FORBIDDEN_ORIGIN");
  }
  const name = await call(account.PATCH, { method: "PATCH", headers: CROSS, body: { displayName: "Sam" } });
  assert.equal(name.status, 403);
  const save = await call(lists.POST, { method: "POST", headers: CROSS, body: { shareIds: [shares.newShareId()] } });
  assert.equal(save.status, 403);
  assert.equal(db.find("shares/").length, 0);
  assert.equal(await shares.getDisplayName("alice"), null);
});

test("an unverified account can't share, name itself or save through a link", async () => {
  await signInAs(UNVERIFIED);
  for (const [name, run] of routes(uuid())) {
    const r = await run();
    assert.equal(r.status, 403, name);
    assert.equal((await r.json()).code, "EMAIL_NOT_VERIFIED");
  }
  const save = await call(lists.POST, { method: "POST", body: { shareIds: [shares.newShareId()] } });
  assert.equal(save.status, 403);
});

// ---------------------------------------------------------------- sharing

test("sharing, naming and stopping a list end to end", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);

  const created = await call(share.POST, { method: "POST", params: { id: it.id }, body: {} });
  assert.equal(created.status, 200);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const body = await created.json();
  assert.equal(body.showName, false);
  assert.equal(body.path, `/s/${body.shareId}`);
  assert.equal(metric("list_shared"), 1);

  const again = await call(share.POST, { method: "POST", params: { id: it.id }, body: {} });
  assert.equal((await again.json()).shareId, body.shareId, "same link");
  assert.equal(metric("list_shared"), 1, "an existing link is not counted again");

  const named = await call(share.PATCH, { method: "PATCH", params: { id: it.id }, body: { showName: true } });
  assert.deepEqual(await named.json(), { shareId: body.shareId, showName: true, showPlan: false, path: body.path });

  const stopped = await call(share.DELETE, { method: "DELETE", params: { id: it.id } });
  assert.equal(stopped.status, 200);
  assert.equal(await shares.getSharedList(body.shareId), null);
  assert.equal(metric("share_stopped"), 1);

  const twice = await call(share.DELETE, { method: "DELETE", params: { id: it.id } });
  assert.equal(twice.status, 200, "stopping a list that isn't shared is fine");
  assert.equal(metric("share_stopped"), 1, "and not counted");
});

test("POST with showName shares with the name on", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  const r = await call(share.POST, { method: "POST", params: { id: it.id }, body: { showName: true } });
  assert.equal((await r.json()).showName, true);
});

test("you can't share, rename or stop someone else's list", async () => {
  const bobs = itinerary();
  await store.saveListsForUser(BOB, [bobs]);
  const bobShare = (await shares.createShare("bob", bobs.id)).share.shareId;
  await signInAs(ALICE);
  await store.saveListsForUser(ALICE, []);

  const post = await call(share.POST, { method: "POST", params: { id: bobs.id }, body: {} });
  assert.equal(post.status, 404);
  assert.equal((await post.json()).code, "LIST_NOT_FOUND");
  const patch = await call(share.PATCH, { method: "PATCH", params: { id: bobs.id }, body: { showName: true } });
  assert.equal(patch.status, 404);
  const del = await call(share.DELETE, { method: "DELETE", params: { id: bobs.id } });
  assert.equal(del.status, 404);

  const view = await shares.getSharedList(bobShare);
  assert.ok(view, "bob's link still works");
  assert.equal(db.docs.get(`shares/${bobShare}`).showName, false);
});

test("bad ids and bodies are refused", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  assert.equal((await call(share.POST, { method: "POST", params: { id: "../users/bob" }, body: {} })).status, 404);
  const bad = await call(share.PATCH, { method: "PATCH", params: { id: it.id }, body: { showName: "yes" } });
  assert.equal(bad.status, 400);
  const notShared = await call(share.PATCH, { method: "PATCH", params: { id: it.id }, body: { showName: true } });
  assert.equal(notShared.status, 404);
  assert.equal((await notShared.json()).code, "NOT_SHARED");
});

test("a store outage is a 503, not a 'not found'", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  db.failTransactions = true;
  const r = await call(share.POST, { method: "POST", params: { id: it.id }, body: {} });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, "SHARE_FAILED");
});

// ---------------------------------------------------------------- the display name

test("PATCH /api/account sets, checks and clears the display name; GET shows it", async () => {
  await signInAs(ALICE);
  const set = await call(account.PATCH, { method: "PATCH", body: { displayName: "  Alice " } });
  assert.deepEqual(await set.json(), { displayName: "Alice" });
  assert.equal((await (await call(account.GET)).json()).displayName, "Alice");

  for (const displayName of ["me@example.com", "PortalGo Support", "x".repeat(41), "", 7]) {
    const r = await call(account.PATCH, { method: "PATCH", body: { displayName } });
    if (displayName === "") {
      assert.deepEqual(await r.json(), { displayName: null }, "empty clears");
      await call(account.PATCH, { method: "PATCH", body: { displayName: "Alice" } });
      continue;
    }
    assert.equal(r.status, 400, JSON.stringify(displayName));
    assert.equal((await r.json()).code, "INVALID_NAME");
  }
  assert.equal(await shares.getDisplayName("alice"), "Alice", "refused names changed nothing");

  const cleared = await call(account.PATCH, { method: "PATCH", body: { displayName: null } });
  assert.deepEqual(await cleared.json(), { displayName: null });
  const missing = await call(account.PATCH, { method: "PATCH", body: {} });
  assert.equal(missing.status, 400);
});

// ---------------------------------------------------------------- saving through a link

test("POST /lists with shareIds saves someone's shared list into your account", async () => {
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  const shareId = (await shares.createShare("alice", it.id)).share.shareId;

  await signInAs(BOB);
  const r = await call(lists.POST, { method: "POST", body: { shareIds: [shareId] } });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).saved, [it.id]);
  assert.equal(metric("shared_list_saved"), 1);
  const meta = (await store.getUserLists("bob"))[0];
  assert.equal(meta.from, "shared");
});

test("POST /lists checks ids and share ids together", async () => {
  await signInAs(BOB);
  const tooMany = { ids: Array.from({ length: 30 }, uuid), shareIds: Array.from({ length: 21 }, () => shares.newShareId()) };
  for (const body of [{}, { ids: [] }, { shareIds: [] }, { shareIds: "x" }, { shareIds: [5] }, { ids: [uuid()], shareIds: ["x".repeat(65)] }, tooMany]) {
    const r = await call(lists.POST, { method: "POST", body });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
  }
  const ok = await call(lists.POST, { method: "POST", body: { ids: [uuid()], shareIds: [shares.newShareId()] } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).notFound.length, 2);
});

test("content sent by the client is never saved: only what the link points at", async () => {
  const it = itinerary({ title: "Alice's real list" });
  await store.saveListsForUser(ALICE, [it]);
  const shareId = (await shares.createShare("alice", it.id)).share.shareId;
  await signInAs(BOB);
  await call(lists.POST, { method: "POST", body: { shareIds: [shareId], itineraries: [{ id: it.id, title: "forged" }] } });
  assert.equal((await store.getSavedList("bob", it.id)).title, "Alice's real list");
});
