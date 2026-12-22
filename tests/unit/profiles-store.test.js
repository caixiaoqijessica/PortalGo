// Public profiles (lib/accounts/profiles.ts, lib/accounts/profile-rules.ts) against the in-memory
// Firestore: a handle belongs to one account at a time, a profile opens only while its owner has it
// on, it shows only lists whose share link works, and it never reveals who the owner is beyond what
// they chose to show.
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
const profiles = require(path.join(out, "lib/accounts/profiles.js"));
const rules = require(path.join(out, "lib/accounts/profile-rules.js"));
const { profileMetadata } = require(path.join(out, "lib/share/metadata.js"));

const ALICE = { uid: "alice", email: "alice@example.com", provider: "google.com" };
const BOB = { uid: "bob", email: "bob@example.com", provider: "apple.com" };

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
function itinerary(overrides = {}) {
  const id = overrides.id ?? uuid();
  return { id, title: `Trip ${id.slice(-4)}`, destination: "Lisbon", places: [{ id: "p1", name: "A" }, { id: "p2", name: "B" }], ...overrides };
}
const now = new Date("2026-03-18T10:00:00Z");
beforeEach(() => {
  db.docs.clear();
  db.failTransactions = false;
  db.failGets = false;
});

/** Alice with an account record, a handle, and her profile on. */
async function alicePublic(handle = "alice-eats", extra = {}) {
  await store.ensureUser(ALICE, now);
  const r = await profiles.updateProfile("alice", { handle, public: true, ...extra }, now);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}

// ---------------------------------------------------------------- rules

test("handles: lowercase letters, digits and single hyphens, 3 to 30, starting with a letter", () => {
  for (const [raw, value] of [["sam", "sam"], ["@Sam-Eats ", "sam-eats"], ["a1-b2", "a1-b2"], ["x".repeat(30), "x".repeat(30)]]) {
    assert.deepEqual(rules.checkHandle(raw), { ok: true, value }, raw);
    assert.equal(rules.isHandle(value), true, value);
  }
  for (const bad of ["", "ab", "x".repeat(31), "1sam", "-sam", "sam-", "sa--m", "sam_eats", "sam.eats", "sam eats", "sám", "../x", null, 42]) {
    assert.equal(rules.checkHandle(bad).ok, false, JSON.stringify(bad));
    assert.equal(rules.isHandle(bad), false, JSON.stringify(bad));
  }
  assert.equal(rules.isHandle("Sam"), false, "a URL handle must already be lowercase");
});

test("handles that read as PortalGo, its pages or its staff are reserved", () => {
  for (const reserved of ["admin", "api", "account", "support", "signin", "portalgo", "portal-go", "the-portalgo-team", "official"]) {
    const r = rules.checkHandle(reserved);
    assert.equal(r.ok, false, reserved);
    assert.match(r.message, /reserved/, reserved);
    assert.equal(rules.isHandle(reserved), false, reserved);
  }
});

