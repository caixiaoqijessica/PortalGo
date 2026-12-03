// The whole demo, end to end, through the REAL route handlers and server actions, with NO mocked
// databases: demo mode brings its own in-memory Firestore and Supabase, seeded with synthetic data.
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;
const { installMocks, Redirect } = require("../helpers/mocks");

const jar = new Map();
const cookieStore = {
  get: (n) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
  set: (n, v) => jar.set(n, v),
  delete: (o) => jar.delete(typeof o === "string" ? o : o.name),
};
const afterTasks = [];
installMocks({ cookieStore, afterTasks }); // framework only: no firebase, no supabase

const REAL = ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "ZHIPU_API_KEY", "GOOGLE_PLACES_API_KEY", "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY", "ADMIN_TOKEN", "ADMIN_USERS", "GENERATION_ENABLED"];
for (const k of REAL) delete process.env[k];
process.env.DEMO_MODE = "true";
process.env.RUN_LOG_HASH_SALT = "demo-test-salt";
process.env.DAILY_RUNS_PER_USER = "1000"; process.env.HOURLY_RUNS_PER_IP = "100000";

const lib = (p) => require(path.join(out, "lib", p));
const route = (p) => require(path.join(out, "app/api", p, "route.js"));
const actions = require(path.join(out, "app/admin/actions.js"));
const auth = lib("admin-auth.js");
const { getFirestoreDb, isFirebaseConfigured } = lib("firebase-admin.js");
const { getSupabaseAdmin, isSupabaseAdminConfigured } = lib("supabase/admin.js");
const { getDemoStores, resetDemoData } = lib("demo/store.js");
const { MemoryFirestore } = lib("demo/memory-firestore.js");
const { listRuns, listActivityRows, listCostRates } = lib("observability/run-store.js");
const F = lib("feedback/store.js");
const { loadAlertStatus } = lib("observability/alert-check.js");
const { FirestoreFlagStore } = lib("guardrails/firestore-stores.js");
const { planUndo } = lib("guardrails/undo.js");
const { getGenerationState, resetFlagCache } = lib("guardrails/flags.js");
const { readMetricTotal } = lib("metrics/counters.js");
const { countProWaitlist } = lib("firebase-admin.js");

const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const post = (r, body, ip = "9.9.9.9") => r.POST(new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }));
async function run(fn, ...args) { try { await fn(...args); return { redirect: null }; } catch (e) { if (e instanceof Redirect) return { redirect: e.url }; throw e; } }
const flush = async () => { await Promise.all(afterTasks.splice(0).map((t) => t())); };
const ndjson = async (res) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
const token = { alice: "demo-owner-token-0001", bob: "demo-operator-token-0002", carol: "demo-viewer-token-0003" };
const signIn = (name) => jar.set(auth.ADMIN_COOKIE, auth.adminSessionValue(name));
const runCount = async () => (await getSupabaseAdmin().from("generation_runs").select("id", { count: "exact", head: true })).count;
const DEMO_LINK = "https://www.tiktok.com/@traveltokyo/video/7123456789012345678";

test("it comes up with NO configuration: both backends are 'configured' (in memory), and health says demo", async () => {
  assert.equal(isFirebaseConfigured(), true); assert.equal(isSupabaseAdminConfigured(), true);
  assert.ok(getFirestoreDb() instanceof MemoryFirestore, "the app is talking to the in-memory store");
  assert.equal(getFirestoreDb(), getDemoStores().db, "one shared store");
  const health = await route("health").GET(new Request("http://localhost/api/health"));
  const body = await health.json();
  assert.deepEqual([health.status, body.status, body.mode], [200, "ok", "demo"]);
  assert.deepEqual(await (await route("demo/status").GET()).json(), { demo: true, conflict: null });
});

test("it is seeded and ready: the data the console reads is there", async () => {
  assert.ok((await runCount()) >= 400);
  const runs = await listRuns({ sinceDays: 7, mode: "live", limit: 500 });
  assert.equal(runs.error, undefined); assert.ok(runs.rows.length >= 100);
  assert.ok((await listActivityRows(28)).rows.length >= 400);
  const { rates } = await listCostRates(); assert.ok(rates.zhipu_chat > 0 && rates.google_geocode > 0, "illustrative prices are filled in");
  const backlog = await F.listBacklog(); assert.equal(backlog.items.length, 8); assert.ok(backlog.items[0].rice_score >= backlog.items[7].rice_score, "ranked by RICE");
  assert.ok((await F.listFeedback({ sinceDays: 30, limit: 500 })).rows.length > 100);
  assert.ok((await F.listSurveyRows(90)).rows.length >= 150);
  assert.ok((await F.listQualitySignals(14)).rows.length > 50);
  assert.ok((await readMetricTotal("list_remote_open", 28)) > 10);
  assert.equal(await countProWaitlist(), 11);
  assert.ok((await F.countFeedbackByTheme("accounts", 90)).count >= 1);
});

