// Phase 3 admin server actions: experiments, feedback triage, backlog. Mocked cookies/redirect/Firestore/Supabase.
const assert = require("node:assert/strict");
const path = require("node:path");
const out = require("../helpers/paths").OUT;

const { FakeDb } = require("../helpers/fake-firestore");
const { createFakeSupabase } = require("../helpers/fake-supabase");
const { installMocks, Redirect } = require("../helpers/mocks");

const cookieJar = new Map();
const store = {
  get: (n) => (cookieJar.has(n) ? { name: n, value: cookieJar.get(n) } : undefined),
  set: (n, v) => cookieJar.set(n, v),
  delete: (o) => cookieJar.delete(typeof o === "string" ? o : o.name),
};
const db = new FakeDb();
const supabase = createFakeSupabase({
  seed: {
    feedback_events: [{ id: "11111111-1111-4111-8111-111111111111", status: "new", theme: null, backlog_id: null }],
    backlog_items: [{ id: "22222222-2222-4222-8222-222222222222", title: "old", reach: 1 }],
  },
});
const calls = supabase.calls;
installMocks({ db, supabase, cookieStore: store });

process.env.FIREBASE_PROJECT_ID = "x"; process.env.FIREBASE_CLIENT_EMAIL = "y@z"; process.env.FIREBASE_PRIVATE_KEY = "k";
process.env.SUPABASE_URL = "http://sb.local"; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
process.env.ADMIN_TOKEN = "a-sufficiently-long-test-token-1234";

const actions = require(path.join(out, "app/admin/actions.js"));
const auth = require(path.join(out, "lib/admin-auth.js"));
const expStore = require(path.join(out, "lib/experiments/store.js"));

const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
async function run(fn, ...args) { try { await fn(...args); return { redirect: null }; } catch (e) { if (e instanceof Redirect) return { redirect: e.url }; throw e; } }
const signIn = () => cookieJar.set(auth.ADMIN_COOKIE, auth.adminSessionValue()); const signOut = () => cookieJar.clear();
const cfgDoc = () => db.docs.get("config/experiments"); const audit = () => [...db.docs.entries()].filter(([k]) => k.startsWith("admin_audit/")).map(([, v]) => v);
const FID = "11111111-1111-4111-8111-111111111111", BID = "22222222-2222-4222-8222-222222222222";

const { test } = require("node:test");

