// The in-memory Supabase query engine (lib/demo/memory-supabase.ts) that demo mode runs on.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { MemorySupabase, riceScore } = require(path.join(require("../helpers/paths").OUT, "lib/demo/memory-supabase.js"));

function fresh() {
  const db = new MemorySupabase();
  db.load("generation_runs", [
    { id: "r1", created_at: "2026-12-01T10:00:00.000Z", status: "success", mode: "live", platform: "tiktok", total_ms: 30000 },
    { id: "r2", created_at: "2026-12-01T11:00:00.000Z", status: "failed", mode: "live", platform: "instagram", total_ms: 9000 },
    { id: "r3", created_at: "2026-12-01T12:00:00.000Z", status: "success", mode: "mock", platform: "tiktok", total_ms: 700 },
    { id: "r4", created_at: "2026-12-01T13:00:00.000Z", status: "degraded", mode: "live", platform: "youtube", total_ms: null },
  ]);
  return db;
}
const ids = (res) => res.data.map((r) => r.id);

test("select returns every row, as clones (editing a result never edits the store)", async () => {
  const db = fresh();
  const res = await db.from("generation_runs").select("*");
  assert.equal(res.error, null); assert.equal(res.data.length, 4);
  res.data[0].status = "tampered";
  assert.equal((await db.from("generation_runs").select("status").eq("id", "r1")).data[0].status, "success");
});

test("projection keeps only the named columns", async () => {
  const res = await fresh().from("generation_runs").select("id, status").eq("id", "r1");
  assert.deepEqual(res.data, [{ id: "r1", status: "success" }]);
});

test("filters: eq, neq, in, is, gt/gte/lt/lte (numbers numerically, ISO times lexically), chained with AND", async () => {
  const q = (build) => build(fresh().from("generation_runs").select("id"));
  assert.deepEqual(ids(await q((b) => b.eq("mode", "live"))), ["r1", "r2", "r4"]);
  assert.deepEqual(ids(await q((b) => b.neq("status", "success"))), ["r2", "r4"]);
  assert.deepEqual(ids(await q((b) => b.in("platform", ["tiktok", "youtube"]))), ["r1", "r3", "r4"]);
  assert.deepEqual(ids(await q((b) => b.is("total_ms", null))), ["r4"]);
  assert.deepEqual(ids(await q((b) => b.gte("created_at", "2026-12-01T11:00:00.000Z").lte("created_at", "2026-12-01T12:00:00.000Z"))), ["r2", "r3"]);
  assert.deepEqual(ids(await q((b) => b.gt("total_ms", 9000))), ["r1"], "9000 is not > 9000, and a null never matches");
  assert.deepEqual(ids(await q((b) => b.lt("total_ms", 9000))), ["r3"]);
  assert.deepEqual(ids(await q((b) => b.eq("mode", "live").eq("status", "failed"))), ["r2"]);
});

test("order (asc/desc, nulls last) and limit", async () => {
  const db = fresh();
  assert.deepEqual(ids(await db.from("generation_runs").select("id").order("created_at", { ascending: false })), ["r4", "r3", "r2", "r1"]);
  assert.deepEqual(ids(await db.from("generation_runs").select("id").order("total_ms")), ["r3", "r2", "r1", "r4"], "numbers sort numerically; null last");
  assert.deepEqual(ids(await db.from("generation_runs").select("id").order("created_at", { ascending: false }).limit(2)), ["r4", "r3"]);
  assert.deepEqual(ids(await db.from("generation_runs").select("id").limit(0)), []);
});

test("count: head-only returns just the number; with data returns both; counts BEFORE the limit", async () => {
  const db = fresh();
  const head = await db.from("generation_runs").select("id", { count: "exact", head: true }).eq("mode", "live");
  assert.deepEqual([head.data, head.count, head.error], [null, 3, null]);
  const both = await db.from("generation_runs").select("id", { count: "exact" }).limit(1);
  assert.deepEqual([both.data.length, both.count], [1, 4]);
});

test("single and maybeSingle follow PostgREST: exactly one, or an error / null", async () => {
  const db = fresh();
  assert.deepEqual((await db.from("generation_runs").select("id").eq("id", "r2").single()).data, { id: "r2" });
  const many = await db.from("generation_runs").select("id").single();
  assert.equal(many.data, null); assert.equal(many.error.code, "PGRST116");
  assert.equal((await db.from("generation_runs").select("id").eq("id", "nope").single()).error.code, "PGRST116");
  const maybe = await db.from("generation_runs").select("id").eq("id", "nope").maybeSingle();
  assert.deepEqual([maybe.data, maybe.error], [null, null]);
});

