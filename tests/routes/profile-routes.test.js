// The REAL profile routes (PATCH /api/account/profile, PUT /api/account/lists/:id/profile) and the
// profile part of GET /api/account: who may call them, and that a person can only ever change their
// own profile and put their own lists on it.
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
const profile = route("account/profile");
const listProfile = route("account/lists/[id]/profile");
const session = route("auth/session");
const store = require(path.join(out, "lib/accounts/store.js"));
const profiles = require(path.join(out, "lib/accounts/profiles.js"));
const shares = require(path.join(out, "lib/accounts/shares.js"));

beforeEach(() => {
  db.docs.clear(); jar.clear();
  db.failTransactions = false; db.failGets = false;
  auth.deleted.clear(); auth.revokedAtSeq.clear();
  auth.calls = { revoke: [], delete: [], createSessionCookie: [] };
  setFakeFirebaseEnv();
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.RUN_LOG_HASH_SALT = "profile-test-salt";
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

const patchProfile = (body, headers = SAME) => call(profile.PATCH, { method: "PATCH", headers, body });
const putList = (id, body, headers = SAME) => call(listProfile.PUT, { method: "PUT", headers, params: { id }, body });

// ---------------------------------------------------------------- who may call what

test("with accounts off the profile routes are a 404", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "false";
  assert.equal((await patchProfile({ handle: "alice" })).status, 404);
  assert.equal((await putList(uuid(), { onProfile: true })).status, 404);
});

test("anonymous callers get 401", async () => {
  for (const r of [await patchProfile({ handle: "alice" }), await putList(uuid(), { onProfile: true })]) {
    assert.equal(r.status, 401);
    assert.equal((await r.json()).code, "NOT_SIGNED_IN");
  }
});

test("requests from other sites are refused, even when signed in", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  for (const r of [await patchProfile({ handle: "alice", public: true }, CROSS), await putList(it.id, { onProfile: true }, CROSS)]) {
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "FORBIDDEN_ORIGIN");
  }
  assert.equal(db.find("handles/").length, 0);
  assert.equal(db.find("shares/").length, 0);
});

test("an unverified account can't set up a profile", async () => {
  await signInAs(UNVERIFIED);
  for (const r of [await patchProfile({ handle: "pw-user" }), await putList(uuid(), { onProfile: true })]) {
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "EMAIL_NOT_VERIFIED");
  }
  assert.equal(db.find("handles/").length, 0);
});

// ---------------------------------------------------------------- setting up a profile

test("setting up a profile end to end", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);

  const before = await (await call(account.GET)).json();
  assert.deepEqual(before.profile, { handle: null, bio: null, public: false });

  const needsHandle = await patchProfile({ public: true });
  assert.equal(needsHandle.status, 400);
  assert.equal((await needsHandle.json()).code, "NEEDS_HANDLE");

  const saved = await patchProfile({ displayName: "Alice", handle: "@Alice-Eats", bio: "Noodles." });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("cache-control"), "no-store");
  assert.deepEqual(await saved.json(), { handle: "alice-eats", bio: "Noodles.", public: false, displayName: "Alice", path: "/u/alice-eats" });
  assert.equal(await profiles.getPublicProfile("alice-eats"), null, "still off");

  const on = await patchProfile({ public: true });
  assert.equal((await on.json()).public, true);
  assert.equal(metric("profile_published"), 1);
  await patchProfile({ public: true });
  assert.equal(metric("profile_published"), 1, "turning on what is on is not counted");

  const listed = await putList(it.id, { onProfile: true });
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.equal(body.onProfile, true);
  assert.equal(body.path, `/s/${body.shareId}`);
  assert.equal(metric("list_shared"), 1, "showing an unshared list shares it, and that is counted");

  const view = await profiles.getPublicProfile("alice-eats");
  assert.deepEqual(view.lists.map((l) => l.shareId), [body.shareId]);
  assert.equal(view.name, "Alice");

  const after = await (await call(account.GET)).json();
  assert.deepEqual(after.profile, { handle: "alice-eats", bio: "Noodles.", public: true });
  assert.equal(after.displayName, "Alice");
});

