// The REAL route that keeps a day plan with a saved list (/api/account/lists/:id/plan).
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
const route = require(path.join(out, "app/api/account/lists/[id]/plan/route.js"));
const session = require(path.join(out, "app/api/auth/session/route.js"));
const share = require(path.join(out, "app/api/account/lists/[id]/share/route.js"));
const shares = require(path.join(out, "lib/accounts/shares.js"));
const store = require(path.join(out, "lib/accounts/store.js"));

const ALICE = { uid: "alice", email: "alice@example.com", provider: "google.com" };
const BOB = { uid: "bob", email: "bob@example.com", provider: "google.com" };
const ID = "00000000-0000-4000-8000-000000000001";
const LIST = { id: ID, title: "Trip", destination: "Lisbon", places: [{ id: "a", name: "A" }, { id: "b", name: "B" }] };
const plan = (o = {}) => ({
  options: { days: 2, pace: "normal", startDate: "2027-01-04" }, days: [["a"], ["b"]], notes: [null, null],
  updatedAt: "2026-12-20T10:00:00.000Z", ...o,
});

beforeEach(() => {
  db.docs.clear(); jar.clear(); db.failTransactions = false; db.failGets = false;
  setFakeFirebaseEnv();
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.RUN_LOG_HASH_SALT = "plan-test-salt";
});
const call = (method, body, { id = ID, site = "same-origin" } = {}) =>
  route[method](new Request("http://localhost/x", { method, headers: { "sec-fetch-site": site }, body: body && JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });
async function signInAs(who) {
  jar.clear();
  const r = await session.POST(new Request("http://localhost/api/auth/session", {
    method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "7.7.7.7" },
    body: JSON.stringify({ idToken: auth.idToken(who) }),
  }));
  assert.equal(r.status, 200);
  await Promise.all(afterTasks.splice(0).map((t) => t()));
}

test("a plan is kept with the list, and removed with it", async () => {
  await signInAs(ALICE);
  await store.saveListsForUser(ALICE, [LIST]);
  assert.deepEqual(await (await call("GET")).json(), { plan: null });
  assert.equal((await call("PUT", plan())).status, 200);
  assert.deepEqual(await (await call("GET")).json(), { plan: plan() });
  assert.deepEqual(await store.getSavedList("alice", ID), LIST, "the list itself is unchanged");
  await store.deleteSavedList("alice", ID);
  assert.equal((await call("GET")).status, 404);
  assert.equal((await call("PUT", plan())).status, 404);
});

test("the newest plan wins, and a clock that runs ahead can't lock the others out", async () => {
  await signInAs(ALICE);
  await store.saveListsForUser(ALICE, [LIST]);
  await call("PUT", plan());
  const older = await (await call("PUT", plan({ days: [["b"], ["a"]], updatedAt: "2026-12-19T10:00:00.000Z" }))).json();
  assert.deepEqual(older.plan, plan());
  const ahead = await (await call("PUT", plan({ updatedAt: "2999-01-01T00:00:00.000Z" }))).json();
  assert.ok(ahead.plan.updatedAt <= new Date().toISOString());
});

test("only the owner reaches a plan, only from PortalGo, and only real plans are kept", async () => {
  assert.equal((await call("GET")).status, 401);
  await store.saveListsForUser(ALICE, [LIST]);
  await signInAs(BOB);
  assert.equal((await call("GET")).status, 404);
  assert.equal((await call("PUT", plan())).status, 404);
  await signInAs(ALICE);
  assert.equal((await call("PUT", plan(), { site: "cross-site" })).status, 403);
  for (const bad of [undefined, {}, plan({ days: [] }), plan({ days: "ab" })]) assert.equal((await call("PUT", bad)).status, 400);
  const saved = await (await call("PUT", plan({
    days: [["a", "elsewhere"], ["b"]], notes: [{ title: "Go to https://evil.example", note: "x" }, { title: "T".repeat(500), note: "ok" }],
  }))).json();
  assert.deepEqual(saved.plan.days, [["a"], ["b"]]);
  assert.equal(saved.plan.notes[0], null);
  assert.ok(saved.plan.notes[1].title.length <= 60);
});

test("a link shows the plan only when the owner turns it on, and an older link never does", async () => {
  await signInAs(ALICE);
  await store.saveListsForUser(ALICE, [LIST]);
  await call("PUT", plan());
  assert.equal((await store.getUserLists("alice"))[0].hasPlan, true);
  const change = async (method, body) =>
    (await share[method](new Request("http://localhost/x", { method, headers: { "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) }), {
      params: Promise.resolve({ id: ID }),
    })).json();
  const { shareId, showPlan } = await change("POST", {});
  assert.equal(showPlan, false);
  assert.equal((await shares.getSharedList(shareId)).plan, null);

  await change("PATCH", { showName: true });
  const on = await change("PATCH", { showPlan: true });
  assert.deepEqual([on.showName, on.showPlan], [true, true], "one setting leaves the other alone");
  assert.deepEqual((await shares.getSharedList(shareId)).plan, plan());

  // A link made before plans could be shared has no such field.
  const record = { ...db.docs.get(`shares/${shareId}`) };
  delete record.showPlan;
  db.docs.set(`shares/${shareId}`, record);
  assert.equal((await shares.getSharedList(shareId)).plan, null);
});

test("saving a shared list copies its plan only while the link shows it; the copy is the saver's own", async () => {
  await store.saveListsForUser(ALICE, [LIST]);
  await signInAs(ALICE);
  await call("PUT", plan());
  const { share: link } = await shares.createShare("alice", ID, { showPlan: true });
  await signInAs(BOB);
  await store.claimLists(BOB, [], new Date(), [link.shareId]);
  assert.deepEqual((await (await call("GET")).json()).plan, plan());
  await call("PUT", plan({ days: [["b"], ["a"]], updatedAt: "2026-12-21T10:00:00.000Z" }));
  assert.deepEqual((await shares.getSharedList(link.shareId)).plan, plan(), "the owner's plan is untouched");

  await store.deleteSavedList("bob", ID);
  await shares.setShareOptions("alice", ID, { showPlan: false });
  await store.claimLists(BOB, [], new Date(), [link.shareId]);
  assert.deepEqual(await (await call("GET")).json(), { plan: null });
});

test("the account export includes the plans", async () => {
  await signInAs(ALICE);
  await store.saveListsForUser(ALICE, [LIST]);
  await call("PUT", plan());
  assert.deepEqual((await store.exportAccountData(ALICE)).plans, [{ listId: ID, plan: plan() }]);
});