test("bios: optional, one line, at most 160 characters, no email address or link", () => {
  assert.deepEqual(rules.checkBio(null), { ok: true, value: null });
  assert.deepEqual(rules.checkBio("   "), { ok: true, value: null });
  assert.deepEqual(rules.checkBio("  Night markets\nand  noodles "), { ok: true, value: "Night markets and noodles" });
  assert.deepEqual(rules.checkBio("Coffee @ 7am"), { ok: true, value: "Coffee @ 7am" }, "a lone @ is fine");
  assert.equal(rules.checkBio("x".repeat(161)).ok, false);
  for (const bad of ["mail me: sam@example.com", "see https://x.test", "www.example", "follow sam.com", "hi‮evil", 7]) {
    assert.equal(rules.checkBio(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(rules.profilePath("sam"), "/u/sam");
});

// ---------------------------------------------------------------- claiming a handle

test("a profile is off until turned on, and turning it on needs a handle", async () => {
  await store.ensureUser(ALICE, now);
  assert.deepEqual(await profiles.getProfileSettings("alice"), { handle: null, bio: null, public: false });
  const r = await profiles.updateProfile("alice", { public: true }, now);
  assert.equal(r.ok, false);
  assert.equal(r.code, "NEEDS_HANDLE");
  assert.equal(db.find("handles/").length, 0);
});

test("setting a handle claims it in handles/ and saves name, bio and visibility together", async () => {
  const r = await alicePublic("alice-eats", { displayName: "Alice", bio: "Noodles." });
  assert.deepEqual(r, { ok: true, profile: { handle: "alice-eats", bio: "Noodles.", public: true }, displayName: "Alice", published: true });
  assert.deepEqual(db.docs.get("handles/alice-eats"), { uid: "alice", createdAt: now.toISOString() });
  const again = await profiles.updateProfile("alice", { public: true }, now);
  assert.equal(again.published, false, "already public: not published again");
});

test("two accounts can't hold the same handle", async () => {
  await alicePublic("lisbon-bites");
  await store.ensureUser(BOB, now);
  const r = await profiles.updateProfile("bob", { handle: "Lisbon-Bites" }, now);
  assert.equal(r.ok, false);
  assert.equal(r.code, "HANDLE_TAKEN");
  assert.equal(db.docs.get("handles/lisbon-bites").uid, "alice");
  assert.equal((await profiles.getProfileSettings("bob")).handle, null);
});

test("a handle is taken even while its owner's profile is off", async () => {
  await alicePublic("quiet");
  await profiles.updateProfile("alice", { public: false }, now);
  await store.ensureUser(BOB, now);
  assert.equal((await profiles.updateProfile("bob", { handle: "quiet" }, now)).code, "HANDLE_TAKEN");
});

test("renaming frees the old handle at once, in the same step", async () => {
  await alicePublic("old-name");
  const r = await profiles.updateProfile("alice", { handle: "new-name" }, now);
  assert.equal(r.ok, true);
  assert.equal(r.profile.public, true, "still public, at the new address");
  assert.equal(db.docs.has("handles/old-name"), false);
  assert.equal(await profiles.getPublicProfile("old-name"), null);
  assert.ok(await profiles.getPublicProfile("new-name"));

  await store.ensureUser(BOB, now);
  assert.equal((await profiles.updateProfile("bob", { handle: "old-name" }, now)).ok, true, "free for someone else");
});

test("renaming away and back keeps the handle", async () => {
  await alicePublic("boomerang");
  await profiles.updateProfile("alice", { handle: "elsewhere" }, now);
  await profiles.updateProfile("alice", { handle: "boomerang" }, now);
  assert.equal(db.docs.get("handles/boomerang").uid, "alice");
  assert.equal(db.docs.has("handles/elsewhere"), false);
  assert.ok(await profiles.getPublicProfile("boomerang"));
});

test("a leftover handle record (its account no longer names it) blocks nobody and opens nothing", async () => {
  await store.ensureUser(BOB, now);
  db.docs.set("handles/stale", { uid: "alice", createdAt: now.toISOString() });
  db.docs.set("users/alice", { email: "a@x", providers: [], createdAt: "", lastLoginAt: "", lists: [], profile: { handle: "other", public: true } });
  assert.equal(await profiles.getPublicProfile("stale"), null);
  const r = await profiles.updateProfile("bob", { handle: "stale" }, now);
  assert.equal(r.ok, true);
  assert.equal(db.docs.get("handles/stale").uid, "bob");
});

test("clearing the handle turns the profile off and frees the handle", async () => {
  await alicePublic("short-lived");
  const r = await profiles.updateProfile("alice", { handle: null }, now);
  assert.deepEqual(r.profile, { handle: null, bio: null, public: false });
  assert.equal(db.docs.has("handles/short-lived"), false);
});

test("bad fields are refused before anything is written", async () => {
  await store.ensureUser(ALICE, now);
  const before = JSON.stringify([...db.docs.entries()]);
  for (const [patch, code] of [
    [{}, "BAD_REQUEST"],
    [{ public: "yes" }, "BAD_REQUEST"],
    [{ handle: "admin" }, "INVALID_HANDLE"],
    [{ handle: "ok-handle", bio: "write to a@b.co" }, "INVALID_BIO"],
    [{ handle: "ok-handle", displayName: "PortalGo team" }, "INVALID_NAME"],
  ]) {
    const r = await profiles.updateProfile("alice", patch, now);
    assert.equal(r.code, code, JSON.stringify(patch));
  }
  assert.equal(JSON.stringify([...db.docs.entries()]), before);
});

// ---------------------------------------------------------------- what a profile shows

test("a profile shows the chosen name, bio and month joined, and never the uid or email", async () => {
  await alicePublic("alice-eats", { displayName: "Alice", bio: "Noodles." });
  const view = await profiles.getPublicProfile("alice-eats");
  assert.deepEqual(view, { handle: "alice-eats", name: "Alice", bio: "Noodles.", since: "2026-03", lists: [] });
  const text = JSON.stringify(view);
  assert.ok(!text.includes("alice@example.com") && !text.includes('"alice"'), text);
});

test("a profile that is off, unknown or malformed is null, the same for all", async () => {
  await alicePublic("alice-eats");
  await profiles.updateProfile("alice", { public: false }, now);
  for (const handle of ["alice-eats", "nobody-here", "Alice-Eats", "../users/alice", ""]) {
    assert.equal(await profiles.getPublicProfile(handle), null, handle);
  }
});

test("only lists that are shared and picked appear, newest first, linking to their share", async () => {
  await alicePublic();
  const [a, b, c] = [itinerary({ title: "Older" }), itinerary({ title: "Newer" }), itinerary({ title: "Private" })];
  await store.saveListsForUser(ALICE, [a], new Date("2026-03-01T00:00:00Z"));
  await store.saveListsForUser(ALICE, [b, c], new Date("2026-03-02T00:00:00Z"));
  const ra = await profiles.setListOnProfile("alice", a.id, true, now);
  const rb = await profiles.setListOnProfile("alice", b.id, true, now);
  assert.equal(ra.createdShare, true, "showing an unshared list shares it");
  await shares.createShare("alice", c.id, {}, now); // shared, but not on the profile

  const view = await profiles.getPublicProfile("alice-eats");
  assert.deepEqual(view.lists, [
    { shareId: rb.shareId, title: "Newer", destination: "Lisbon", placeCount: 2 },
    { shareId: ra.shareId, title: "Older", destination: "Lisbon", placeCount: 2 },
  ]);
  assert.ok(await shares.getSharedList(ra.shareId), "the profile's link is a working share link");
});

test("taking a list off the profile keeps its share link", async () => {
  await alicePublic();
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it], now);
  const on = await profiles.setListOnProfile("alice", it.id, true, now);
  const off = await profiles.setListOnProfile("alice", it.id, false, now);
  assert.deepEqual(off, { ok: true, onProfile: false, shareId: on.shareId, createdShare: false });
  assert.deepEqual((await profiles.getPublicProfile("alice-eats")).lists, []);
  assert.ok(await shares.getSharedList(on.shareId));
  assert.equal((await store.getUserLists("alice"))[0].onProfile, undefined);
});

test("stopping a share, or removing the list, takes it off the profile at once", async () => {
  await alicePublic();
  const [a, b] = [itinerary(), itinerary()];
  await store.saveListsForUser(ALICE, [a, b], now);
  await profiles.setListOnProfile("alice", a.id, true, now);
  await profiles.setListOnProfile("alice", b.id, true, now);

  await shares.stopSharing("alice", a.id);
  assert.equal((await store.getUserLists("alice")).find((l) => l.id === a.id).onProfile, undefined);
  await store.deleteSavedList("alice", b.id);
  assert.deepEqual((await profiles.getPublicProfile("alice-eats")).lists, []);

  // Sharing again later doesn't put it back on the profile by itself.
  await shares.createShare("alice", a.id, {}, now);
  assert.deepEqual((await profiles.getPublicProfile("alice-eats")).lists, []);
});

test("a list whose share record is gone is not shown, even if the index still says so", async () => {
  await alicePublic();
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it], now);
  const on = await profiles.setListOnProfile("alice", it.id, true, now);
  db.docs.delete(`shares/${on.shareId}`); // a half-finished stop
  assert.deepEqual((await profiles.getPublicProfile("alice-eats")).lists, []);
});