test("a taken handle is a 409, and the owner keeps it", async () => {
  await store.ensureUser(BOB);
  await profiles.updateProfile("bob", { handle: "lisbon", public: true });
  await signInAs(ALICE);
  const r = await patchProfile({ handle: "lisbon" });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, "HANDLE_TAKEN");
  assert.equal(db.docs.get("handles/lisbon").uid, "bob");
});

test("bad bodies and fields are refused with the field's code", async () => {
  await signInAs(ALICE);
  for (const [body, code] of [
    [null, "BAD_REQUEST"],
    [["handle"], "BAD_REQUEST"],
    [{}, "BAD_REQUEST"],
    [{ public: 1 }, "BAD_REQUEST"],
    [{ handle: "no" }, "INVALID_HANDLE"],
    [{ handle: "support" }, "INVALID_HANDLE"],
    [{ bio: "x".repeat(200) }, "INVALID_BIO"],
    [{ displayName: "me@example.com" }, "INVALID_NAME"],
  ]) {
    const r = await patchProfile(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal((await r.json()).code, code, JSON.stringify(body));
  }
  const bad = await putList(uuid(), { onProfile: "yes" });
  assert.equal(bad.status, 400);
});

test("you can't put someone else's list on your profile", async () => {
  const bobs = itinerary();
  await store.saveListsForUser(BOB, [bobs]);
  await signInAs(ALICE);
  await store.saveListsForUser(ALICE, []);
  const r = await putList(bobs.id, { onProfile: true });
  assert.equal(r.status, 404);
  assert.equal((await r.json()).code, "LIST_NOT_FOUND");
  assert.equal((await putList("../users/bob", { onProfile: true })).status, 404);
  assert.equal(db.find("shares/").length, 0);
  assert.equal((await store.getUserLists("bob"))[0].onProfile, undefined);
});

test("taking a list off keeps its link; stopping the share takes it off", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  const { shareId } = await (await putList(it.id, { onProfile: true })).json();
  const off = await (await putList(it.id, { onProfile: false })).json();
  assert.deepEqual(off, { onProfile: false, shareId, path: `/s/${shareId}` });
  assert.ok(await shares.getSharedList(shareId));

  await putList(it.id, { onProfile: true });
  await shares.stopSharing("alice", it.id);
  assert.equal((await store.getUserLists("alice"))[0].onProfile, undefined);
});

test("a full profile is a 409 PROFILE_FULL", async () => {
  await signInAs(ALICE);
  const { MAX_PROFILE_LISTS } = require(path.join(out, "lib/accounts/profile-rules.js"));
  const many = Array.from({ length: MAX_PROFILE_LISTS + 1 }, () => itinerary());
  await store.saveListsForUser(ALICE, many);
  for (const it of many.slice(0, MAX_PROFILE_LISTS)) await profiles.setListOnProfile("alice", it.id, true);
  const r = await putList(many[MAX_PROFILE_LISTS].id, { onProfile: true });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, "PROFILE_FULL");
});

test("a store outage is a 503, not a refusal", async () => {
  await signInAs(ALICE);
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it]);
  db.failTransactions = true;
  const r = await patchProfile({ handle: "alice-eats" });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, "SAVE_FAILED");
  const l = await putList(it.id, { onProfile: false });
  assert.equal(l.status, 503);
});

test("deleting the account through the route releases the handle", async () => {
  await signInAs(ALICE);
  await patchProfile({ handle: "alice-eats", public: true });
  const r = await call(account.DELETE, { method: "DELETE", body: { confirm: "DELETE" } });
  assert.equal(r.status, 200);
  assert.equal(db.docs.has("handles/alice-eats"), false);
  assert.equal(await profiles.getPublicProfile("alice-eats"), null);
});
