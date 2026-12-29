// Share links (lib/accounts/shares.ts and the parts of lib/accounts/store.ts that end them) against the
// in-memory Firestore: only the owner controls a link, a link shows the owner's name only when they
// chose to, and every way of ending a link ends it at once.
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
const shares = require(path.join(out, "lib/accounts/shares.js"));
const { isShareId, sharePath } = require(path.join(out, "lib/accounts/limits.js"));
const { checkDisplayName } = require(path.join(out, "lib/accounts/display-name.js"));
const { sharedListMetadata } = require(path.join(out, "lib/share/metadata.js"));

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
    places: [{ id: "p1", name: "Time Out Market" }, { id: "p2", name: "Belém Tower" }],
    extractionDebug: { caption: "raw caption text we do not keep" },
    ...overrides,
  };
}
const now = new Date("2026-12-18T10:00:00Z");
beforeEach(() => {
  db.docs.clear();
  db.failTransactions = false;
  db.failGets = false;
  delete process.env.DEMO_MODE;
});

async function aliceShares(it = itinerary(), options = {}) {
  await store.saveListsForUser(ALICE, [it], now);
  const outcome = await shares.createShare("alice", it.id, options, now);
  assert.equal(outcome.ok, true);
  return { it, shareId: outcome.share.shareId, outcome };
}

// ---------------------------------------------------------------- creating a link

test("a share id is random, 22 url-safe characters, and checked strictly", () => {
  const ids = new Set(Array.from({ length: 200 }, () => shares.newShareId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.ok(isShareId(id), id);
  for (const bad of ["", "short", "x".repeat(23), "a/bcdefghijklmnopqrstu", "abcdefghijklmnopqrst.v", null, 42]) {
    assert.equal(isShareId(bad), false, JSON.stringify(bad));
  }
  assert.equal(sharePath("abc"), "/s/abc");
});

test("sharing a list makes one link record that points at the owner's copy and holds no content", async () => {
  const { it, shareId, outcome } = await aliceShares();
  assert.equal(outcome.created, true);
  const record = db.docs.get(`shares/${shareId}`);
  assert.deepEqual(record, { ownerUid: "alice", listId: it.id, showName: false, showPlan: false, createdAt: now.toISOString() });
  const meta = (await store.getUserLists("alice"))[0];
  assert.equal(meta.shareId, shareId);
  assert.equal(meta.showName, false);
});

test("sharing is idempotent: the same list keeps the same link", async () => {
  const { it, shareId } = await aliceShares();
  const again = await shares.createShare("alice", it.id, { showName: true }, now);
  assert.deepEqual(again, { ok: true, created: false, share: { shareId, showName: false, showPlan: false } });
  assert.equal(db.find("shares/").length, 1);
});

test("two shares racing for the same list still make one link", async () => {
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it], now);
  const [a, b] = await Promise.all([
    shares.createShare("alice", it.id, {}, now),
    shares.createShare("alice", it.id, {}, now),
  ]);
  assert.equal(a.share.shareId, b.share.shareId);
  assert.equal(db.find("shares/").length, 1);
});

test("only lists in the account can be shared; someone else's list is refused", async () => {
  const bobs = itinerary();
  await store.saveListsForUser(BOB, [bobs], now);
  await store.saveListsForUser(ALICE, [], now);
  assert.deepEqual(await shares.createShare("alice", bobs.id, {}, now), { ok: false, reason: "not_found" });
  assert.deepEqual(await shares.createShare("alice", "not-a-list-id", {}, now), { ok: false, reason: "not_found" });
  assert.deepEqual(await shares.createShare("nobody", uuid(), {}, now), { ok: false, reason: "not_found" });
  assert.equal(db.find("shares/").length, 0);
  assert.equal((await store.getUserLists("bob"))[0].shareId, undefined);
});

test("a list whose link record went missing gets a new link, never the dead one", async () => {
  const { it, shareId } = await aliceShares();
  db.docs.delete(`shares/${shareId}`);
  const again = await shares.createShare("alice", it.id, {}, now);
  assert.equal(again.created, true);
  assert.notEqual(again.share.shareId, shareId);
  assert.ok(await shares.getSharedList(again.share.shareId));
});

// ---------------------------------------------------------------- opening a link

test("a link opens the owner's saved copy, without the raw caption and without who they are", async () => {
  const { it, shareId } = await aliceShares();
  const view = await shares.getSharedList(shareId);
  assert.equal(view.itinerary.id, it.id);
  assert.equal(view.itinerary.title, it.title);
  assert.equal(view.itinerary.extractionDebug, undefined);
  assert.equal(view.sharedBy, null);
  const text = JSON.stringify(view);
  assert.ok(!text.includes("alice"), "no uid or email in what a stranger sees");
});

