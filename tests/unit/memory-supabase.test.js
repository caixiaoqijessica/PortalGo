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
