// What an account owns (lib/accounts/store.ts) against the in-memory Firestore: one person's lists
// are invisible to everyone else, copies are private, limits hold, and deleting an account leaves
// nothing behind.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");

const db = new FakeDb();
installMocks({ db });
setFakeFirebaseEnv();

const store = require(path.join(out, "lib/accounts/store.js"));
const { saveLeadEmail, getLeadByEmail } = require(path.join(out, "lib/firebase-admin.js"));

const ALICE = { uid: "alice", email: "alice@example.com", provider: "google.com" };
const BOB = { uid: "bob", email: "bob@example.com", provider: "apple.com" };

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
function itinerary(overrides = {}) {
  const id = overrides.id ?? uuid();
  return {
    id,
    title: `Trip ${id.slice(-4)}`,
    destination: "Lisbon",
    places: [{ name: "Time Out Market" }, { name: "Belém Tower" }],
    extractionDebug: { caption: "raw caption text we do not keep" },
    ...overrides,
  };
}
/** Put a list where the server keeps shareable lists, as /api/generate does. */
function publish(it, expireAt = new Date(Date.now() + 86_400_000)) {
  db.docs.set(`itineraries/${it.id}`, { payload: JSON.stringify(it), expireAt });
  return it;
}
const now = new Date("2026-12-18T10:00:00Z");
beforeEach(() => db.docs.clear());

// ---------------------------------------------------------------- the account record

test("ensureUser creates the record once, then only notes the sign-in and any new provider", async () => {
  assert.deepEqual(await store.ensureUser(ALICE, now), { created: true });
  assert.deepEqual(await store.ensureUser({ ...ALICE, provider: "password" }, new Date("2026-12-19T10:00:00Z")), { created: false });
  const doc = db.docs.get("users/alice");
  assert.equal(doc.createdAt, now.toISOString());
  assert.equal(doc.lastLoginAt, "2026-12-19T10:00:00.000Z");
  assert.deepEqual(doc.providers, ["google.com", "password"]);
});

test("two sign-ins racing create the account once", async () => {
  const results = await Promise.all([store.ensureUser(ALICE, now), store.ensureUser(ALICE, now)]);
  assert.deepEqual(results.map((r) => r.created).sort(), [false, true]);
});

test("a user id that could change the document path is refused everywhere", async () => {
  for (const uid of ["a/b", "../x", "", "a b", "x".repeat(129)]) {
    await assert.rejects(() => store.ensureUser({ ...ALICE, uid }), /invalid user id/, JSON.stringify(uid));
    await assert.rejects(() => store.getUserLists(uid), /invalid user id/);
    await assert.rejects(() => store.getSavedList(uid, uuid()), /invalid user id/);
    await assert.rejects(() => store.deleteAccountData({ uid, email: null }), /invalid user id/);
  }
  assert.equal(db.docs.size, 0);
});

// ---------------------------------------------------------------- saving

test("saving copies the list privately, without the raw caption text, and indexes it", async () => {
  const it = itinerary();
  const r = await store.saveListsForUser(ALICE, [it], now);
  assert.deepEqual(r, { saved: [it.id], alreadySaved: [], rejectedFull: [] });

  const copy = await store.getSavedList("alice", it.id);
  assert.equal(copy.title, it.title);
  assert.equal(copy.places.length, 2);
  assert.equal("extractionDebug" in copy, false, "raw caption text is not kept");
  assert.equal(JSON.stringify([...db.docs.values()]).includes("raw caption text"), false);

  const [meta] = await store.getUserLists("alice");
  assert.deepEqual(meta, { id: it.id, title: it.title, destination: "Lisbon", placeCount: 2, savedAt: now.toISOString() });
});

test("saving the same list twice keeps one copy; the history is newest first", async () => {
  const a = itinerary(); const b = itinerary();
  await store.saveListsForUser(ALICE, [a], new Date("2026-12-01T00:00:00Z"));
  const again = await store.saveListsForUser(ALICE, [a, b], new Date("2026-12-02T00:00:00Z"));
  assert.deepEqual(again.alreadySaved, [a.id]);
  assert.deepEqual(again.saved, [b.id]);
  assert.deepEqual((await store.getUserLists("alice")).map((l) => l.id), [b.id, a.id]);
});

test("saving creates the account record when it does not exist yet", async () => {
  await store.saveListsForUser(ALICE, [itinerary()], now);
  assert.equal(db.docs.get("users/alice").email, "alice@example.com");
  assert.deepEqual(db.docs.get("users/alice").providers, ["google.com"]);
});

test("an account holds at most 100 lists; extra ones are reported, never silently dropped", async () => {
  const first = Array.from({ length: store.MAX_SAVED_LISTS }, () => itinerary());
  await store.saveListsForUser(ALICE, first, now);
  assert.equal((await store.getUserLists("alice")).length, 100);

  const extra = itinerary();
  const r = await store.saveListsForUser(ALICE, [first[0], extra], now);
  assert.deepEqual(r.alreadySaved, [first[0].id], "an existing list is still 'saved' at the cap");
  assert.deepEqual(r.rejectedFull, [extra.id]);
  assert.equal(await store.getSavedList("alice", extra.id), null, "no orphan content was written");
  assert.equal((await store.getUserLists("alice")).length, 100);
});

test("a list without a real id is ignored", async () => {
  const r = await store.saveListsForUser(ALICE, [itinerary({ id: "../other/doc" }), itinerary({ id: "abc" })], now);
  assert.deepEqual(r, { saved: [], alreadySaved: [], rejectedFull: [] });
  assert.equal([...db.docs.keys()].filter((k) => k.startsWith("saved_lists/")).length, 0);
});

// ---------------------------------------------------------------- privacy between accounts