test("unknown, malformed and stale links all open nothing", async () => {
  const { it, shareId } = await aliceShares();
  assert.equal(await shares.getSharedList(shares.newShareId()), null);
  assert.equal(await shares.getSharedList("../users/alice"), null);
  assert.equal(await shares.getSharedList(""), null);

  // A record whose owner's index no longer names it (a half-finished stop) is dead.
  const lists = (await store.getUserLists("alice")).map((l) => ({ ...l, shareId: undefined }));
  db.docs.set("users/alice", { ...db.docs.get("users/alice"), lists });
  assert.equal(await shares.getSharedList(shareId), null);
  assert.ok(db.docs.has(`shares/${shareId}`), "the record itself was left in place");
  assert.ok(it);
});

test("a forged record pointing at someone else's list opens nothing", async () => {
  const bobs = itinerary();
  await store.saveListsForUser(BOB, [bobs], now);
  const forged = shares.newShareId();
  db.docs.set(`shares/${forged}`, { ownerUid: "bob", listId: bobs.id, showName: true, createdAt: now.toISOString() });
  assert.equal(await shares.getSharedList(forged), null, "bob never shared it, so his index doesn't name it");
});

test("a copy written by older code still never shows the raw caption", async () => {
  const { it, shareId } = await aliceShares();
  db.docs.set(`saved_lists/alice_${it.id}`, { payload: JSON.stringify({ ...it }), savedAt: now.toISOString() });
  assert.ok(JSON.parse(db.docs.get(`saved_lists/alice_${it.id}`).payload).extractionDebug, "the planted copy has it");
  assert.equal((await shares.getSharedList(shareId)).itinerary.extractionDebug, undefined);
});

test("an index entry naming someone else's link can't control that link", async () => {
  const { it, shareId } = await aliceShares();
  // Bob's index (somehow) names Alice's link for the same list id.
  await store.saveListsForUser(BOB, [it], now);
  const bobDoc = db.docs.get("users/bob");
  db.docs.set("users/bob", { ...bobDoc, lists: bobDoc.lists.map((l) => ({ ...l, shareId, showName: false })) });

  assert.deepEqual(await shares.setShareOptions("bob", it.id, { showName: true }), { ok: false, reason: "not_found" });
  assert.equal(db.docs.get(`shares/${shareId}`).showName, false);

  const bobShare = await shares.createShare("bob", it.id, {}, now);
  assert.notEqual(bobShare.share.shareId, shareId, "bob gets a link of his own, not Alice's");

  db.docs.set("users/bob", { ...bobDoc, lists: bobDoc.lists.map((l) => ({ ...l, shareId })) });
  await shares.stopSharing("bob", it.id);
  assert.ok(await shares.getSharedList(shareId), "Alice's link survives Bob stopping 'his'");
});

test("a read failure is an error, not a 'not found'", async () => {
  const { shareId } = await aliceShares();
  db.failGets = true;
  await assert.rejects(() => shares.getSharedList(shareId));
});

// ---------------------------------------------------------------- the name on a link

test("the owner's name shows only when they turned it on for that link and have a name", async () => {
  const { it, shareId } = await aliceShares();
  assert.equal((await shares.getSharedList(shareId)).sharedBy, null, "off by default");

  await shares.setShareOptions("alice", it.id, { showName: true });
  assert.equal((await shares.getSharedList(shareId)).sharedBy, null, "on, but no name set");

  assert.deepEqual(await shares.setDisplayName("alice", "  Alice   Lee "), { ok: true, displayName: "Alice Lee" });
  assert.equal((await shares.getSharedList(shareId)).sharedBy, "Alice Lee");

  await shares.setShareOptions("alice", it.id, { showName: false });
  assert.equal((await shares.getSharedList(shareId)).sharedBy, null, "turned off again");
});

test("changing or clearing the name updates every link at once", async () => {
  const { shareId } = await aliceShares(itinerary(), { showName: true });
  await shares.setDisplayName("alice", "Al");
  assert.equal((await shares.getSharedList(shareId)).sharedBy, "Al");
  await shares.setDisplayName("alice", "Alice");
  assert.equal((await shares.getSharedList(shareId)).sharedBy, "Alice");
  assert.deepEqual(await shares.setDisplayName("alice", null), { ok: true, displayName: null });
  assert.equal((await shares.getSharedList(shareId)).sharedBy, null);
  assert.equal(await shares.getDisplayName("alice"), null);
});

test("an invalid name is refused and the old one kept", async () => {
  await store.saveListsForUser(ALICE, [], now);
  await shares.setDisplayName("alice", "Alice");
  const r = await shares.setDisplayName("alice", "write to me@example.com");
  assert.equal(r.ok, false);
  assert.equal(await shares.getDisplayName("alice"), "Alice");
});

