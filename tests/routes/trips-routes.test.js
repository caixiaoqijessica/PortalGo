// The REAL trips routes (app/api/trips/**) over the in-memory Postgres stand-in: the front door
// (trips and accounts switched on, same-origin writes, a verified signed-in person), that only
// members ever see a trip and only the right roles change it, the input checks, the per-account
// brake on writes, and that failures answer 503 without detail.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { FakeAuth } = require("../helpers/fake-auth");
const { installMocks, setFakeFirebaseEnv } = require("../helpers/mocks");
const { MemorySupabase } = require(path.join(out, "lib/demo/memory-supabase.js"));

const mem = new MemorySupabase();
/** Tables to break: every request to them answers with this error. */
const broken = new Map();
const client = {
  from(table) {
    if (!broken.has(table)) return mem.from(table);
    const error = broken.get(table);
    const proxy = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (ok, ko) => Promise.resolve({ data: null, error, count: null }).then(ok, ko);
        return () => proxy;
      },
    });
    return proxy;
  },
};

const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
  set: (n, v) => jar.set(n, v),
  delete: (n) => jar.delete(typeof n === "string" ? n : n.name),
};
const db = new FakeDb();
const auth = new FakeAuth();
const afterTasks = [];
/** Background runs the routes started; `startFails` makes starting one throw. */
const runs = [];
let startFails = false;
const workflow = {
  start: async (fn, args) => {
    if (startFails) throw new Error("queue at 10.0.0.5 is down");
    runs.push({ name: fn.name, job: args[0] });
    return { runId: "run" };
  },
};
installMocks({ db, auth, cookieStore, afterTasks, workflow, supabase: { module: { createClient: () => client } } });

const route = (p) => require(path.join(out, "app/api", p, "route.js"));
const tripsRoute = route("trips");
const tripRoute = route("trips/[id]");
const sourcesRoute = route("trips/[id]/sources");
const ratingRoute = route("trips/[id]/places/[placeId]/rating");
const placeRoute = route("trips/[id]/places/[placeId]");
const sourceRoute = route("trips/[id]/sources/[sourceId]");
const inviteRoute = route("trips/[id]/invite");
const memberRoute = route("trips/[id]/members/[key]");
const joinRoute = route("trips/join");
const session = route("auth/session");
const store = require(path.join(out, "lib/trips/store.js"));
const rules = require(path.join(out, "lib/trips/rules.js"));

beforeEach(() => {
  mem.clear(); broken.clear(); db.docs.clear(); jar.clear();
  runs.length = 0; startFails = false;
  db.failTransactions = false; db.failGets = false;
  auth.deleted.clear(); auth.revokedAtSeq.clear();
  setFakeFirebaseEnv();
  delete process.env.DEMO_MODE;
  delete process.env.TRIPS_WRITES_PER_HOUR;
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  process.env.NEXT_PUBLIC_TRIPS_ENABLED = "true";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.RUN_LOG_HASH_SALT = "trips-test-salt";
});