test("a visitor leaves an email: it is stored (in memory) with where it was captured", async () => {
  const res = await post(route("leads"), { email: "Interviewer@Example.com", source: "gate_before" });
  assert.equal(res.status, 200); assert.deepEqual(await res.json(), { ok: true });
  const id = createHash("sha256").update("interviewer@example.com").digest("hex");
  const lead = getFirestoreDb().docs.get(`leads/${id}`);
  assert.deepEqual([lead.email, lead.source], ["interviewer@example.com", "gate_before"]);
});

test("the Tokyo demo link: streams a labelled sample list, free (no quota), and is logged as a demo run", async () => {
  const before = await runCount(); const usedBefore = [...getFirestoreDb().docs.keys()].filter((k) => k.startsWith("usage_counters/user_")).length;
  const res = await post(route("generate"), { videoUrl: DEMO_LINK, email: "interviewer@example.com" });
  const lines = await ndjson(res); await flush();
  assert.deepEqual(lines.map((l) => l.type).filter((t) => t !== "progress"), ["started", "complete"]);
  const list = lines.find((l) => l.type === "complete").itinerary;
  assert.equal(list.isDemo, true); assert.ok(list.places.length >= 5 && list.places.every((p) => typeof p.lat === "number"), "places come with map coordinates");
  assert.equal(await runCount(), before + 1);
  const row = (await listRuns({ sinceDays: 1, mode: "mock", limit: 5 })).rows[0];
  assert.deepEqual([row.mode, row.status], ["mock", "success"]);
  assert.equal([...getFirestoreDb().docs.keys()].filter((k) => k.startsWith("usage_counters/user_")).length, usedBefore, "a sample link uses no quota");
});

test("a pasted REAL link, with no AI key, gets a labelled sample list instead of an error", async () => {
  const res = await post(route("generate"), { videoUrl: "https://www.youtube.com/shorts/aRealLookingLink1", email: "interviewer@example.com" }, "9.9.9.8");
  const lines = await ndjson(res); await flush();
  assert.equal(lines.at(-1).type, "complete"); assert.equal(lines.at(-1).itinerary.isDemo, true);
});

test("feedback works on sample results in demo mode, and lands in the triage queue", async () => {
  const itineraryId = randomUUID(); const visitorId = randomUUID();
  const rating = await post(route("feedback"), { type: "rating", itineraryId, rating: "down", reasons: ["wrong_places"], visitorId });
  const wrong = await post(route("feedback"), { type: "wrong_place", itineraryId, placeName: "Blue Door Bar", reason: "not_a_place", visitorId });
  assert.deepEqual([rating.status, wrong.status], [200, 200]);
  const rows = (await F.listFeedback({ sinceDays: 1, limit: 500 })).rows.filter((r) => r.itinerary_id === itineraryId);
  assert.deepEqual(rows.map((r) => r.type).sort(), ["rating", "wrong_place"]);
  assert.ok(rows.every((r) => r.status === "new"), "new items start un-triaged");
});

test("sign in with the published demo accounts; a wrong token is refused", async () => {
  for (const [name, t] of Object.entries(token)) {
    jar.clear(); assert.equal((await run(actions.loginAction, form({ token: t }))).redirect, "/admin/runs", name);
    assert.match(jar.get(auth.ADMIN_COOKIE), new RegExp(`^${name}\\.`));
  }
  jar.clear(); assert.equal((await run(actions.loginAction, form({ token: "not-a-demo-token-at-all" }))).redirect, "/admin/runs?error=1"); assert.equal(jar.size, 0);
});