test("insert fills defaults (uuid, created_at, status, reasons) and rejects a duplicate primary key", async () => {
  const db = new MemorySupabase();
  const res = await db.from("feedback_events").insert({ type: "rating", visitor_hash: "v", rating: "up" }).select();
  const row = res.data[0];
  assert.match(row.id, /^[0-9a-f-]{36}$/); assert.ok(row.created_at);
  assert.deepEqual([row.status, row.reasons, row.theme, row.backlog_id], ["new", [], null, null]);
  const dup = await db.from("feedback_events").insert({ id: row.id, type: "rating", visitor_hash: "v" });
  assert.equal(dup.error.code, "23505");
  assert.equal((await db.from("feedback_events").select("id")).data.length, 1, "the duplicate wasn't stored");
});

test("insert accepts an array and keeps explicit values", async () => {
  const db = new MemorySupabase();
  await db.from("feedback_events").insert([{ id: "a", type: "suggestion", visitor_hash: "v", status: "triaged" }, { id: "b", type: "suggestion", visitor_hash: "v" }]);
  assert.deepEqual((await db.from("feedback_events").select("id,status").order("id")).data, [{ id: "a", status: "triaged" }, { id: "b", status: "new" }]);
});

test("update changes only the matching rows and returns them; with no match it changes nothing", async () => {
  const db = fresh();
  const res = await db.from("generation_runs").update({ status: "success" }).eq("id", "r2").select("id,status");
  assert.deepEqual(res.data, [{ id: "r2", status: "success" }]);
  assert.equal((await db.from("generation_runs").select("id").eq("status", "failed")).data.length, 0);
  await db.from("generation_runs").update({ status: "x" }).eq("id", "nope");
  assert.equal((await db.from("generation_runs").select("id").eq("status", "x")).data.length, 0);
});

test("upsert inserts a new row and merges into an existing one by primary key", async () => {
  const db = new MemorySupabase();
  await db.from("itineraries").upsert({ id: "i1", payload: { a: 1 } });
  await db.from("itineraries").upsert({ id: "i1", payload: { a: 2 } });
  await db.from("itineraries").upsert({ id: "i2", payload: { b: 1 } });
  const all = (await db.from("itineraries").select("id,payload").order("id")).data;
  assert.deepEqual(all, [{ id: "i1", payload: { a: 2 } }, { id: "i2", payload: { b: 1 } }]);
  assert.ok((await db.from("itineraries").select("created_at").eq("id", "i1").single()).data.created_at, "defaults applied once");
});

test("delete removes matching rows only", async () => {
  const db = fresh();
  await db.from("generation_runs").delete().eq("mode", "mock");
  assert.deepEqual(ids(await db.from("generation_runs").select("id")), ["r1", "r2", "r4"]);
});

test("unknown tables fail the way Postgres does, not silently", async () => {
  const res = await new MemorySupabase().from("nope").select("*");
  assert.equal(res.data, null); assert.equal(res.error.code, "42P01"); assert.match(res.error.message, /does not exist/);
});

test("the database-generated RICE score is reproduced on insert and recomputed on update", async () => {
  const db = new MemorySupabase();
  await db.from("backlog_items").insert({ id: "b1", title: "Opening hours", reach: 400, impact: 1, confidence: 0.8, effort: 1 });
  await db.from("backlog_items").insert({ id: "b2", title: "Apple Maps", reach: 250, impact: 2, confidence: 0.5, effort: 3 });
  const rows = (await db.from("backlog_items").select("id,rice_score,status").order("rice_score", { ascending: false })).data;
  assert.deepEqual(rows, [{ id: "b1", rice_score: 320, status: "idea" }, { id: "b2", rice_score: 83.33, status: "idea" }]);
  await db.from("backlog_items").update({ effort: 5 }).eq("id", "b1");
  assert.equal((await db.from("backlog_items").select("rice_score").eq("id", "b1").single()).data.rice_score, 64);
  assert.equal(riceScore({ reach: 1, impact: 1, confidence: 1, effort: 0 }), null, "no divide by zero");
  assert.equal(riceScore({ reach: "x" }), null);
});

test("it is awaitable like supabase-js (then works, results are plain objects)", async () => {
  const builder = fresh().from("generation_runs").select("id").limit(1);
  const viaThen = await new Promise((resolve) => builder.then(resolve));
  assert.deepEqual(Object.keys(viaThen).sort(), ["count", "data", "error"]);
});

test("clear empties every table", async () => {
  const db = fresh(); db.clear();
  assert.deepEqual((await db.from("generation_runs").select("id")).data, []);
});

// ----- Keys, unique constraints, foreign keys and cascades (the trips tables) -----