const SAME = { "sec-fetch-site": "same-origin" };
const CROSS = { "sec-fetch-site": "cross-site" };
async function call(fn, { method = "GET", headers = SAME, body, raw, params } = {}) {
  const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
  const res = await fn(new Request("http://localhost/api/trips", {
    method, headers: { ...(payload === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: payload,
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

const MISSING = "99999999-9999-4999-8999-999999999999";
const tiktok = (n) => `https://www.tiktok.com/@eats/video/${n}`;
const metric = (name) => [...db.docs.entries()].filter(([k]) => k.startsWith(`metric_counters/${name}_`)).reduce((s, [, v]) => s + v.count, 0);
const rows = async (table) => (await mem.from(table).select("*")).data;

const list = (headers) => call(tripsRoute.GET, { headers });
const create = (body, headers) => call(tripsRoute.POST, { method: "POST", body, headers });
const open = (id, headers) => call(tripRoute.GET, { params: { id }, headers });
const patch = (id, body, headers) => call(tripRoute.PATCH, { method: "PATCH", params: { id }, body, headers });
const remove = (id, headers) => call(tripRoute.DELETE, { method: "DELETE", params: { id }, headers });
const addVideos = (id, body, headers) => call(sourcesRoute.POST, { method: "POST", params: { id }, body, headers });
const rate = (id, placeId, body, headers) => call(ratingRoute.PUT, { method: "PUT", params: { id, placeId }, body, headers });
const removePlace = (id, placeId, headers) => call(placeRoute.DELETE, { method: "DELETE", params: { id, placeId }, headers });
const removeVideo = (id, sourceId, headers) => call(sourceRoute.DELETE, { method: "DELETE", params: { id, sourceId }, headers });

const getInvite = (id, headers) => call(inviteRoute.GET, { params: { id }, headers });
const inviteOn = (id, headers) => call(inviteRoute.POST, { method: "POST", params: { id }, headers });
const inviteOff = (id, headers) => call(inviteRoute.DELETE, { method: "DELETE", params: { id }, headers });
const kick = (id, key, headers) => call(memberRoute.DELETE, { method: "DELETE", params: { id, key }, headers });
const join = (token, headers) => call(joinRoute.POST, { method: "POST", body: { token }, headers });

/** Every route on one trip once: opening it first, then the writes. */
function tripRoutes(id = MISSING, placeId = MISSING, headers = SAME) {
  return [
    open(id, headers),
    patch(id, { name: "Porto" }, headers),
    remove(id, headers),
    addVideos(id, { links: [tiktok(1)] }, headers),
    rate(id, placeId, { rating: "want" }, headers),
    inviteOn(id, headers),
    inviteOff(id, headers),
    kick(id, "0123456789abcdef", headers),
    removePlace(id, placeId, headers),
    removeVideo(id, MISSING, headers),
  ];
}

/** Every trips route once, for the front-door tests. */
function everyRoute(id = MISSING, placeId = MISSING, headers = SAME) {
  return [
    list(headers), create({ name: "Lisbon" }, headers), join("a".repeat(22), headers), getInvite(id, headers),
    ...tripRoutes(id, placeId, headers),
  ];
}

async function aliceTrip(fields = { name: "Lisbon" }) {
  await signInAs(ALICE);
  const res = await create(fields);
  assert.equal(res.status, 201);
  return (await res.json()).trip;
}

async function addPlace(tripId) {
  const { data, error } = await mem.from("trip_places").insert({ trip_id: tripId, name: "Time Out Market" }).select().single();
  assert.equal(error, null);
  return data;
}

// ---------------------------------------------------------------- the front door

test("with trips switched off, every trips route is a 404, even for a signed-in person", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_TRIPS_ENABLED = "false";
  for (const r of await Promise.all(everyRoute())) assert.equal(r.status, 404);
  assert.deepEqual(await rows("trips"), []);
});

test("in preview the routes work, so people given the address can try trips", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_TRIPS_ENABLED = "preview";
  assert.equal((await list()).status, 200);
});

test("trips need accounts and trip storage too: without either, the routes are a 404", async () => {
  await signInAs(ALICE);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "false";
  for (const r of await Promise.all(everyRoute())) assert.equal(r.status, 404);
  process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED = "true";
  delete process.env.SUPABASE_URL;
  for (const r of await Promise.all(everyRoute())) assert.equal(r.status, 404);
});

test("anonymous callers get 401", async () => {
  for (const r of await Promise.all(everyRoute())) {
    assert.equal(r.status, 401);
    assert.equal((await r.json()).code, "NOT_SIGNED_IN");
  }
});

test("an unverified account can't use trips", async () => {
  await signInAs(UNVERIFIED);
  for (const r of await Promise.all(everyRoute())) {
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "EMAIL_NOT_VERIFIED");
  }
  assert.deepEqual(await rows("trips"), []);
});

test("writes from other sites are refused, even when signed in, and change nothing", async () => {
  const trip = await aliceTrip();
  const place = await addPlace(trip.id);
  await inviteOn(trip.id);
  const [{ token }] = await rows("trip_invites");
  const writes = [create({ name: "Porto" }, CROSS), join(token, CROSS), ...tripRoutes(trip.id, place.id, CROSS).slice(1)];
  for (const r of await Promise.all(writes)) {
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "FORBIDDEN_ORIGIN");
  }
  assert.equal((await rows("trips")).length, 1);
  assert.equal((await rows("trips"))[0].name, "Lisbon");
  assert.deepEqual(await rows("trip_sources"), []);
  assert.deepEqual(await rows("place_ratings"), []);
  assert.deepEqual((await rows("trip_invites")).map((i) => i.token), [token], "the link is still on");
});

// ---------------------------------------------------------------- a trip end to end

test("a trip end to end: start it, see it, change it, add videos, rate a place, delete it", async () => {
  await signInAs(ALICE);
  const created = await create({ name: "Lisbon long weekend", destination: "Lisbon", dayCount: 3, pace: "relaxed" });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const { trip } = await created.json();
  assert.deepEqual(Object.keys(trip).sort(), ["createdAt", "dayCount", "destination", "id", "name", "pace", "role", "startDate", "status", "updatedAt"]);
  assert.deepEqual([trip.name, trip.role, trip.pace, trip.dayCount], ["Lisbon long weekend", "owner", "relaxed", 3]);

  const mine = await (await list()).json();
  assert.deepEqual(mine.trips.map((t) => t.id), [trip.id]);

  const changed = await patch(trip.id, { startDate: "2027-05-01", dayCount: null });
  assert.equal(changed.status, 200);
  const after = (await changed.json()).trip;
  assert.deepEqual([after.startDate, after.dayCount, after.name], ["2027-05-01", null, "Lisbon long weekend"]);

  const added = await addVideos(trip.id, { links: `${tiktok(1)}\n${tiktok(1)}?is_from_webapp=1 not-a-link ${tiktok(2)}` });
  assert.equal(added.status, 200);
  const batch = await added.json();
  assert.deepEqual(batch.added.map((s) => [s.platform, s.status]), [["tiktok", "queued"], ["tiktok", "queued"]]);
  assert.equal(batch.repeated.length, 1);
  assert.deepEqual(batch.invalid, ["not-a-link"]);
  assert.equal("ok" in batch, false);

  const place = await addPlace(trip.id);
  const rated = await rate(trip.id, place.id, { rating: "want" });
  assert.deepEqual([rated.status, await rated.json()], [200, { rating: "want" }]);

  const opened = await (await open(trip.id)).json();
  assert.equal(opened.trip.sources.length, 2);
  assert.deepEqual(opened.trip.myRatings, { [place.id]: "want" });

  const cleared = await rate(trip.id, place.id, { rating: null });
  assert.deepEqual(await cleared.json(), { rating: null });

  assert.equal((await remove(trip.id)).status, 200);
  assert.equal((await open(trip.id)).status, 404);
  for (const table of ["trips", "trip_members", "trip_sources", "trip_places"]) assert.deepEqual(await rows(table), [], table);

  assert.equal(metric("trip_created"), 1);
  assert.equal(metric("trip_videos_added"), 1);
});

// ---------------------------------------------------------------- only members, only the right roles

test("a wrong place and a wrong video come off the trip", async () => {
  const trip = await aliceTrip();
  const { added } = await (await addVideos(trip.id, { links: [tiktok(1), tiktok(2)] })).json();
  const place = await addPlace(trip.id);
  assert.equal((await removePlace(trip.id, place.id)).status, 200);
  assert.equal((await removePlace(trip.id, place.id)).status, 404);
  const res = await removeVideo(trip.id, added[0].id);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, places: 0 });
  assert.deepEqual((await rows("trip_sources")).map((s) => s.id), [added[1].id]);
  broken.set("trip_places", { code: "XX000", message: "secret detail" });
  const failed = await removePlace(trip.id, place.id);
  assert.equal(failed.status, 503);
  assert.ok(!(await failed.text()).includes("secret"));
});