test("you can only put your own lists on your profile", async () => {
  const bobs = itinerary();
  await store.saveListsForUser(BOB, [bobs], now);
  await alicePublic();
  assert.deepEqual(await profiles.setListOnProfile("alice", bobs.id, true, now), { ok: false, reason: "not_found" });
  assert.deepEqual(await profiles.setListOnProfile("alice", "../users/bob", true, now), { ok: false, reason: "not_found" });
  assert.equal(db.find("shares/").length, 0, "nothing was shared");
});

test("a profile shows at most 30 lists, and a full profile shares nothing new", async () => {
  await alicePublic();
  const many = Array.from({ length: rules.MAX_PROFILE_LISTS + 1 }, () => itinerary());
  await store.saveListsForUser(ALICE, many, now);
  for (const it of many.slice(0, rules.MAX_PROFILE_LISTS)) {
    assert.equal((await profiles.setListOnProfile("alice", it.id, true, now)).ok, true);
  }
  const last = many[rules.MAX_PROFILE_LISTS];
  assert.deepEqual(await profiles.setListOnProfile("alice", last.id, true, now), { ok: false, reason: "full" });
  assert.equal((await store.getUserLists("alice")).find((l) => l.id === last.id).shareId, undefined);
  assert.equal((await profiles.getPublicProfile("alice-eats")).lists.length, rules.MAX_PROFILE_LISTS);
});

