// Undo through the REAL admin server actions and the fake Firestore: what can be reversed, what is
// refused and why, who may do it, and that an undo is itself an audited change.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createAdminHarness } = require("../helpers/admin-harness");

const h = createAdminHarness();
const { actions, form, run } = h;

const pause = (extra = {}) => form({ enable: "false", confirm: "on", note: "traffic spike", ...extra });
const resume = () => form({ enable: "true", note: "fixed" });
const setExp = (percent, extra = {}) => form({ key: "email_gate", treatmentPercent: String(percent), note: "ramp", confirmText: "email_gate", ...extra });
const undo = (id, returnTo = "/admin/runs") => form({ id, returnTo });
const decode = (url) => decodeURIComponent(url.split("msg=")[1] ?? "");
const latest = (target) => [...h.audit()].reverse().find((e) => e.target === target);

test("undo a pause: generation runs again, and the undo is its own audited change linked to the original", async () => {
  h.reset(); h.as("bob");
  await run(actions.setGenerationAction, pause());
  const original = h.audit()[0];
  assert.equal((await run(actions.undoChangeAction, undo(original.id))).redirect, "/admin/runs?controls=undone");
  assert.equal(h.flagDoc().generationEnabled, true);
  const entry = h.audit()[1];
  assert.deepEqual([entry.action, entry.actor, entry.target, entry.undoes], ["undo", "bob", "generation", original.id]);
  assert.deepEqual([entry.before, entry.after], [{ enabled: false }, { enabled: true }]);
  assert.equal(entry.note, "Undo of: paused generation");
  const state = await h.flags.getGenerationState(new h.stores.FirestoreFlagStore(), { generationEnabledByEnv: true });
  assert.equal(state.enabled, true, "takes effect immediately");
});

test("undo a resume: it pauses again, with the original end time", async () => {
  h.reset(); h.as("bob");
  await run(actions.setGenerationAction, pause({ duration: "4h" }));
  const until = h.flagDoc().until;
  await run(actions.setGenerationAction, resume());
  const resumeEntry = h.audit()[1];
  assert.equal((await run(actions.undoChangeAction, undo(resumeEntry.id))).redirect, "/admin/runs?controls=undone");
  assert.equal(h.flagDoc().generationEnabled, false); assert.equal(h.flagDoc().until, until);
});

test("undo an experiment change: the previous allocation and parameters come back", async () => {
  h.reset(); h.as("alice");
  await run(actions.updateExperimentAction, form({ key: "extraction_model", treatmentPercent: "10", param_model: "glm-a", note: "first" }));
  await run(actions.updateExperimentAction, form({ key: "extraction_model", treatmentPercent: "25", param_model: "glm-b", note: "second" }));
  const second = latest("extraction_model");
  assert.equal((await run(actions.undoChangeAction, undo(second.id, "/admin/experiments"))).redirect, "/admin/experiments?notice=undone");
  assert.deepEqual([h.expDoc().extraction_model.treatmentPercent, h.expDoc().extraction_model.params], [10, { model: "glm-a" }]);
  const entry = latest("extraction_model");
  assert.deepEqual([entry.action, entry.actor, entry.undoes, entry.detail], ["undo", "alice", second.id, "extraction_model: 25% → 10%"]);
  assert.deepEqual([entry.before.treatmentPercent, entry.after.treatmentPercent], [25, 10]);
});

test("undoing the very first change stops the experiment (nothing was set before)", async () => {
  h.reset(); h.as("bob");
  await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "10", note: "start" }));
  assert.equal((await run(actions.undoChangeAction, undo(latest("email_gate").id, "/admin/experiments"))).redirect, "/admin/experiments?notice=undone");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 0);
});

test("undoing a stop restores the running experiment", async () => {
  h.reset(); h.as("bob");
  await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "25", note: "go ahead" }));
  await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "0", note: "Stopped from the console" }));
  assert.equal((await run(actions.undoChangeAction, undo(latest("email_gate").id, "/admin/experiments"))).redirect, "/admin/experiments?notice=undone");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 25);
});

test("only the latest change can be undone: an older one is refused with the reason, and nothing changes", async () => {
  h.reset(); h.as("alice");
  await run(actions.updateExperimentAction, setExp(10)); const first = latest("email_gate");
  await run(actions.updateExperimentAction, setExp(25));
  const before = JSON.stringify([...h.db.docs.entries()]);
  const r = await run(actions.undoChangeAction, undo(first.id, "/admin/experiments"));
  assert.match(r.redirect, /^\/admin\/experiments\?notice=undo_unavailable&msg=/); assert.match(decode(r.redirect), /newer change to the same setting exists/);
  assert.equal(JSON.stringify([...h.db.docs.entries()]), before);
});