test("to someone else, another person's trip answers exactly like a trip that doesn't exist", async () => {
  const trip = await aliceTrip();
  const place = await addPlace(trip.id);
  await signInAs(BOB);

  const theirs = await Promise.all(tripRoutes(trip.id, place.id));
  const nowhere = await Promise.all(tripRoutes(MISSING, MISSING));
  for (let i = 0; i < theirs.length; i++) {
    assert.equal(theirs[i].status, 404);
    assert.deepEqual(await theirs[i].json(), await nowhere[i].json());
  }
  assert.deepEqual((await (await list()).json()).trips, [], "Bob's list doesn't show it");
  assert.equal((await rows("trips"))[0].name, "Lisbon");
  assert.deepEqual(await rows("trip_sources"), []);
  assert.deepEqual(await rows("place_ratings"), []);
});

test("a viewer can open the trip but not change, rate, add to or delete it", async () => {
  const trip = await aliceTrip();
  const place = await addPlace(trip.id);
  await mem.from("trip_members").insert({ trip_id: trip.id, uid: "bob", role: "viewer" });
  await signInAs(BOB);

  const opened = await open(trip.id);
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).trip.role, "viewer");
  for (const r of [await patch(trip.id, { name: "Mine now" }), await addVideos(trip.id, { links: [tiktok(1)] }), await rate(trip.id, place.id, { rating: "skip" }), await remove(trip.id)]) {
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "FORBIDDEN");
  }
});