const TRIP = "11111111-1111-4111-8111-111111111111";
const OTHER_TRIP = "22222222-2222-4222-8222-222222222222";
async function tripDb() {
  const db = new MemorySupabase();
  await db.from("trips").insert([
    { id: TRIP, owner_uid: "alice", name: "Lisbon" },
    { id: OTHER_TRIP, owner_uid: "bob", name: "Porto" },
  ]);
  await db.from("trip_members").insert([
    { trip_id: TRIP, uid: "alice", role: "owner" },
    { trip_id: TRIP, uid: "carol", role: "editor" },
    { trip_id: OTHER_TRIP, uid: "bob", role: "owner" },
  ]);
  return db;
}

test("composite primary key: the same (trip, uid) twice is refused; the same uid on another trip is fine", async () => {
  const db = await tripDb();
  assert.equal((await db.from("trip_members").insert({ trip_id: TRIP, uid: "carol", role: "viewer" })).error.code, "23505");
  assert.equal((await db.from("trip_members").insert({ trip_id: OTHER_TRIP, uid: "carol", role: "viewer" })).error, null);
});

test("partial unique index: one owner per trip, any number of editors", async () => {
  const db = await tripDb();
  const second = await db.from("trip_members").insert({ trip_id: TRIP, uid: "dan", role: "owner" });
  assert.equal(second.error.code, "23505"); assert.match(second.error.message, /one_owner/);
  assert.equal((await db.from("trip_members").insert({ trip_id: TRIP, uid: "dan", role: "editor" })).error, null);
  const promote = await db.from("trip_members").update({ role: "owner" }).eq("trip_id", TRIP).eq("uid", "dan");
  assert.equal(promote.error.code, "23505", "an update can't make a second owner either");
  assert.equal((await db.from("trip_members").select("role").eq("uid", "dan").single()).data.role, "editor", "the failed update changed nothing");
});

test("unique (trip, video): nulls never collide, so places without a Google id can repeat", async () => {
  const db = await tripDb();
  await db.from("trip_places").insert({ trip_id: TRIP, name: "A", google_place_id: "g1" });
  assert.equal((await db.from("trip_places").insert({ trip_id: TRIP, name: "A again", google_place_id: "g1" })).error.code, "23505");
  assert.equal((await db.from("trip_places").insert({ trip_id: OTHER_TRIP, name: "A", google_place_id: "g1" })).error, null, "another trip may have it");
  await db.from("trip_places").insert({ trip_id: TRIP, name: "B" });
  assert.equal((await db.from("trip_places").insert({ trip_id: TRIP, name: "C" })).error, null);
});

test("foreign keys: a row must point at an existing parent (23503); a composite key must match as a whole", async () => {
  const db = await tripDb();
  const orphan = await db.from("trip_sources").insert({ trip_id: "33333333-3333-4333-8333-333333333333", url: "u", video_key: "k", platform: "tiktok" });
  assert.equal(orphan.error.code, "23503");
  const place = (await db.from("trip_places").insert({ trip_id: TRIP, name: "A" }).select().single()).data;
  const wrongTrip = await db.from("place_ratings").insert({ trip_id: OTHER_TRIP, place_id: place.id, uid: "bob", rating: "want" });
  assert.equal(wrongTrip.error.code, "23503", "a place from another trip can't be rated through this one");
  const notMember = await db.from("place_ratings").insert({ trip_id: TRIP, place_id: place.id, uid: "bob", rating: "want" });
  assert.equal(notMember.error.code, "23503", "only members rate");
  assert.equal((await db.from("place_ratings").insert({ trip_id: TRIP, place_id: place.id, uid: "carol", rating: "want" })).error, null);
});

test("on delete cascade: deleting a trip deletes everything under it, and nothing of other trips", async () => {
  const db = await tripDb();
  const place = (await db.from("trip_places").insert({ trip_id: TRIP, name: "A" }).select().single()).data;
  await db.from("place_ratings").insert({ trip_id: TRIP, place_id: place.id, uid: "carol", rating: "want" });
  await db.from("trip_sources").insert([{ trip_id: TRIP, url: "u", video_key: "k", platform: "tiktok" }, { trip_id: OTHER_TRIP, url: "u", video_key: "k", platform: "tiktok" }]);
  await db.from("trip_itineraries").insert({ trip_id: TRIP, version: 1 });
  await db.from("trips").delete().eq("id", TRIP);
  for (const table of ["trip_members", "trip_sources", "trip_places", "place_ratings", "trip_itineraries"]) {
    const left = (await db.from(table).select("*")).data;
    assert.ok(left.every((r) => r.trip_id === OTHER_TRIP), `${table} kept only the other trip's rows`);
  }
  assert.equal((await db.from("trip_sources").select("*")).data.length, 1);
});