test("an undo cannot be undone", async () => {
  h.reset(); h.as("bob");
  await run(actions.setGenerationAction, pause());
  await run(actions.undoChangeAction, undo(h.audit()[0].id));
  const undoEntry = h.audit()[1];
  const r = await run(actions.undoChangeAction, undo(undoEntry.id));
  assert.match(decode(r.redirect), /can't be undone/); assert.equal(h.flagDoc().generationEnabled, true);
  assert.equal(h.audit().length, 2);
});

test("the same change can't be undone twice", async () => {
  h.reset(); h.as("bob");
  await run(actions.setGenerationAction, pause()); const original = h.audit()[0];
  await run(actions.undoChangeAction, undo(original.id));
  const again = await run(actions.undoChangeAction, undo(original.id));
  assert.match(decode(again.redirect), /newer change to the same setting exists/); assert.equal(h.audit().length, 2);
});

test("if someone changed the value another way since, the undo is refused (it would overwrite their change)", async () => {
  h.reset(); h.as("bob");
  await run(actions.setGenerationAction, pause()); const entry = h.audit()[0];
  h.db.docs.set("config/runtime", { ...h.flagDoc(), generationEnabled: true }); h.flags.resetFlagCache(); // hand edit in the database
  const r = await run(actions.undoChangeAction, undo(entry.id));
  assert.match(decode(r.redirect), /kill switch has changed since/); assert.equal(h.audit().length, 1);

  h.reset(); h.as("alice");
  await run(actions.updateExperimentAction, setExp(10)); const e2 = latest("email_gate");
  h.db.docs.set("config/experiments", { email_gate: { ...h.expDoc().email_gate, treatmentPercent: 40 } }); h.expStore.resetExperimentCache();
  assert.match(decode((await run(actions.undoChangeAction, undo(e2.id, "/admin/experiments"))).redirect), /experiment has changed since/);
});

test("changes recorded before undo existed (no before/after) are refused, not guessed at", async () => {
  h.reset(); h.as("bob");
  h.db.docs.set("admin_audit/legacy1", { action: "pause_generation", enabled: false, detail: undefined, at: "2026-01-01T00:00:00.000Z", note: "old" });
  h.db.docs.set("config/runtime", { generationEnabled: false });
  const r = await run(actions.undoChangeAction, undo("legacy1"));
  assert.match(decode(r.redirect), /before undo existed/); assert.equal(h.flagDoc().generationEnabled, false);
});

test("an unknown or missing id is refused cleanly", async () => {
  h.reset(); h.as("bob");
  for (const id of ["", "nope", "__proto__", "x".repeat(500)]) {
    const r = await run(actions.undoChangeAction, undo(id)); assert.match(decode(r.redirect), /no longer in the recent history/, JSON.stringify(id));
  }
});

test("role rules apply to the undo as to the change itself: a viewer can't; an operator can't restore above 50 %", async () => {
  h.reset(); h.as("alice");
  await run(actions.updateExperimentAction, setExp(80)); await run(actions.updateExperimentAction, setExp(10));
  const lowering = latest("email_gate"); // undoing it would put 80 % back
  h.as("carol");
  assert.equal((await run(actions.undoChangeAction, undo(lowering.id, "/admin/experiments"))).redirect, "/admin/experiments?notice=forbidden");
  h.as("bob");
  assert.equal((await run(actions.undoChangeAction, undo(lowering.id, "/admin/experiments"))).redirect, "/admin/experiments?notice=forbidden", "that would be an 80 % change");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 10);
  h.as("alice");
  assert.equal((await run(actions.undoChangeAction, undo(lowering.id, "/admin/experiments"))).redirect, "/admin/experiments?notice=undone");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 80);
});

test("not signed in: refused, nothing written", async () => {
  h.reset(); h.as("bob"); await run(actions.setGenerationAction, pause()); const id = h.audit()[0].id;
  h.signOut();
  assert.equal((await run(actions.undoChangeAction, undo(id))).redirect, "/admin/runs"); assert.equal(h.flagDoc().generationEnabled, false);
});

test("storage failure during an undo: error notice and nothing changed", async () => {
  h.reset(); h.as("bob"); await run(actions.setGenerationAction, pause()); const id = h.audit()[0].id;
  const before = JSON.stringify([...h.db.docs.entries()]); h.db.failBatch = true;
  const r = await run(actions.undoChangeAction, undo(id)); h.db.failBatch = false;
  assert.equal(r.redirect, "/admin/runs?controls=error"); assert.equal(JSON.stringify([...h.db.docs.entries()]), before);
});

test("missing Firebase config: a clear notice", async () => {
  h.reset(); h.as("bob"); const keep = process.env.FIREBASE_PROJECT_ID; delete process.env.FIREBASE_PROJECT_ID;
  try { assert.equal((await run(actions.undoChangeAction, undo("x"))).redirect, "/admin/runs?controls=nofirebase"); }
  finally { process.env.FIREBASE_PROJECT_ID = keep; }
});

test("returnTo only ever sends you back to the runs or experiments page (no open redirect)", async () => {
  h.reset(); h.as("bob");
  for (const returnTo of ["https://evil.example/", "//evil.example", "/admin/../etc", "javascript:alert(1)", ""]) {
    const r = await run(actions.undoChangeAction, undo("nope", returnTo)); assert.ok(r.redirect.startsWith("/admin/runs?controls="), `${returnTo} -> ${r.redirect}`);
  }
});

test("the audit list read back from storage keeps ids, actors and before/after (and null vs missing)", async () => {
  h.reset(); h.as("bob"); await run(actions.setGenerationAction, pause({ duration: "1h" }));
  h.db.docs.set("admin_audit/legacy1", { action: "resume_generation", enabled: true, at: "2020-01-01T00:00:00.000Z" });
  const list = await new h.stores.FirestoreFlagStore().recentAudit(10);
  assert.equal(list.length, 2); assert.equal(list[0].actor, "bob"); assert.ok(list[0].id);
  assert.equal(list[0].before, null, "'nothing was set' is recorded as null");
  assert.ok("before" in list[0] && !("before" in list[1]), "a legacy entry has NO before, which is not the same as null");
  assert.equal(list[1].id, "legacy1");
  assert.deepEqual(list.map((e) => e.id).slice(0, 1), [h.audit().find((e) => e.actor === "bob").id], "newest first");
});
