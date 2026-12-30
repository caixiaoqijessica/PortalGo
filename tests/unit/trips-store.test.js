// The trip store (lib/trips/store.ts) against the in-memory Postgres stand-in, which enforces the
// migration's keys, unique rules, foreign keys and cascades. The database has no row-level policies,
// so the store IS the access control: these tests check that only members see a trip, only owners
// and editors change it, only owners delete it, and that strangers can't even tell a trip exists.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;
const { FakeDb } = require("../helpers/fake-firestore");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");
const { MemorySupabase } = require(path.join(out, "lib/demo/memory-supabase.js"));

const mem = new MemorySupabase();
/** Tables to break: every request to them answers with this error instead. */
const broken = new Map();
/** Tables whose updates match no row, as if another write always got there first. */
const stale = new Set();
const client = {
  from(table) {
    const builder = mem.from(table);
    if (stale.has(table)) {
      let updating = false;
      const proxy = new Proxy(builder, {
        get(target, prop) {
          if (prop === "update") return () => ((updating = true), proxy);
          if (prop === "then" && updating) {
            return (ok, ko) => Promise.resolve({ data: [], error: null, count: null }).then(ok, ko);
          }
          const value = target[prop];
          if (typeof value !== "function") return value;
          if (prop === "then") return value.bind(target);
          return (...args) => (value.apply(target, args), proxy);
        },
      });
      return proxy;
    }
    if (!broken.has(table)) return builder;
    const error = broken.get(table);
    const proxy = new Proxy(builder, {
      get(target, prop) {
        if (prop === "then") {
          return (ok, ko) => Promise.resolve({ data: null, error, count: null }).then(ok, ko);
        }
        const value = target[prop];
        return typeof value === "function" ? (...args) => (value.apply(target, args), proxy) : value;
      },
    });
    return proxy;
  },
};

const fs = new FakeDb();
installMocks({ db: fs, supabase: { module: { createClient: () => client } } });
setFakeFirebaseEnv();
delete process.env.DEMO_MODE;
process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";

const trips = require(path.join(out, "lib/trips/store.js"));
const rules = require(path.join(out, "lib/trips/rules.js"));

const now = new Date("2027-03-01T09:00:00.000Z");
const later = new Date("2027-03-02T09:00:00.000Z");
const MISSING_TRIP = "99999999-9999-4999-8999-999999999999";
const tiktok = (n) => `https://www.tiktok.com/@eats/video/${n}`;

beforeEach(() => {
  mem.clear();
  broken.clear();
  stale.clear();
  fs.docs.clear();
});

async function newTrip(uid = "alice", fields = { name: "Lisbon" }, at = now) {
  const res = await trips.createTrip(uid, fields, at);
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.trip;
}

/** Phase 2 builds invites; until then tests add members straight into the table. */
async function addMember(tripId, uid, role) {
  const { error } = await mem.from("trip_members").insert({ trip_id: tripId, uid, role });
  assert.equal(error, null);
}

async function addPlace(tripId, fields = {}) {
  const { data, error } = await mem.from("trip_places").insert({ trip_id: tripId, name: "Time Out Market", ...fields }).select().single();
  assert.equal(error, null);
  return data;
}

const rows = async (table) => (await mem.from(table).select("*")).data;

// ----- Creating and listing -----