test("one account can never read, list or delete another account's list", async () => {
  const secret = itinerary({ title: "Alice's secret trip" });
  await store.saveListsForUser(ALICE, [secret], now);

  assert.equal(await store.getSavedList("bob", secret.id), null, "no read");
  assert.deepEqual(await store.getUserLists("bob"), [], "not in Bob's history");
  assert.equal(await store.deleteSavedList("bob", secret.id), false, "no delete");
  assert.equal((await store.getSavedList("alice", secret.id)).title, "Alice's secret trip", "still there");
  assert.equal((await store.exportAccountData(BOB, now)).lists.length, 0);

  // Both save the same list: each has their own copy, and removing one leaves the other.
  await store.saveListsForUser(BOB, [secret], now);
  assert.equal(await store.deleteSavedList("alice", secret.id), true);
  assert.equal(await store.getSavedList("alice", secret.id), null);
  assert.equal((await store.getSavedList("bob", secret.id)).title, "Alice's secret trip");
});

test("a user id that is a prefix of another's cannot reach their lists", async () => {
  const it = itinerary();
  await store.saveListsForUser({ ...ALICE, uid: "al" }, [it], now);
  await store.saveListsForUser({ ...ALICE, uid: "al_x" }, [], now);
  assert.equal(await store.getSavedList("al_x", it.id), null);
});

// ---------------------------------------------------------------- deleting one list

test("deleting a list removes its content and its index entry, and reports a missing one", async () => {
  const a = itinerary(); const b = itinerary();
  await store.saveListsForUser(ALICE, [a, b], now);
  assert.equal(await store.deleteSavedList("alice", a.id), true);
  assert.equal(await store.getSavedList("alice", a.id), null);
  assert.deepEqual((await store.getUserLists("alice")).map((l) => l.id), [b.id]);
  assert.equal(db.docs.has(`saved_lists/alice_${a.id}`), false, "the content document is gone");
  assert.equal(await store.deleteSavedList("alice", a.id), false, "already gone");
  assert.equal(await store.deleteSavedList("alice", "not-an-id"), false);
});

// ---------------------------------------------------------------- claiming browser lists

test("claiming copies only lists that still exist on the server, never sample data, and reports the rest", async () => {
  const real = publish(itinerary());
  const sample = publish(itinerary({ isDemo: true }));
  const expired = publish(itinerary(), new Date(Date.now() - 1000));
  const unknown = uuid();

  const r = await store.claimLists(ALICE, [real.id, sample.id, expired.id, unknown, "garbage", real.id], now);
  assert.deepEqual(r.saved, [real.id]);
  assert.deepEqual(r.notFound.sort(), [sample.id, expired.id, unknown, "garbage"].sort());
  assert.deepEqual((await store.getUserLists("alice")).map((l) => l.id), [real.id]);
});

test("claiming is idempotent and takes content from the server, not the caller", async () => {
  const real = publish(itinerary({ title: "Server copy" }));
  await store.claimLists(ALICE, [real.id], now);
  const again = await store.claimLists(ALICE, [real.id], now);
  assert.deepEqual(again.alreadySaved, [real.id]);
  assert.equal((await store.getSavedList("alice", real.id)).title, "Server copy");
});

test("claiming looks at no more than 50 ids per request", async () => {
  const ids = Array.from({ length: 60 }, () => publish(itinerary()).id);
  const r = await store.claimLists(ALICE, ids, now);
  assert.equal(r.saved.length, store.MAX_CLAIM_IDS);
});

// ---------------------------------------------------------------- export and delete

test("export returns everything held about the person, and only theirs", async () => {
  const mine = itinerary(); const theirs = itinerary();
  await store.saveListsForUser(ALICE, [mine], now);
  await store.saveListsForUser(BOB, [theirs], now);
  await saveLeadEmail("alice@example.com", { source: "account" });

  const data = await store.exportAccountData(ALICE, new Date("2026-12-20T00:00:00Z"));
  assert.equal(data.exportedAt, "2026-12-20T00:00:00.000Z");
  assert.equal(data.account.email, "alice@example.com");
  assert.deepEqual(data.account.providers, ["google.com"]);
  assert.deepEqual(data.lists.map((l) => l.id), [mine.id]);
  assert.equal(data.lead.source, "account");
  assert.equal(JSON.stringify(data).includes(theirs.id), false);
});

test("export for someone with nothing stored is empty, not an error", async () => {
  const data = await store.exportAccountData({ uid: "nobody", email: "nobody@example.com" }, now);
  assert.deepEqual(data.lists, []);
  assert.equal(data.lead, null);
  assert.equal(data.account.createdAt, null);
});

test("deleting the account removes the record, every list and the lead, and leaves other accounts alone", async () => {
  const a = itinerary(); const b = itinerary(); const bobs = itinerary();
  await store.saveListsForUser(ALICE, [a, b], now);
  await store.saveListsForUser(BOB, [bobs], now);
  await saveLeadEmail("alice@example.com", { source: "account" });
  await saveLeadEmail("bob@example.com", { source: "account" });
  const publicCopy = publish(a); // the shared link is not the account's to delete

  await store.deleteAccountData(ALICE);

  assert.equal(db.docs.has("users/alice"), false);
  assert.equal([...db.docs.keys()].some((k) => k.includes("alice")), false, "nothing under Alice's id remains");
  assert.equal(await getLeadByEmail("alice@example.com"), null);
  assert.equal((await store.getSavedList("bob", bobs.id)).id, bobs.id);
  assert.ok(await getLeadByEmail("bob@example.com"));
  assert.ok(db.docs.has(`itineraries/${publicCopy.id}`), "the public 30-day copy is untouched");

  await store.deleteAccountData(ALICE); // a retry after a partial failure is safe
});