test("an editor can change, add videos and rate, but only the owner deletes", async () => {
  const trip = await aliceTrip();
  const place = await addPlace(trip.id);
  await mem.from("trip_members").insert({ trip_id: trip.id, uid: "bob", role: "editor" });
  await signInAs(BOB);

  assert.equal((await patch(trip.id, { name: "Lisbon and Sintra" })).status, 200);
  assert.equal((await addVideos(trip.id, { links: [tiktok(1)] })).status, 200);
  assert.equal((await rate(trip.id, place.id, { rating: "maybe" })).status, 200);
  const del = await remove(trip.id);
  assert.deepEqual([del.status, (await del.json()).code], [403, "FORBIDDEN"]);
  assert.equal((await rows("trips")).length, 1);
});

// ---------------------------------------------------------------- what is accepted

test("bodies that aren't a JSON object are refused before anything is written", async () => {
  const trip = await aliceTrip();
  for (const raw of ["not json", "[1,2]", "null", "\"Lisbon\"", ""]) {
    const r = await call(tripsRoute.POST, { method: "POST", raw });
    assert.deepEqual([r.status, (await r.json()).code], [400, "BAD_REQUEST"], raw);
    const p = await call(tripRoute.PATCH, { method: "PATCH", raw, params: { id: trip.id } });
    assert.equal(p.status, 400, raw);
  }
  assert.equal((await rows("trips")).length, 1);
});

test("oversized bodies are refused with 413", async () => {
  const trip = await aliceTrip();
  const big = (await create({ name: "x".repeat(5000) }));
  assert.deepEqual([big.status, (await big.json()).code], [413, "TOO_LARGE"]);
  const links = await addVideos(trip.id, { links: "x".repeat(130 * 1024) });
  assert.equal(links.status, 413);
  // A batch of 30 long links fits.
  const many = Array.from({ length: rules.MAX_LINKS_PER_ADD }, (_, i) => `${tiktok(i)}?${"q".repeat(1800)}`);
  assert.equal((await addVideos(trip.id, { links: many })).status, 200);
});

test("the store's refusals map to clear statuses and codes", async () => {
  const trip = await aliceTrip();
  const place = await addPlace(trip.id);
  const cases = [
    [await create({ name: "" }), 400, "INVALID_NAME"],
    [await create({ name: "Lisbon", pace: "frantic" }), 400, "INVALID_PACE"],
    [await patch(trip.id, { dayCount: 99 }), 400, "INVALID_DAYS"],
    [await patch(trip.id, {}), 400, "BAD_REQUEST"],
    [await addVideos(trip.id, { links: [] }), 400, "NO_LINKS"],
    [await addVideos(trip.id, {}), 400, "NO_LINKS"],
    [await addVideos(trip.id, { links: Array.from({ length: 31 }, (_, i) => tiktok(i)) }), 400, "TOO_MANY_LINKS"],
    [await rate(trip.id, place.id, {}), 400, "BAD_REQUEST"],
    [await rate(trip.id, place.id, { rating: "love" }), 400, "BAD_REQUEST"],
    [await rate(trip.id, MISSING, { rating: "want" }), 404, "NOT_FOUND"],
  ];
  for (const [res, status, code] of cases) {
    const body = await res.json();
    assert.deepEqual([res.status, body.code], [status, code], JSON.stringify(body));
    assert.equal(typeof body.error, "string");
  }
});

test("account and trip limits answer 409 with a way forward", async () => {
  await signInAs(ALICE);
  for (let i = 0; i < rules.MAX_TRIPS_PER_ACCOUNT; i++) assert.equal((await store.createTrip("alice", { name: `Trip ${i}` })).ok, true);
  const res = await create({ name: "One more" });
  const body = await res.json();
  assert.deepEqual([res.status, body.code], [409, "TRIP_LIMIT"]);
  assert.match(body.error, /Delete one/);
});