test("the console is live: pause with a reason, see it, undo it. Undo is offered only where it should be", async () => {
  resetDemoData(); resetFlagCache(); signIn("bob");
  const store = new FirestoreFlagStore();
  const audit0 = await store.recentAudit(8);
  const current = async () => ({ generation: await store.readGenerationFlag(), experiments: await new (lib("guardrails/firestore-stores.js").FirestoreExperimentStore)().read() });
  assert.equal(planUndo("demo-a5", audit0, await current()).ok, true, "seeded latest change is undoable");
  assert.equal(planUndo("demo-a4", audit0, await current()).ok, false, "an older one isn't");

  assert.equal((await run(actions.setGenerationAction, form({ enable: "false", confirm: "on", note: "Showing the pause", duration: "15m" }))).redirect, "/admin/runs");
  assert.equal((await getGenerationState(store, { generationEnabledByEnv: true })).enabled, false);
  const entry = (await store.recentAudit(1))[0];
  assert.deepEqual([entry.actor, entry.note, entry.target], ["bob", "Showing the pause", "generation"]);
  assert.equal((await run(actions.undoChangeAction, form({ id: entry.id, returnTo: "/admin/runs" }))).redirect, "/admin/runs?controls=undone");
  assert.equal((await getGenerationState(store, { generationEnabledByEnv: true })).enabled, true);
});

test("the viewer account is read-only for real", async () => {
  signIn("carol");
  assert.equal((await run(actions.setGenerationAction, form({ enable: "false", confirm: "on", note: "should not work" }))).redirect, "/admin/runs?controls=forbidden");
  const before = await runCount();
  await run(actions.demoToolAction, form({ tool: "incident" }));
  assert.equal(await runCount(), before, "a viewer can't use the demo tools either");
});

test("DEMO TOOLS: replay the incident (the banner fires), then reset (it clears and the history is restored)", async () => {
  resetDemoData(); signIn("bob");
  const quiet = await loadAlertStatus();
  assert.deepEqual(quiet.alerts, [], "opens on all-clear");
  const before = await runCount();

  assert.equal((await run(actions.demoToolAction, form({ tool: "incident" }))).redirect, "/admin/runs?demo=incident");
  assert.equal(await runCount(), before + 14);
  const loud = await loadAlertStatus();
  assert.deepEqual(loud.alerts.map((a) => [a.key, a.severity]), [["config_regression", "warning"]]);
  const denied = (await listRuns({ sinceDays: 1, mode: "live", limit: 500 })).rows.filter((r) => r.issues.some((i) => i.code === "GEOCODE_DENIED"));
  assert.equal(denied.length, 14, "the runs table has the evidence, each with a reference");

  assert.equal((await run(actions.demoToolAction, form({ tool: "reset" }))).redirect, "/admin/runs?demo=reset");
  assert.deepEqual((await loadAlertStatus()).alerts, []);
  assert.equal((await new FirestoreFlagStore().recentAudit(20)).length, 5, "the seeded history is back");
  assert.equal((await run(actions.demoToolAction, form({ tool: "nonsense" }))).redirect, "/admin/runs?demo=none");
});

// ---------- the safety rules ----------

test("SAFETY: without DEMO_MODE nothing is faked: backends read as unconfigured and the tools do nothing", async () => {
  delete process.env.DEMO_MODE; signIn("bob");
  try {
    assert.equal(isFirebaseConfigured(), false); assert.equal(isSupabaseAdminConfigured(), false); assert.equal(getSupabaseAdmin(), null);
    assert.deepEqual(await (await route("demo/status").GET()).json(), { demo: false, conflict: null });
    assert.deepEqual(auth.adminUserProblems(), []); assert.equal(auth.isAdminConfigured(), false, "no demo accounts outside demo mode");
    const before = getDemoStores().supabase.rows("generation_runs").length;
    await run(actions.demoToolAction, form({ tool: "incident" }));
    assert.equal(getDemoStores().supabase.rows("generation_runs").length, before, "the tool is inert outside demo mode");
    const health = await (await route("health").GET(new Request("http://localhost/api/health"))).json();
    assert.equal(health.status, "unavailable", "a normal deployment still reports a missing backend honestly");
  } finally { process.env.DEMO_MODE = "true"; }
});

test("SAFETY: real credentials switch demo mode OFF and say why, so it can't hide a real backend", async () => {
  process.env.FIREBASE_PROJECT_ID = "real-project"; process.env.FIREBASE_CLIENT_EMAIL = "svc@real.iam"; process.env.FIREBASE_PRIVATE_KEY = "real-key";
  try {
    const status = await (await route("demo/status").GET()).json();
    assert.equal(status.demo, false); assert.match(status.conflict, /stays off/);
    assert.equal(getSupabaseAdmin(), null, "no demo Supabase handed out");
    assert.equal(auth.isAdminConfigured(), false, "and no public demo accounts");
  } finally { for (const k of ["FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY"]) delete process.env[k]; }
});