test("removing a member cascades to their ratings only", async () => {
  const db = await tripDb();
  const place = (await db.from("trip_places").insert({ trip_id: TRIP, name: "A" }).select().single()).data;
  await db.from("place_ratings").insert([{ trip_id: TRIP, place_id: place.id, uid: "carol", rating: "want" }, { trip_id: TRIP, place_id: place.id, uid: "alice", rating: "skip" }]);
  await db.from("trip_members").delete().eq("trip_id", TRIP).eq("uid", "carol");
  assert.deepEqual((await db.from("place_ratings").select("uid")).data, [{ uid: "alice" }]);
});

test("upsert onConflict merges on a unique key; ignoreDuplicates skips existing rows and returns only new ones", async () => {
  const db = await tripDb();
  const place = (await db.from("trip_places").insert({ trip_id: TRIP, name: "A" }).select().single()).data;
  await db.from("place_ratings").upsert({ trip_id: TRIP, place_id: place.id, uid: "carol", rating: "want" }, { onConflict: "place_id,uid" });
  await db.from("place_ratings").upsert({ trip_id: TRIP, place_id: place.id, uid: "carol", rating: "skip" }, { onConflict: "place_id,uid" });
  assert.deepEqual((await db.from("place_ratings").select("rating")).data, [{ rating: "skip" }]);

  await db.from("trip_sources").insert({ trip_id: TRIP, url: "u1", video_key: "k1", platform: "tiktok", status: "done" });
  const res = await db.from("trip_sources").upsert(
    [{ trip_id: TRIP, url: "u1-again", video_key: "k1", platform: "tiktok" }, { trip_id: TRIP, url: "u2", video_key: "k2", platform: "youtube" }],
    { onConflict: "trip_id,video_key", ignoreDuplicates: true }
  ).select();
  assert.deepEqual(res.data.map((r) => r.video_key), ["k2"], "only the new row comes back");
  const k1 = (await db.from("trip_sources").select("url,status").eq("video_key", "k1").single()).data;
  assert.deepEqual(k1, { url: "u1", status: "done" }, "the existing row is untouched");
});

test("upsert on columns that are no unique key fails like Postgres (42P10)", async () => {
  const db = await tripDb();
  const res = await db.from("trip_sources").upsert({ trip_id: TRIP, url: "u", video_key: "k", platform: "tiktok" }, { onConflict: "url" });
  assert.equal(res.error.code, "42P10");
});

test("a request is all or nothing: one bad row in a batch stores none of it", async () => {
  const db = await tripDb();
  const res = await db.from("trip_sources").insert([
    { trip_id: TRIP, url: "u1", video_key: "k1", platform: "tiktok" },
    { trip_id: TRIP, url: "u1", video_key: "k1", platform: "tiktok" },
  ]);
  assert.equal(res.error.code, "23505");
  assert.deepEqual((await db.from("trip_sources").select("*")).data, []);
});

test("an upsert merges only the columns it sends; defaults are not re-applied to an existing row", async () => {
  const db = new MemorySupabase();
  await db.from("itineraries").upsert({ id: "i1", created_at: "2026-01-01T00:00:00.000Z", payload: { a: 1 } });
  await db.from("itineraries").upsert({ id: "i1", payload: { a: 2 } });
  assert.equal((await db.from("itineraries").select("created_at").eq("id", "i1").single()).data.created_at, "2026-01-01T00:00:00.000Z");
});

test("stored rows are copies: changing the object that was inserted changes nothing", async () => {
  const db = await tripDb();
  const details = { category: "cafe" };
  await db.from("trip_places").insert({ trip_id: TRIP, name: "A", details });
  details.category = "tampered";
  assert.deepEqual((await db.from("trip_places").select("details").single()).data.details, { category: "cafe" });
});

test("uuid columns refuse what isn't a uuid (22P02), in filters and in writes, like Postgres", async () => {
  const db = await tripDb();
  const filtered = await db.from("trip_members").select("role").eq("trip_id", "not-a-uuid");
  assert.deepEqual([filtered.data, filtered.error.code], [null, "22P02"]);
  assert.equal((await db.from("trips").select("id").in("id", [TRIP, "1"])).error.code, "22P02");
  assert.equal((await db.from("trips").insert({ id: "abc", owner_uid: "x", name: "x" })).error.code, "22P02");
  assert.equal((await db.from("trip_members").select("role").eq("uid", "not-a-uuid")).error, null, "text columns take any text");
  assert.equal((await db.from("generation_runs").select("id").eq("id", "r1")).error, null, "older tables keep their test ids");
});