// ---------------------------------------------------------------- the brake on writes

test("starting trips and adding videos share an hourly brake per account; reads and edits don't count", async () => {
  process.env.TRIPS_WRITES_PER_HOUR = "2";
  const trip = await aliceTrip();
  assert.equal((await addVideos(trip.id, { links: [tiktok(1)] })).status, 200);
  for (let i = 0; i < 3; i++) {
    assert.equal((await open(trip.id)).status, 200);
    assert.equal((await patch(trip.id, { name: `Lisbon ${i}` })).status, 200);
  }

  const third = await addVideos(trip.id, { links: [tiktok(2)] });
  assert.equal(third.status, 429);
  assert.equal((await third.json()).code, "RATE_LIMITED");
  assert.match(third.headers.get("retry-after"), /^\d+$/);
  assert.equal((await create({ name: "Porto" })).status, 429);
  assert.equal((await rows("trip_sources")).length, 1);

  await signInAs(BOB);
  assert.equal((await create({ name: "Bob's trip" })).status, 201, "the brake is per account");
});

test("if the brake can't be checked, the write is refused (503) and nothing is written", async () => {
  await signInAs(ALICE);
  db.failTransactions = true;
  const res = await create({ name: "Lisbon" });
  assert.deepEqual([res.status, (await res.json()).code], [503, "SAVE_FAILED"]);
  assert.deepEqual(await rows("trips"), []);
});

// ---------------------------------------------------------------- failures

test("database failures answer 503 with no detail", async () => {
  const trip = await aliceTrip();
  broken.set("trip_members", { code: "XX000", message: "connection to 10.0.0.5 refused for user service_role" });
  const quiet = console.error;
  console.error = () => {};
  try {
    const reads = [await list(), await open(trip.id)];
    for (const r of reads) {
      const body = await r.json();
      assert.deepEqual([r.status, body.code], [503, "TRIPS_UNAVAILABLE"]);
      assert.doesNotMatch(JSON.stringify(body), /10\.0\.0\.5|service_role|XX000/);
    }
    for (const r of [await create({ name: "Porto" }), await patch(trip.id, { name: "Porto" }), await remove(trip.id), await addVideos(trip.id, { links: [tiktok(1)] })]) {
      const body = await r.json();
      assert.deepEqual([r.status, body.code], [503, "SAVE_FAILED"]);
      assert.doesNotMatch(JSON.stringify(body), /10\.0\.0\.5|service_role|XX000/);
    }
  } finally {
    console.error = quiet;
  }
});

// ---------------------------------------------------------------- starting the background runner

test("adding videos starts one background run with just the new videos and no uid, email or link", async () => {
  const trip = await aliceTrip();
  await addVideos(trip.id, { links: [tiktok(1), "https://youtu.be/abc"] });
  await addVideos(trip.id, { links: [tiktok(1), tiktok(2)] });
  await addVideos(trip.id, { links: [tiktok(1)] });
  assert.equal(runs.length, 2, "nothing new, nothing started");
  assert.equal(runs[0].name, "importTripVideos");
  assert.deepEqual(runs[0].job.sources.map((s) => s.platform), ["tiktok", "youtube"]);
  assert.equal(runs[1].job.sources.length, 1);
  assert.doesNotMatch(JSON.stringify(runs), /alice|http/);
});

test("adding a failed video again retries it", async () => {
  const trip = await aliceTrip();
  const [source] = (await (await addVideos(trip.id, { links: [tiktok(1)] })).json()).added;
  await store.setImportStatus(trip.id, source.id, { status: "failed", errorCode: "LLM_REQUEST_FAILED" });
  const again = await (await addVideos(trip.id, { links: [tiktok(1)] })).json();
  assert.deepEqual([again.added.length, again.retried.map((s) => [s.id, s.status, s.errorCode])], [0, [[source.id, "queued", null]]]);
  assert.deepEqual(runs[1].job.sources, [{ id: source.id, platform: "tiktok" }]);
});