test("a name written straight into the store is still checked before anyone sees it", async () => {
  const { shareId } = await aliceShares(itinerary(), { showName: true });
  db.docs.set("users/alice", { ...db.docs.get("users/alice"), displayName: "Visit evil.com now" });
  assert.equal((await shares.getSharedList(shareId)).sharedBy, null);
});

test("only the owner can change the name setting, and only for a shared list", async () => {
  const { it } = await aliceShares();
  await store.saveListsForUser(BOB, [it], now);
  assert.deepEqual(await shares.setShareOptions("bob", it.id, { showName: true }), { ok: false, reason: "not_found" });
  const notShared = itinerary();
  await store.saveListsForUser(ALICE, [notShared], now);
  assert.deepEqual(await shares.setShareOptions("alice", notShared.id, { showName: true }), { ok: false, reason: "not_found" });
});

test("display-name rules", () => {
  const ok = (raw, value) => assert.deepEqual(checkDisplayName(raw), { ok: true, value }, JSON.stringify(raw));
  const bad = (raw) => assert.equal(checkDisplayName(raw).ok, false, JSON.stringify(raw));
  ok("Sam", "Sam");
  ok("  Zoë \t Martín ", "Zoë Martín");
  ok("Ana\nLuisa", "Ana Luisa");
  ok("a".repeat(40), "a".repeat(40));
  ok("李小龙", "李小龙");
  bad("");
  bad("   ");
  bad("a".repeat(41));
  bad("sam@example.com");
  bad("https://evil.example");
  bad("www.example");
  bad("Get deals at bit.com");
  bad("PortalGo");
  bad("Portal Go Support");
  bad("portal-go team");
  bad("Sam‮evil");
  bad("Sam​");
  bad("Sam\u0007");
  bad(null);
  bad(42);
});

// ---------------------------------------------------------------- ending a link

test("stopping a link ends it at once; sharing again makes a new link and the old one stays dead", async () => {
  const { it, shareId } = await aliceShares();
  assert.equal(await shares.stopSharing("alice", it.id), "stopped");
  assert.equal(await shares.getSharedList(shareId), null);
  assert.equal(db.docs.has(`shares/${shareId}`), false);
  const meta = (await store.getUserLists("alice"))[0];
  assert.equal(meta.shareId, undefined);
  assert.equal(meta.showName, undefined);

  assert.equal(await shares.stopSharing("alice", it.id), "not_shared", "stopping twice is fine");
  const again = await shares.createShare("alice", it.id, {}, now);
  assert.notEqual(again.share.shareId, shareId);
  assert.equal(await shares.getSharedList(shareId), null);
  assert.ok(await shares.getSharedList(again.share.shareId));
});

test("someone else cannot stop your link", async () => {
  const { it, shareId } = await aliceShares();
  await store.saveListsForUser(BOB, [it], now);
  assert.equal(await shares.stopSharing("bob", it.id), "not_shared");
  assert.equal(await shares.stopSharing("bob", uuid()), "not_found");
  assert.ok(await shares.getSharedList(shareId));
});

test("if clearing the index fails after the record is deleted, the link is already dead", async () => {
  const { it, shareId } = await aliceShares();
  db.failTransactions = true;
  await assert.rejects(() => shares.stopSharing("alice", it.id));
  db.failTransactions = false;
  assert.equal(await shares.getSharedList(shareId), null);
  assert.equal(await shares.stopSharing("alice", it.id), "stopped", "repeating finishes the job");
  assert.equal((await store.getUserLists("alice"))[0].shareId, undefined);
});

test("removing a list ends its link", async () => {
  const { it, shareId } = await aliceShares();
  assert.equal(await store.deleteSavedList("alice", it.id), true);
  assert.equal(await shares.getSharedList(shareId), null);
  assert.equal(db.docs.has(`shares/${shareId}`), false);
});

test("deleting the account ends every link and removes the name", async () => {
  const a = await aliceShares();
  const b = await aliceShares(itinerary(), { showName: true });
  await shares.setDisplayName("alice", "Alice");
  const bobs = await (async () => {
    const it = itinerary();
    await store.saveListsForUser(BOB, [it], now);
    return (await shares.createShare("bob", it.id, {}, now)).share.shareId;
  })();

  await store.deleteAccountData({ uid: "alice", email: "alice@example.com" });
  assert.equal(await shares.getSharedList(a.shareId), null);
  assert.equal(await shares.getSharedList(b.shareId), null);
  assert.equal(db.find("shares/").filter(([, v]) => v.ownerUid === "alice").length, 0);
  assert.equal(db.docs.has("users/alice"), false);
  assert.ok(await shares.getSharedList(bobs), "other people's links are untouched");
});

// ---------------------------------------------------------------- saving someone's list