test("creating a trip makes the caller its owner and only member, with defaults", async () => {
  const trip = await newTrip("alice", { name: " Lisbon  long weekend ", destination: "Lisbon", dayCount: 3 });
  assert.deepEqual(
    { ...trip, id: "<id>" },
    {
      id: "<id>",
      name: "Lisbon long weekend",
      destination: "Lisbon",
      startDate: null,
      dayCount: 3,
      pace: "normal",
      status: "planning",
      role: "owner",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }
  );
  assert.match(trip.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual((await rows("trip_members")).map((m) => [m.trip_id, m.uid, m.role]), [[trip.id, "alice", "owner"]]);
  assert.equal((await rows("trips"))[0].owner_uid, "alice");
});

test("bad details are refused before anything is written", async () => {
  assert.equal((await trips.createTrip("alice", { name: "" })).code, "INVALID_NAME");
  assert.equal((await trips.createTrip("alice", { name: "Lisbon", startDate: "2027-02-30" })).code, "INVALID_DATE");
  assert.deepEqual(await rows("trips"), []);
});

test("an account can own 50 trips; the 51st is refused with a way forward", async () => {
  for (let i = 0; i < rules.MAX_TRIPS_PER_ACCOUNT; i++) await newTrip("alice", { name: `Trip ${i}` });
  const res = await trips.createTrip("alice", { name: "One more" });
  assert.deepEqual([res.ok, res.code], [false, "TRIP_LIMIT"]);
  assert.match(res.message, /Delete one/);
  assert.equal((await trips.createTrip("bob", { name: "Bob's first" })).ok, true, "the limit is per account");
});

test("if the owner can't be recorded, the trip is taken back out (no unreachable trips)", async () => {
  broken.set("trip_members", { code: "XX000", message: "boom" });
  await assert.rejects(trips.createTrip("alice", { name: "Lisbon" }), /trips create_owner failed/);
  assert.deepEqual(await rows("trips"), []);
});

test("my trips: only the ones I'm a member of, with my role, most recently changed first", async () => {
  const lisbon = await newTrip("alice", { name: "Lisbon" }, now);
  const porto = await newTrip("alice", { name: "Porto" }, later);
  const bobs = await newTrip("bob", { name: "Bob's Tokyo" });
  await newTrip("bob", { name: "Bob's private" });
  await addMember(bobs.id, "alice", "viewer");
  await trips.updateTrip("alice", lisbon.id, { pace: "relaxed" }, new Date("2027-03-03T00:00:00.000Z"));

  const mine = await trips.listTrips("alice");
  assert.deepEqual(mine.map((t) => [t.name, t.role]), [
    ["Lisbon", "owner"],
    ["Porto", "owner"],
    ["Bob's Tokyo", "viewer"],
  ]);
  assert.ok(mine.find((t) => t.id === porto.id));
  assert.deepEqual(await trips.listTrips("nobody"), []);
});

// ----- Who can see and change what -----

test("strangers get NOT_FOUND for everything, the same as for a trip that doesn't exist", async () => {
  const trip = await newTrip("alice");
  const place = await addPlace(trip.id);
  for (const id of [trip.id, MISSING_TRIP]) {
    assert.equal(await trips.getTrip("mallory", id), null);
    assert.equal((await trips.updateTrip("mallory", id, { name: "Mine now" })).code, "NOT_FOUND");
    assert.equal((await trips.deleteTrip("mallory", id)).code, "NOT_FOUND");
    assert.equal((await trips.addSources("mallory", id, [tiktok(1)])).code, "NOT_FOUND");
    assert.equal((await trips.setRating("mallory", id, place.id, "want")).code, "NOT_FOUND");
  }
  const same = [
    await trips.updateTrip("mallory", trip.id, { name: "x" }),
    await trips.updateTrip("mallory", MISSING_TRIP, { name: "x" }),
  ];
  assert.deepEqual(same[0], same[1], "word for word the same answer: a trip's existence isn't revealed");
  assert.equal((await rows("trips"))[0].name, "Lisbon");
  assert.equal((await rows("trip_sources")).length, 0);
});

test("ids that aren't trip ids are NOT_FOUND without a database error", async () => {
  for (const id of ["", "1", "../trips", "' or 1=1 --", `${MISSING_TRIP}x`]) {
    assert.equal(await trips.getTrip("alice", id), null, id);
    assert.equal(await trips.roleOn("alice", id), null);
  }
});

test("viewers can open a trip but not rate, change or delete it", async () => {
  const trip = await newTrip("alice");
  const place = await addPlace(trip.id);
  await addMember(trip.id, "vic", "viewer");
  assert.equal((await trips.getTrip("vic", trip.id)).role, "viewer");
  assert.equal((await trips.setRating("vic", trip.id, place.id, "want")).code, "FORBIDDEN");
  assert.equal((await trips.updateTrip("vic", trip.id, { name: "x" })).code, "FORBIDDEN");
  assert.equal((await trips.addSources("vic", trip.id, [tiktok(1)])).code, "FORBIDDEN");
  const del = await trips.deleteTrip("vic", trip.id);
  assert.equal(del.code, "FORBIDDEN"); assert.match(del.message, /only the trip's owner/);
  assert.equal((await rows("trips")).length, 1);
});

test("editors can rate, change details and add videos, but only the owner deletes", async () => {
  const trip = await newTrip("alice");
  const place = await addPlace(trip.id);
  await addMember(trip.id, "eddie", "editor");
  assert.equal((await trips.setRating("eddie", trip.id, place.id, "want")).ok, true);
  assert.equal((await trips.updateTrip("eddie", trip.id, { pace: "packed" })).trip.role, "editor");
  assert.equal((await trips.addSources("eddie", trip.id, [tiktok(1)])).added.length, 1);
  assert.equal((await trips.deleteTrip("eddie", trip.id)).code, "FORBIDDEN");
  assert.equal((await rows("trip_sources"))[0].added_by, "eddie");
});

// ----- Reading a trip -----

test("opening a trip shows its videos, places (seen in how many videos) and only my own ratings", async () => {
  const trip = await newTrip("alice");
  await addMember(trip.id, "eddie", "editor");
  const added = await trips.addSources("alice", trip.id, [tiktok(1), tiktok(2)], now);
  const [s1, s2] = added.added.map((s) => s.id);
  const market = await addPlace(trip.id, { google_place_id: "g1", source_ids: [s1, s2], lat: 38.7, lng: -9.1, details: { category: "food" } });
  const tower = await addPlace(trip.id, { name: "Belém Tower", source_ids: [s2, "00000000-0000-4000-8000-000000000000"] });
  await trips.setRating("alice", trip.id, market.id, "want");
  await trips.setRating("eddie", trip.id, market.id, "skip");
  await trips.setRating("eddie", trip.id, tower.id, "maybe");

  const detail = await trips.getTrip("alice", trip.id);
  assert.deepEqual(detail.sources.map((s) => [s.url, s.platform, s.status, s.errorCode]), [
    [tiktok(1), "tiktok", "queued", null],
    [tiktok(2), "tiktok", "queued", null],
  ]);
  assert.deepEqual(detail.places.map((p) => [p.name, p.seenIn, p.googlePlaceId]), [
    ["Time Out Market", 2, "g1"],
    ["Belém Tower", 1, null],
  ], "a source that no longer exists doesn't count");
  assert.deepEqual(detail.places[0].details, { category: "food" });
  assert.deepEqual(detail.myRatings, { [market.id]: "want" }, "eddie's ratings aren't alice's");
  assert.deepEqual((await trips.getTrip("eddie", trip.id)).myRatings, { [market.id]: "skip", [tower.id]: "maybe" });
  for (const key of ["owner_uid", "added_by", "video_key"]) {
    assert.ok(!JSON.stringify(detail).includes(`"${key}"`), `${key} never leaves the store`);
  }
});

// ----- Changing and deleting -----

test("updating changes only what is sent and bumps updated_at; null clears optional details", async () => {
  const trip = await newTrip("alice", { name: "Lisbon", destination: "Lisbon", startDate: "2027-05-01", dayCount: 4 });
  const res = await trips.updateTrip("alice", trip.id, { destination: null, pace: "relaxed" }, later);
  assert.deepEqual(
    [res.trip.name, res.trip.destination, res.trip.startDate, res.trip.dayCount, res.trip.pace, res.trip.updatedAt],
    ["Lisbon", null, "2027-05-01", 4, "relaxed", later.toISOString()]
  );
  assert.equal(res.trip.createdAt, now.toISOString());
  assert.equal((await trips.updateTrip("alice", trip.id, {})).code, "BAD_REQUEST");
  assert.equal((await trips.updateTrip("alice", trip.id, { dayCount: 31 })).code, "INVALID_DAYS");
  assert.equal((await trips.updateTrip("alice", trip.id, { owner_uid: "mallory", name: "x" })).trip.name, "x");
  assert.equal((await rows("trips"))[0].owner_uid, "alice", "unknown fields are ignored, never written");
});

test("deleting a trip deletes everything in it and nothing else", async () => {
  const trip = await newTrip("alice");
  const other = await newTrip("bob");
  await addMember(trip.id, "eddie", "editor");
  await trips.addSources("alice", trip.id, [tiktok(1)]);
  await trips.addSources("bob", other.id, [tiktok(1)]);
  const place = await addPlace(trip.id);
  await trips.setRating("eddie", trip.id, place.id, "want");
  await mem.from("trip_itineraries").insert({ trip_id: trip.id, version: 1, created_by: "alice" });

  assert.deepEqual(await trips.deleteTrip("alice", trip.id), { ok: true });
  assert.equal(await trips.getTrip("alice", trip.id), null);
  assert.equal(await trips.getTrip("eddie", trip.id), null);
  for (const table of ["trip_members", "trip_sources", "trip_places", "place_ratings", "trip_itineraries"]) {
    assert.ok((await rows(table)).every((r) => r.trip_id === other.id), table);
  }
  assert.equal((await trips.getTrip("bob", other.id)).sources.length, 1);
});

// ----- Adding videos -----

test("adding videos: each video once per trip however it was pasted; the rest is reported", async () => {
  const trip = await newTrip("alice");
  const first = await trips.addSources("alice", trip.id, `${tiktok(1)}\n${tiktok(1)}?is_from_webapp=1 https://youtu.be/abc not-a-link`, later);
  assert.equal(first.ok, true);
  assert.deepEqual(first.added.map((s) => [s.platform, s.status]), [["tiktok", "queued"], ["youtube", "queued"]]);
  assert.deepEqual(first.repeated, [`${tiktok(1)}?is_from_webapp=1`]);
  assert.deepEqual(first.invalid, ["not-a-link"]);
  assert.deepEqual(first.alreadyAdded, []);
  assert.equal((await trips.getTrip("alice", trip.id)).updatedAt, later.toISOString(), "the trip counts as changed");

  const second = await trips.addSources("alice", trip.id, ["https://www.youtube.com/watch?v=abc", tiktok(2)]);
  assert.deepEqual(second.added.map((s) => s.url), [tiktok(2)]);
  assert.deepEqual(second.alreadyAdded, ["https://www.youtube.com/watch?v=abc"]);
  assert.equal((await rows("trip_sources")).length, 3);
});

test("the same video can be on two different trips", async () => {
  const a = await newTrip("alice", { name: "A" });
  const b = await newTrip("alice", { name: "B" });
  assert.equal((await trips.addSources("alice", a.id, [tiktok(1)])).added.length, 1);
  assert.equal((await trips.addSources("alice", b.id, [tiktok(1)])).added.length, 1);
});

test("two batches racing with the same video add it once; the loser reports it as already added", async () => {
  const trip = await newTrip("alice");
  await addMember(trip.id, "eddie", "editor");
  const [x, y] = await Promise.all([
    trips.addSources("alice", trip.id, [tiktok(7)]),
    trips.addSources("eddie", trip.id, [tiktok(7)]),
  ]);
  assert.equal((await rows("trip_sources")).length, 1);
  assert.deepEqual([x.added.length + y.added.length, x.alreadyAdded.length + y.alreadyAdded.length], [1, 1]);
});

test("a trip holds up to 200 videos; a batch that would pass that is refused whole, saying how many fit", async () => {
  const trip = await newTrip("alice");
  for (let i = 0; i < 6; i++) {
    const batch = Array.from({ length: 30 }, (_, j) => tiktok(i * 30 + j));
    assert.equal((await trips.addSources("alice", trip.id, batch)).added.length, 30);
  }
  const over = await trips.addSources("alice", trip.id, Array.from({ length: 25 }, (_, j) => tiktok(1000 + j)));
  assert.deepEqual([over.ok, over.code], [false, "SOURCE_LIMIT"]);
  assert.match(over.message, /20 more videos/);
  assert.equal((await rows("trip_sources")).length, 180, "nothing from the refused batch was added");
  const again = await trips.addSources("alice", trip.id, [tiktok(0), ...Array.from({ length: 20 }, (_, j) => tiktok(2000 + j))]);
  assert.equal(again.added.length, 20, "videos already on the trip don't count against the room left");
  assert.match((await trips.addSources("alice", trip.id, [tiktok(9999)])).message, /already has 200/);
});

test("no links, or too many at once, is refused", async () => {
  const trip = await newTrip("alice");
  assert.equal((await trips.addSources("alice", trip.id, "")).code, "NO_LINKS");
  assert.equal((await trips.addSources("alice", trip.id, Array.from({ length: 31 }, (_, i) => tiktok(i)))).code, "TOO_MANY_LINKS");
  assert.deepEqual(await rows("trip_sources"), []);
});

// ----- Rating places -----

test("rating: set, change and clear; one rating per person per place", async () => {
  const trip = await newTrip("alice");
  const place = await addPlace(trip.id);
  assert.deepEqual(await trips.setRating("alice", trip.id, place.id, "want", now), { ok: true, rating: "want" });
  assert.deepEqual(await trips.setRating("alice", trip.id, place.id, "skip", later), { ok: true, rating: "skip" });
  assert.deepEqual((await rows("place_ratings")).map((r) => [r.uid, r.rating, r.updated_at]), [["alice", "skip", later.toISOString()]]);
  assert.deepEqual(await trips.setRating("alice", trip.id, place.id, null), { ok: true, rating: null });
  assert.deepEqual(await rows("place_ratings"), []);
  assert.equal((await trips.setRating("alice", trip.id, place.id, "love")).code, "BAD_REQUEST");
});

test("a place from another trip can't be rated through this one", async () => {
  const mine = await newTrip("alice");
  const bobs = await newTrip("bob");
  const bobsPlace = await addPlace(bobs.id);
  const res = await trips.setRating("alice", mine.id, bobsPlace.id, "want");
  assert.deepEqual([res.ok, res.code], [false, "NOT_FOUND"]);
  assert.equal((await trips.setRating("alice", mine.id, "not-an-id", "want")).code, "NOT_FOUND");
  assert.deepEqual(await rows("place_ratings"), []);
});

// ----- Failures -----

test("database failures throw (the route answers 503) and log only the operation and code", async () => {
  const trip = await newTrip("alice");
  broken.set("trip_members", { code: "57014", message: "canceling statement: secret detail alice@example.com" });
  const logged = [];
  const original = console.error;
  console.error = (line) => logged.push(String(line));
  try {
    await assert.rejects(trips.getTrip("alice", trip.id), /trips role failed/);
    await assert.rejects(trips.listTrips("alice"), /trips list_members failed/);
  } finally {
    console.error = original;
  }
  assert.deepEqual(JSON.parse(logged[0]), { event: "trips_store_failed", op: "role", supabase_code: "57014" });
  assert.ok(logged.every((l) => !l.includes("secret") && !l.includes("alice")));
});

// ----- The account's data -----

test("account export: every trip I'm in, in full; nothing when I'm in none", async () => {
  const trip = await newTrip("alice", { name: "Lisbon" });
  await trips.addSources("alice", trip.id, [tiktok(1)]);
  const bobs = await newTrip("bob", { name: "Bob's" });
  await addMember(bobs.id, "alice", "editor");
  const exported = await trips.exportAccountTrips("alice");
  assert.deepEqual(exported.map((t) => [t.name, t.role, t.sources.length]).sort(), [["Bob's", "editor", 0], ["Lisbon", "owner", 1]]);
  assert.deepEqual(await trips.exportAccountTrips("nobody"), []);
});

test("account deletion: my trips go entirely; in others' trips my membership and ratings go and my uid is cleared", async () => {
  const mine = await newTrip("alice", { name: "Mine" });
  await trips.addSources("alice", mine.id, [tiktok(1)]);
  const bobs = await newTrip("bob", { name: "Bob's" });
  await addMember(bobs.id, "alice", "editor");
  await trips.addSources("alice", bobs.id, [tiktok(2)]);
  const place = await addPlace(bobs.id, { suggested_by: "alice" });
  await trips.setRating("alice", bobs.id, place.id, "want");
  await trips.setRating("bob", bobs.id, place.id, "maybe");
  await mem.from("trip_itineraries").insert({ trip_id: bobs.id, version: 1, created_by: "alice" });

  await trips.deleteAccountTrips("alice");
  await trips.deleteAccountTrips("alice"); // idempotent

  assert.deepEqual((await rows("trips")).map((t) => t.name), ["Bob's"]);
  assert.deepEqual((await rows("trip_members")).map((m) => m.uid), ["bob"]);
  assert.deepEqual((await rows("place_ratings")).map((r) => r.uid), ["bob"]);
  const bobView = await trips.getTrip("bob", bobs.id);
  assert.equal(bobView.sources.length, 1, "what alice added stays in bob's trip");
  assert.ok(!JSON.stringify(await Promise.all(["trips", "trip_members", "trip_sources", "trip_places", "place_ratings", "trip_itineraries"].map(rows))).includes('"alice"'), "alice's uid is nowhere");
  assert.deepEqual(await trips.listTrips("alice"), []);
});

test("before the migration is applied, export and deletion treat the missing tables as no trips", async () => {
  for (const code of ["42P01", "PGRST205"]) {
    for (const table of ["trips", "trip_members"]) broken.set(table, { code, message: "relation does not exist" });
    assert.deepEqual(await trips.exportAccountTrips("alice"), []);
    await trips.deleteAccountTrips("alice");
  }
  broken.set("trips", { code: "57014", message: "timeout" });
  await assert.rejects(trips.deleteAccountTrips("alice"), /account_delete_owned failed/, "a real failure still stops deletion");
});

test("deleting the whole account (lib/accounts/store.ts) deletes the trips too, and a trips failure stops it", async () => {
  const accounts = require(path.join(out, "lib/accounts/store.js"));
  const identity = { uid: "alice", email: "alice@example.com", provider: "google.com" };
  await newTrip("alice");
  fs.docs.set("users/alice", { email: identity.email, lists: [] });

  broken.set("trips", { code: "57014", message: "timeout" });
  await assert.rejects(accounts.deleteAccountData(identity));
  assert.ok(fs.docs.has("users/alice"), "the account record stays, so deletion can be retried");

  broken.clear();
  await accounts.deleteAccountData(identity);
  assert.deepEqual(await rows("trips"), []);
  assert.ok(!fs.docs.has("users/alice"));
});

// ----- Places from videos (the background runner) -----

const MARKET = { name: "Time Out Market", lat: 38.7069, lng: -9.1459, details: { googlePlaceId: "g-market", rating: 4.5 } };
const BELEM = { name: "Pastéis de Belém", lat: 38.6975, lng: -9.2032, details: {} };

async function videos(trip, count = 2) {
  const res = await trips.addSources("alice", trip.id, Array.from({ length: count }, (_, i) => tiktok(i + 1)), now);
  assert.equal(res.ok, true);
  return res.added.map((s) => s.id);
}

test("a finished video's places join the trip, merged with what earlier videos found", async () => {
  const trip = await newTrip();
  const [s1, s2] = await videos(trip);
  assert.deepEqual(await trips.savePlacesFromSource(trip.id, s1, [MARKET, BELEM], later), { ok: true, added: 2, merged: 0, placesInVideo: 2 });
  const again = { ...MARKET, name: "Time Out Market Lisboa", details: { googlePlaceId: "g-market", photoUrl: "p.jpg" } };
  assert.deepEqual(await trips.savePlacesFromSource(trip.id, s2, [again], later), { ok: true, added: 0, merged: 1, placesInVideo: 1 });

  const detail = await trips.getTrip("alice", trip.id);
  assert.deepEqual(
    detail.places.map((p) => [p.name, p.googlePlaceId, p.seenIn]),
    [["Time Out Market", "g-market", 2], ["Pastéis de Belém", null, 1]]
  );
  assert.deepEqual(detail.places[0].details, { googlePlaceId: "g-market", rating: 4.5, photoUrl: "p.jpg" });
  assert.deepEqual(detail.sources.map((s) => [s.status, s.placesFound]), [["done", 2], ["done", 1]]);
  assert.equal(detail.updatedAt, later.toISOString());
});

test("saving the same video's places again changes nothing (a retried step is harmless)", async () => {
  const trip = await newTrip();
  const [s1] = await videos(trip);
  await trips.savePlacesFromSource(trip.id, s1, [MARKET, BELEM], now);
  const before = await rows("trip_places");
  assert.deepEqual(await trips.savePlacesFromSource(trip.id, s1, [MARKET, BELEM], later), { ok: true, added: 0, merged: 2, placesInVideo: 2 });
  assert.deepEqual(await rows("trip_places"), before);
  assert.equal((await trips.getTrip("alice", trip.id)).updatedAt, now.toISOString(), "nothing changed, so the trip isn't touched");
});

test("videos finishing at once all land: no mention is lost and no place is added twice", async () => {
  const trip = await newTrip();
  const [s1, s2, s3] = await videos(trip, 3);
  await trips.savePlacesFromSource(trip.id, s1, [MARKET], now);
  // Both videos mention a place already on the trip and a new one (with a Google id, so the
  // database's unique key can settle which video adds it).
  const belem = { ...BELEM, details: { googlePlaceId: "g-belem" } };
  const results = await Promise.all([
    trips.savePlacesFromSource(trip.id, s2, [MARKET, belem], later),
    trips.savePlacesFromSource(trip.id, s3, [MARKET, belem], later),
  ]);
  assert.deepEqual(results.map((r) => r.ok), [true, true]);
  const places = Object.fromEntries((await rows("trip_places")).map((p) => [p.name, [...p.source_ids].sort()]));
  assert.deepEqual(places, { "Time Out Market": [s1, s2, s3].sort(), "Pastéis de Belém": [s2, s3].sort() });
});

test("two videos adding the same new place at once: the unique key picks one, the other merges into it", async () => {
  const trip = await newTrip();
  const [s1, s2] = await videos(trip);
  const results = await Promise.all([
    trips.savePlacesFromSource(trip.id, s1, [MARKET], later),
    trips.savePlacesFromSource(trip.id, s2, [{ ...MARKET, name: "Time Out Market Lisboa" }], later),
  ]);
  assert.deepEqual(results.map((r) => [r.ok, r.added + r.merged]), [[true, 1], [true, 1]]);
  assert.deepEqual(results.map((r) => r.added).sort(), [0, 1]);
  const places = await rows("trip_places");
  assert.equal(places.length, 1);
  assert.deepEqual([...places[0].source_ids].sort(), [s1, s2].sort());
});

test("if another write keeps getting there first, saving gives up after a few fresh tries and throws", async () => {
  const trip = await newTrip();
  const [s1, s2] = await videos(trip);
  await trips.savePlacesFromSource(trip.id, s1, [MARKET], now);
  stale.add("trip_places");
  await assert.rejects(trips.savePlacesFromSource(trip.id, s2, [MARKET], later), /trips merge failed/);
  stale.clear();
  assert.equal((await rows("trip_sources")).find((s) => s.id === s2).status, "queued", "the video isn't marked done");
});

test("a video that isn't on the trip (or was deleted meanwhile) is refused without writing anything", async () => {
  const trip = await newTrip();
  const other = await newTrip("bob", { name: "Bob's trip" });
  const [s1] = await videos(trip);
  for (const [tripId, sourceId] of [[other.id, s1], [trip.id, MISSING_TRIP], ["not-a-uuid", s1], [trip.id, "nope"]]) {
    const res = await trips.savePlacesFromSource(tripId, sourceId, [MARKET], later);
    assert.deepEqual([res.ok, res.code], [false, "NOT_FOUND"]);
  }
  assert.deepEqual(await rows("trip_places"), []);
});

test("a database failure while saving places throws, so the runner retries the video", async () => {
  const trip = await newTrip();
  const [s1] = await videos(trip);
  broken.set("trip_places", { code: "XX000", message: "boom" });
  const quiet = console.error;
  console.error = () => {};
  try {
    await assert.rejects(trips.savePlacesFromSource(trip.id, s1, [MARKET], later), /trips merge_read failed/);
  } finally {
    console.error = quiet;
  }
});

// ----- Taking videos and places off -----

test("removing a video takes the places only it mentions, with their votes, and keeps shared ones", async () => {
  const trip = await newTrip();
  const [s1, s2] = await videos(trip);
  await trips.savePlacesFromSource(trip.id, s1, [MARKET, BELEM], now);
  await trips.savePlacesFromSource(trip.id, s2, [MARKET], now);
  const [market, belem] = (await trips.getTrip("alice", trip.id)).places;
  for (const p of [market, belem]) await trips.setRating("alice", trip.id, p.id, "want", now);

  assert.deepEqual(await trips.removeSource("alice", trip.id, s1, later), { ok: true, places: 1 });
  const after = await trips.getTrip("alice", trip.id);
  assert.deepEqual(after.places.map((p) => [p.name, p.seenIn]), [["Time Out Market", 1]]);
  assert.deepEqual(after.sources.map((s) => s.id), [s2]);
  assert.deepEqual((await rows("place_ratings")).map((r) => r.place_id), [market.id]);
  assert.equal(after.updatedAt, later.toISOString());

  assert.equal((await trips.removeSource("alice", trip.id, s1, later)).code, "NOT_FOUND");
  assert.deepEqual(await trips.removeSource("alice", trip.id, s2, later), { ok: true, places: 1 });
  assert.deepEqual(await rows("trip_places"), []);
});

test("a video removed while it is processing adds nothing afterwards", async () => {
  const trip = await newTrip();
  const [s1] = await videos(trip, 1);
  assert.equal((await trips.removeSource("alice", trip.id, s1, now)).ok, true);
  assert.equal((await trips.savePlacesFromSource(trip.id, s1, [MARKET], later)).code, "NOT_FOUND");
  assert.deepEqual(await rows("trip_places"), []);
});

test("editors can take a place off; viewers, strangers and ids from another trip can't", async () => {
  const trip = await newTrip();
  const other = await newTrip("carol", { name: "Porto" });
  await addMember(trip.id, "ed", "editor");
  await addMember(trip.id, "vi", "viewer");
  const [s1] = await videos(trip, 1);
  const place = await addPlace(trip.id, { source_ids: [s1] });

  for (const remove of [(uid, id) => trips.removePlace(uid, id, place.id), (uid, id) => trips.removeSource(uid, id, s1)]) {
    assert.equal((await remove("vi", trip.id)).code, "FORBIDDEN");
    assert.equal((await remove("mallory", trip.id)).code, "NOT_FOUND");
    assert.equal((await remove("carol", other.id)).code, "NOT_FOUND");
  }
  assert.equal((await trips.removePlace("ed", trip.id, "not-an-id")).code, "NOT_FOUND");
  assert.equal((await rows("trip_places")).length, 1);
  assert.equal((await rows("trip_sources")).length, 1);
  assert.deepEqual(await trips.removePlace("ed", trip.id, place.id), { ok: true });
  assert.deepEqual(await rows("trip_places"), []);
});