test("a name or bio stored before today's rules is not shown", async () => {
  await alicePublic();
  const doc = db.docs.get("users/alice");
  db.docs.set("users/alice", { ...doc, displayName: "mail me@x.com", profile: { ...doc.profile, bio: "https://spam.example" } });
  const view = await profiles.getPublicProfile("alice-eats");
  assert.equal(view.name, null);
  assert.equal(view.bio, null);
});

// ---------------------------------------------------------------- export and deletion

test("the data export includes the profile and which shares are on it", async () => {
  await alicePublic("alice-eats", { bio: "Noodles." });
  const it = itinerary();
  await store.saveListsForUser(ALICE, [it], now);
  const on = await profiles.setListOnProfile("alice", it.id, true, now);
  const data = await store.exportAccountData(ALICE, now);
  assert.deepEqual(data.profile, { handle: "alice-eats", bio: "Noodles.", public: true });
  assert.deepEqual(data.shares.map((s) => [s.shareId, s.onProfile]), [[on.shareId, true]]);
});

test("deleting the account releases the handle and ends the profile", async () => {
  await alicePublic("gone-soon");
  await store.deleteAccountData(ALICE);
  assert.equal(db.docs.has("handles/gone-soon"), false);
  assert.equal(await profiles.getPublicProfile("gone-soon"), null);
});

test("deleting the account never releases someone else's handle", async () => {
  await alicePublic("mine");
  db.docs.set("users/bob", { profile: { handle: "mine" } }); // bob's record wrongly names it
  await store.deleteAccountData(BOB);
  assert.equal(db.docs.get("handles/mine").uid, "alice");
});

// ---------------------------------------------------------------- page metadata

test("profile pages are never indexed, found or not", () => {
  assert.deepEqual(profileMetadata(null).robots, { index: false, follow: false, nocache: true });
  const meta = profileMetadata({ handle: "sam", name: "Sam", bio: null, since: null, lists: [{}, {}] });
  assert.equal(meta.title, "Sam (@sam) · PortalGo");
  assert.match(meta.description, /^2 place lists/);
  assert.equal(meta.robots.index, false);
  assert.equal(profileMetadata({ handle: "sam", name: null, bio: "Hi.", since: null, lists: [] }).description, "Hi.");
});

test("two lists added at once can't push a profile past the limit", async () => {
  await alicePublic();
  const many = Array.from({ length: rules.MAX_PROFILE_LISTS + 1 }, () => itinerary());
  await store.saveListsForUser(ALICE, many, now);
  for (const it of many.slice(0, rules.MAX_PROFILE_LISTS - 1)) await profiles.setListOnProfile("alice", it.id, true, now);
  // Both pass the first check (29 listed); the transaction lets only one through.
  const results = await Promise.all(many.slice(-2).map((it) => profiles.setListOnProfile("alice", it.id, true, now)));
  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  assert.equal((await store.getUserLists("alice")).filter((l) => l.onProfile).length, rules.MAX_PROFILE_LISTS);
});