test("if the run can't be started the videos are marked failed, so adding them again retries", async () => {
  const trip = await aliceTrip();
  startFails = true;
  const quiet = console.error;
  console.error = () => {};
  let res;
  try {
    res = await addVideos(trip.id, { links: [tiktok(1)] });
  } finally {
    console.error = quiet;
  }
  assert.equal(res.status, 503);
  assert.doesNotMatch(await res.text(), /10\.0\.0\.5/);
  assert.deepEqual((await rows("trip_sources")).map((r) => [r.status, r.error_code]), [["failed", "INTERNAL_ERROR"]]);
  startFails = false;
  assert.equal((await (await addVideos(trip.id, { links: [tiktok(1)] })).json()).retried.length, 1);
});

test("viewers and strangers start nothing", async () => {
  const trip = await aliceTrip();
  await signInAs(BOB);
  assert.equal((await addVideos(trip.id, { links: [tiktok(1)] })).status, 404);
  await mem.from("trip_members").insert({ trip_id: trip.id, uid: "bob", role: "viewer" });
  assert.equal((await addVideos(trip.id, { links: [tiktok(1)] })).status, 403);
  assert.equal(runs.length, 0);
});

// ---------------------------------------------------------------- planning with friends

const trip_ = async (id) => (await (await open(id)).json()).trip;

/** Alice's trip with one place, her invite link on, and Bob joined through it. */
async function sharedTrip() {
  const trip = await aliceTrip();
  const place = await addPlace(trip.id);
  const { token } = await (await inviteOn(trip.id)).json();
  await signInAs(BOB);
  const joined = await join(token);
  assert.deepEqual([joined.status, await joined.json()], [200, { tripId: trip.id, joined: true }]);
  return { trip, place, token };
}

test("a friend joins by link as an editor, and both see each other's votes and names but no uid or email", async () => {
  const { trip, place } = await sharedTrip();
  db.docs.set("users/alice", { ...db.docs.get("users/alice"), displayName: "Ana" });
  assert.equal((await rate(trip.id, place.id, { rating: "skip" })).status, 200);
  await signInAs(ALICE);
  await rate(trip.id, place.id, { rating: "want" });

  await signInAs(BOB);
  const seen = await trip_(trip.id);
  assert.deepEqual(seen.members.map((m) => [m.name, m.role, m.you]), [["Ana", "owner", false], [null, "editor", true]]);
  const [ana, bob] = seen.members.map((m) => m.key);
  assert.deepEqual(seen.votes, { [place.id]: { [ana]: "want", [bob]: "skip" } });
  assert.deepEqual(seen.myRatings, { [place.id]: "skip" });
  assert.doesNotMatch(JSON.stringify(seen), /alice|bob|example\.com/);
  assert.deepEqual((await (await list()).json()).trips.map((t) => [t.id, t.role]), [[trip.id, "editor"]]);
  assert.equal(metric("trip_joined"), 1);
});

test("a person's key differs between trips, so it can't be used to follow them", async () => {
  const a = await aliceTrip();
  const b = await aliceTrip({ name: "Porto" });
  assert.notEqual((await trip_(a.id)).members[0].key, (await trip_(b.id)).members[0].key);
});

test("the trip opens without names when the accounts store is down", async () => {
  const { trip } = await sharedTrip();
  const view = require(path.join(out, "lib/trips/view.js"));
  db.failGets = true;
  assert.deepEqual((await view.openTrip("bob", trip.id)).members.map((m) => m.name), [null, null]);
});

test("joining twice changes nothing, and the owner keeps their role when opening their own link", async () => {
  const { trip, token } = await sharedTrip();
  assert.deepEqual(await (await join(token)).json(), { tripId: trip.id, joined: false });
  await signInAs(ALICE);
  assert.deepEqual(await (await join(token)).json(), { tripId: trip.id, joined: false });
  assert.deepEqual((await rows("trip_members")).map((m) => [m.uid, m.role]).sort(), [["alice", "owner"], ["bob", "editor"]]);
});

test("only the owner sees, creates or turns off the invite link", async () => {
  const { trip, token } = await sharedTrip();
  for (const r of [await getInvite(trip.id), await inviteOn(trip.id), await inviteOff(trip.id)]) {
    assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), new RegExp(token));
  }
  await signInAs(ALICE);
  assert.deepEqual(await (await getInvite(trip.id)).json(), { token });
  assert.deepEqual(await (await inviteOn(trip.id)).json(), { token }, "turning it on again keeps the same link");
});