(async () => {
  await test("NOT signed in -> refused, nothing written", async () => {
    signOut(); expStore.resetExperimentCache();
    const r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "10" }));
    assert.equal(r.redirect, "/admin/runs"); assert.equal(cfgDoc(), undefined); assert.equal(audit().length, 0);
  });
  await test("unknown or prototype-ish keys are rejected cleanly (no crash)", async () => {
    signIn();
    for (const key of ["nope", "toString", "__proto__", "constructor", ""]) { const r = await run(actions.updateExperimentAction, form({ key, treatmentPercent: "10" })); assert.equal(r.redirect, "/admin/experiments?notice=unknown", key); }
    assert.equal(cfgDoc(), undefined);
  });
  await test("invalid input -> notice with the reason, nothing written (blank, out of range, injection, missing model)", async () => {
    const t = async (fields) => { const r = await run(actions.updateExperimentAction, form(fields)); assert.match(r.redirect, /^\/admin\/experiments\?notice=invalid&msg=/, JSON.stringify(fields)); return decodeURIComponent(r.redirect.split("msg=")[1]); };
    await t({ key: "email_gate", treatmentPercent: "" }); await t({ key: "email_gate", treatmentPercent: "-5" }); await t({ key: "email_gate", treatmentPercent: "10; drop table" }); await t({ key: "email_gate", treatmentPercent: "7.123" });
    assert.match(await t({ key: "extraction_model", treatmentPercent: "10", param_model: "" }), /Treatment model id/);
    assert.match(await t({ key: "extraction_model", treatmentPercent: "10", param_model: "bad model!" }), /Letters, digits/);
    assert.match(await t({ key: "vision_sampling", treatmentPercent: "10", param_intervalSec: "99", param_maxFrames: "10" }), /whole number/);
    assert.equal(cfgDoc(), undefined); assert.equal(audit().length, 0);
  });
  await test("every change needs a reason; more than 50 % also needs the experiment's name typed in full", async () => {
    let r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "10" })); assert.equal(r.redirect, "/admin/experiments?notice=reason"); assert.equal(cfgDoc(), undefined);
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "10", note: "  ab  " })); assert.equal(r.redirect, "/admin/experiments?notice=reason", "too short to be a reason");
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "51", note: "ramp" })); assert.equal(r.redirect, "/admin/experiments?notice=confirm"); assert.equal(cfgDoc(), undefined);
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "51", note: "ramp", confirmText: "yes" })); assert.equal(r.redirect, "/admin/experiments?notice=confirm", "ticking or typing something else is not enough");
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "51", note: "ramp", confirm: "on" })); assert.equal(r.redirect, "/admin/experiments?notice=confirm", "the old checkbox no longer counts");
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "50", note: "ramp" })); assert.equal(r.redirect, "/admin/experiments?notice=saved", "50 needs no typed confirmation");
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "100", note: "ship it", confirmText: "email_gate" })); assert.equal(r.redirect, "/admin/experiments?notice=saved");
  });
  await test("success writes ONLY that experiment's setting, plus an audit entry with before -> after and the note", async () => {
    db.docs.clear(); expStore.resetExperimentCache();
    await run(actions.updateExperimentAction, form({ key: "vision_sampling", treatmentPercent: "5", param_intervalSec: "4", param_maxFrames: "10", note: "first canary" }));
    let r = await run(actions.updateExperimentAction, form({ key: "extraction_model", treatmentPercent: "10", param_model: "glm-test", note: "  " + "n".repeat(300) }));
    assert.equal(r.redirect, "/admin/experiments?notice=saved");
    assert.equal(cfgDoc().extraction_model.treatmentPercent, 10); assert.deepEqual(cfgDoc().extraction_model.params, { model: "glm-test" }); assert.equal(cfgDoc().extraction_model.note.length, 200); assert.ok(cfgDoc().extraction_model.updatedAt);
    assert.equal(cfgDoc().vision_sampling.treatmentPercent, 5, "the other experiment is untouched");
    const a = audit().find((x) => x.detail && x.detail.startsWith("extraction_model")); assert.equal(a.action, "experiment_update"); assert.equal(a.detail, "extraction_model: 0% → 10%"); assert.ok(a.at);
    await run(actions.updateExperimentAction, form({ key: "extraction_model", treatmentPercent: "25", param_model: "glm-test", note: "ramp" }));
    assert.ok(audit().some((x) => x.detail === "extraction_model: 10% → 25%"), "previous value is taken from storage");
  });
  await test("stop (0 %) keeps the parameters and is audited", async () => {
    await run(actions.updateExperimentAction, form({ key: "extraction_model", treatmentPercent: "0", param_model: "glm-test", note: "Stopped from the console" }));
    assert.equal(cfgDoc().extraction_model.treatmentPercent, 0); assert.deepEqual(cfgDoc().extraction_model.params, { model: "glm-test" });
    assert.ok(audit().some((x) => x.detail === "extraction_model: 25% → 0%" && x.enabled === false));
  });
  await test("storage failure -> error notice and nothing changed; missing Firebase -> clear notice", async () => {
    const before = JSON.stringify([...db.docs.entries()]); db.failBatch = true;
    let r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "20", note: "ramp" })); db.failBatch = false;
    assert.match(r.redirect, /notice=invalid&msg=The%20change%20could%20not%20be%20saved/); assert.equal(JSON.stringify([...db.docs.entries()]), before);
    const keep = process.env.FIREBASE_PROJECT_ID; delete process.env.FIREBASE_PROJECT_ID;
    r = await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "20", note: "ramp" })); process.env.FIREBASE_PROJECT_ID = keep;
    assert.equal(r.redirect, "/admin/experiments?notice=nofirebase");
  });

  await test("NOT signed in -> refused, no update", async () => {
    signOut(); calls.length = 0; const r = await run(actions.triageFeedbackAction, form({ id: FID, status: "actioned" }));
    assert.equal(r.redirect, "/admin/runs"); assert.equal(calls.length, 0);
  });
  await test("returnTo can only point back into /admin/feedback (no open redirect)", async () => {
    signIn();
    for (const bad of ["//evil.example.com", "https://evil.example.com/admin/feedback", "/admin/runs", "javascript:alert(1)", ""]) {
      const r = await run(actions.triageFeedbackAction, form({ id: FID, status: "triaged", returnTo: bad })); assert.equal(r.redirect, "/admin/feedback", JSON.stringify(bad));
    }
    assert.equal((await run(actions.triageFeedbackAction, form({ id: FID, status: "triaged", returnTo: "/admin/feedback?days=7&type=rating" }))).redirect, "/admin/feedback?days=7&type=rating");
  });
  await test("invalid id or status -> no database call", async () => {
    calls.length = 0;
    await run(actions.triageFeedbackAction, form({ id: "x'; drop table", status: "triaged" })); await run(actions.triageFeedbackAction, form({ id: FID, status: "deleted" })); await run(actions.triageFeedbackAction, form({ status: "triaged" }));
    assert.equal(calls.length, 0);
  });
  await test("valid triage: status, slugged theme, backlog link (non-uuid link becomes null)", async () => {
    calls.length = 0;
    await run(actions.triageFeedbackAction, form({ id: FID, status: "triaged", theme: " Speed & Cost! ", backlogId: BID }));
    assert.deepEqual(calls[0].slice(0, 3), ["update", "feedback_events", { status: "triaged", theme: "speed-cost-", backlog_id: BID }]); assert.equal(calls[0][3], FID);
    await run(actions.triageFeedbackAction, form({ id: FID, status: "actioned", theme: "", backlogId: "not-a-uuid" })); assert.deepEqual(calls[1][2], { status: "actioned", theme: null, backlog_id: null });
  });
  await test("database error -> notice=error appended to the right separator", async () => {
    supabase.fail = true;
    assert.equal((await run(actions.triageFeedbackAction, form({ id: FID, status: "new" }))).redirect, "/admin/feedback?notice=error");
    assert.equal((await run(actions.triageFeedbackAction, form({ id: FID, status: "new", returnTo: "/admin/feedback?days=7" }))).redirect, "/admin/feedback?days=7&notice=error"); supabase.fail = false;
  });

  const item = { title: "Cache place photos", reach: "1200", impact: "2", confidence: "0.8", effort: "2.5", status: "planned", theme: "cost" };
  await test("NOT signed in -> refused, no write", async () => {
    signOut(); calls.length = 0; const r = await run(actions.saveBacklogItemAction, form(item)); assert.equal(r.redirect, "/admin/runs"); assert.equal(calls.length, 0);
  });
  await test("invalid RICE inputs are rejected with the reason", async () => {
    signIn(); calls.length = 0;
    for (const bad of [{ title: "ab" }, { reach: "-3" }, { impact: "5" }, { confidence: "0.9" }, { effort: "0" }, { status: "done" }]) {
      const r = await run(actions.saveBacklogItemAction, form({ ...item, ...bad })); assert.match(r.redirect, /^\/admin\/backlog\?notice=invalid&msg=/, JSON.stringify(bad));
    }
    assert.equal(calls.length, 0);
  });
  await test("create inserts exactly the allowed columns (a forged rice_score / created_at is dropped)", async () => {
    const r = await run(actions.saveBacklogItemAction, form({ ...item, rice_score: "999999", created_at: "2000-01-01", id: "nope" }));
    assert.equal(r.redirect, "/admin/backlog?notice=saved"); const [, table, row] = calls[calls.length - 1];
    assert.equal(table, "backlog_items"); assert.deepEqual(Object.keys(row).sort(), ["confidence", "description", "effort", "impact", "notes", "reach", "status", "theme", "title"]);
    assert.equal(row.reach, 1200); assert.equal(row.impact, 2); assert.equal(row.confidence, 0.8); assert.equal(row.effort, 2.5);
  });
  await test("update by id patches the row and stamps updated_at; database error -> notice=error", async () => {
    await run(actions.saveBacklogItemAction, form({ ...item, id: BID, title: "Cache place photos v2", status: "in_progress" }));
    const [op, , patch, id] = calls[calls.length - 1]; assert.equal(op, "update"); assert.equal(id, BID); assert.equal(patch.title, "Cache place photos v2"); assert.equal(patch.status, "in_progress"); assert.ok(patch.updated_at);
    supabase.fail = true; assert.equal((await run(actions.saveBacklogItemAction, form(item))).redirect, "/admin/backlog?notice=error"); supabase.fail = false;
  });

})().catch((e) => { console.error("HARNESS ERROR", e); process.exitCode = 1; });