test("a list saved from a link is a copy in the saver's account, labelled as shared with them", async () => {
  const { it, shareId } = await aliceShares();
  const r = await store.claimLists(BOB, [], now, [shareId]);
  assert.deepEqual(r, { saved: [it.id], alreadySaved: [], rejectedFull: [], notFound: [] });
  const meta = (await store.getUserLists("bob"))[0];
  assert.equal(meta.from, "shared");
  assert.equal(meta.shareId, undefined, "the saver does not get the owner's link");
  const copy = await store.getSavedList("bob", it.id);
  assert.equal(copy.title, it.title);
  assert.equal(copy.extractionDebug, undefined);

  // The owner stopping later does not take the saver's copy away.
  await shares.stopSharing("alice", it.id);
  assert.ok(await store.getSavedList("bob", it.id));
});

test("saving through a link works long after the list's own 30-day copy is gone", async () => {
  const { it, shareId } = await aliceShares();
  assert.equal(db.docs.has(`itineraries/${it.id}`), false, "no 30-day copy at all");
  const viaId = await store.claimLists(BOB, [it.id], now);
  assert.deepEqual(viaId.notFound, [it.id]);
  const viaShare = await store.claimLists(BOB, [], now, [shareId]);
  assert.deepEqual(viaShare.saved, [it.id]);
});

test("stopped, unknown and malformed links save nothing and come back as not found", async () => {
  const { it, shareId } = await aliceShares();
  await shares.stopSharing("alice", it.id);
  const unknown = shares.newShareId();
  const r = await store.claimLists(BOB, [], now, [shareId, unknown, "nope"]);
  assert.deepEqual(r.saved, []);
  assert.deepEqual(r.notFound.sort(), [shareId, unknown, "nope"].sort());
  assert.deepEqual(await store.getUserLists("bob"), []);
});

test("saving from links respects the 100-list limit and the 50-id request limit", async () => {
  const { shareId } = await aliceShares();
  const full = Array.from({ length: 100 }, () => itinerary());
  await store.saveListsForUser(BOB, full, now);
  const r = await store.claimLists(BOB, [], now, [shareId]);
  assert.equal(r.rejectedFull.length, 1);
  assert.equal((await store.getUserLists("bob")).length, 100);

  db.docs.clear();
  const many = Array.from({ length: 60 }, () => shares.newShareId());
  const ids = Array.from({ length: 30 }, () => uuid());
  const capped = await store.claimLists(BOB, ids, now, many);
  assert.equal(capped.notFound.length, 50, "30 ids + the first 20 share ids, the rest ignored");
});

test("the owner saving their own link changes nothing", async () => {
  const { it, shareId } = await aliceShares();
  const r = await store.claimLists(ALICE, [], now, [shareId]);
  assert.deepEqual(r.alreadySaved, [it.id]);
  const meta = (await store.getUserLists("alice"))[0];
  assert.equal(meta.shareId, shareId);
  assert.equal(meta.from, undefined);
});

test("sample lists are never saved from a link on a real site", async () => {
  const sample = itinerary({ isDemo: true });
  // Only possible through a forged index entry: sample lists never get into an account normally.
  await store.saveListsForUser(ALICE, [sample], now);
  const { share } = await shares.createShare("alice", sample.id, {}, now);
  const r = await store.claimLists(BOB, [], now, [share.shareId]);
  assert.deepEqual(r.notFound, [share.shareId]);
});

// ---------------------------------------------------------------- export

test("export lists the person's links and name", async () => {
  const { it, shareId } = await aliceShares(itinerary(), { showName: true });
  await shares.setDisplayName("alice", "Alice");
  const data = await store.exportAccountData({ uid: "alice", email: "alice@example.com" }, now);
  assert.equal(data.account.displayName, "Alice");
  assert.deepEqual(data.shares, [{ shareId, listId: it.id, showName: true, showPlan: false, onProfile: false, createdAt: now.toISOString() }]);
});

// ---------------------------------------------------------------- link previews

test("share pages are never indexed, found or not, and the preview says what the list is", () => {
  const found = sharedListMetadata(itinerary({ title: "Lisbon food crawl" }));
  assert.deepEqual(found.robots, { index: false, follow: false, nocache: true });
  assert.equal(found.title, "Lisbon food crawl · PortalGo");
  assert.match(found.description, /^2 places in Lisbon/);
  assert.equal(found.openGraph.title, "Lisbon food crawl");

  const missing = sharedListMetadata(null);
  assert.deepEqual(missing.robots, { index: false, follow: false, nocache: true });
  assert.equal(missing.openGraph, undefined);

  const unknownPlace = sharedListMetadata(itinerary({ title: "Trip", destination: "unknown", places: [{ id: "1", name: "A" }] }));
  assert.match(unknownPlace.description, /^1 place, shared/);
});