test("a link that was turned off never works again, and answers like one that never existed", async () => {
  const { trip, token } = await sharedTrip();
  await signInAs(ALICE);
  assert.equal((await inviteOff(trip.id)).status, 200);
  assert.deepEqual(await (await getInvite(trip.id)).json(), { token: null });
  const { token: next } = await (await inviteOn(trip.id)).json();
  assert.notEqual(next, token);

  await signInAs({ uid: "carol", email: "carol@example.com", provider: "google.com" });
  const old = await join(token);
  const never = await join("z".repeat(22));
  assert.deepEqual([old.status, never.status], [404, 404]);
  assert.deepEqual(await old.json(), await never.json());
  for (const bad of ["", "nonsense", 5, null, undefined]) assert.equal((await join(bad)).status, 404);
  assert.equal((await rows("trip_members")).length, 2);
  assert.equal(await store.previewInvite(token), null);
  assert.deepEqual(await store.previewInvite(next), { name: "Lisbon", destination: null, members: 2 });
});

test("a full trip turns people away", async () => {
  const trip = await aliceTrip();
  const { token } = await (await inviteOn(trip.id)).json();
  for (let i = 1; i < rules.MAX_MEMBERS_PER_TRIP; i++) assert.equal((await store.joinTrip(`friend${i}`, token)).ok, true);
  await signInAs(BOB);
  const res = await join(token);
  assert.deepEqual([res.status, (await res.json()).code], [409, "TRIP_FULL"]);
  assert.equal((await rows("trip_members")).length, rules.MAX_MEMBERS_PER_TRIP);
});

test("removing someone takes their votes and turns the link off, so they can't walk back in", async () => {
  const { trip, place, token } = await sharedTrip();
  await rate(trip.id, place.id, { rating: "want" });
  await signInAs(ALICE);
  const bob = (await trip_(trip.id)).members.find((m) => !m.you).key;
  assert.equal((await kick(trip.id, bob)).status, 200);
  assert.deepEqual(await rows("place_ratings"), []);
  assert.equal((await kick(trip.id, bob)).status, 404);

  await signInAs(BOB);
  assert.equal((await open(trip.id)).status, 404);
  assert.equal((await join(token)).status, 404);
});

test("a member can leave but not remove others; the owner can't leave", async () => {
  const { trip, token } = await sharedTrip();
  const alice = (await trip_(trip.id)).members.find((m) => !m.you).key;
  assert.equal((await kick(trip.id, alice)).status, 403);
  assert.equal((await kick(trip.id, "me")).status, 200);
  assert.equal((await open(trip.id)).status, 404);

  await signInAs(ALICE);
  for (const key of ["me", alice]) assert.deepEqual([(await kick(trip.id, key)).status, (await rows("trips")).length], [400, 1]);
  assert.deepEqual((await rows("trip_invites")).map((i) => i.token), [token], "someone leaving keeps the link on");
});

test("deleting the trip or the owner's account ends its link", async () => {
  const { trip, token } = await sharedTrip();
  await signInAs(ALICE);
  await remove(trip.id);
  assert.deepEqual(await rows("trip_invites"), []);
  const second = await aliceTrip();
  await inviteOn(second.id);
  await store.deleteAccountTrips("alice");
  assert.deepEqual(await rows("trip_invites"), []);
  assert.equal(await store.previewInvite(token), null);
});

test("every vote is counted past the database's 1000-row answers", async () => {
  const trip = await aliceTrip();
  const { token } = await (await inviteOn(trip.id)).json();
  await store.joinTrip("bob", token);
  const places = Array.from({ length: 600 }, (_, i) => ({ trip_id: trip.id, name: `Place ${i}` }));
  const { data } = await mem.from("trip_places").insert(places).select();
  await mem.from("place_ratings").insert(
    data.flatMap((p) => ["alice", "bob"].map((uid) => ({ trip_id: trip.id, place_id: p.id, uid, rating: "want" })))
  );
  const { ratings } = await store.getTripPeople("alice", trip.id);
  assert.equal(new Set(ratings.map((r) => `${r.placeId}:${r.uid}`)).size, 1200);
  assert.equal(await store.getTripPeople("carol", trip.id), null);
});
