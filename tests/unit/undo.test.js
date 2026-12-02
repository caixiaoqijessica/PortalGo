// When may a console change be undone, and to what? (lib/guardrails/undo.ts). Pure.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { planUndo, sameSetting } = require(path.join(require("../helpers/paths").OUT, "lib/guardrails/undo.js"));

const exp = (treatmentPercent, params = {}) => ({ treatmentPercent, params });
const entry = (over) => ({ id: "e1", action: "experiment_update", at: "2026-12-02T10:00:00Z", actor: "alice", target: "email_gate", before: null, after: exp(10), detail: "email_gate: 0% → 10%", ...over });
const plan = (id, audit, current = {}) => planUndo(id, audit, { generation: null, experiments: {}, ...current });

test("the latest change to an experiment can be undone, restoring what was before", () => {
  const e = entry({ before: exp(10), after: exp(25) });
  const p = plan("e1", [e], { experiments: { email_gate: exp(25) } });
  assert.equal(p.ok, true); assert.equal(p.target, "email_gate"); assert.deepEqual(p.restore, exp(10)); assert.equal(p.entry, e);
});

test("a first-ever change (nothing before) restores to 'not set', which means stopped / resumed", () => {
  const p = plan("e1", [entry()], { experiments: { email_gate: exp(10) } });
  assert.equal(p.ok, true); assert.equal(p.restore, null);
});

test("an unknown, missing or out-of-window id is refused", () => {
  for (const id of [undefined, "", "nope"]) assert.match(plan(id, [entry()], { experiments: { email_gate: exp(10) } }).reason, /no longer in the recent history/, JSON.stringify(id));
});

test("an undo can't be undone (neither by action nor by the link it carries)", () => {
  const byAction = entry({ id: "u1", action: "undo", undoes: "e1" });
  assert.match(plan("u1", [byAction, entry()], { experiments: { email_gate: exp(10) } }).reason, /can't be undone/);
  const byLink = entry({ id: "u2", action: "experiment_update", undoes: "e1" });
  assert.match(plan("u2", [byLink], { experiments: { email_gate: exp(10) } }).reason, /can't be undone/);
});

test("entries from before undo existed (no target / before / after) can't be undone", () => {
  for (const legacy of [{ target: undefined }, { before: undefined }, { after: undefined }]) {
    const p = plan("e1", [entry(legacy)], { experiments: { email_gate: exp(10) } });
    assert.equal(p.ok, false); assert.match(p.reason, /before undo existed/, JSON.stringify(legacy));
  }
});

test("only the newest change to each target: an older one is refused until the newer is undone", () => {
  const newer = entry({ id: "e2", before: exp(10), after: exp(25), at: "2026-12-02T11:00:00Z" });
  const older = entry({ id: "e1" });
  const audit = [newer, older]; // newest first
  const cur = { experiments: { email_gate: exp(25) } };
  assert.match(plan("e1", audit, cur).reason, /newer change to the same setting exists/);
  assert.equal(plan("e2", audit, cur).ok, true);
});

test("different targets don't block each other (a newer change to ANOTHER experiment is irrelevant)", () => {
  const other = entry({ id: "e2", target: "vision_sampling", after: exp(5) });
  const audit = [other, entry({ id: "e1" })];
  assert.equal(plan("e1", audit, { experiments: { email_gate: exp(10), vision_sampling: exp(5) } }).ok, true);
});

test("if the current value is no longer what the change set, undo is refused (drift)", () => {
  const e = entry({ before: exp(10), after: exp(25) });
  assert.match(plan("e1", [e], { experiments: { email_gate: exp(30) } }).reason, /changed since/);
  assert.match(plan("e1", [e], { experiments: { email_gate: exp(25, { x: 1 }) } }).reason, /changed since/, "parameters count too");
  assert.equal(plan("e1", [e], { experiments: { email_gate: exp(25) } }).ok, true);
});

test("sameSetting ignores timestamps and notes, orders params, and treats a stopped experiment as 'not set'", () => {
  assert.equal(sameSetting({ treatmentPercent: 10, params: { a: 1, b: 2 }, updatedAt: "x", note: "n" }, { treatmentPercent: 10, params: { b: 2, a: 1 } }), true);
  assert.equal(sameSetting(exp(10, { a: 1 }), exp(10, { a: 2 })), false); assert.equal(sameSetting(exp(10), exp(11)), false);
  assert.equal(sameSetting(undefined, exp(0, { leftover: 1 })), true); assert.equal(sameSetting(null, undefined), true); assert.equal(sameSetting(exp(0), exp(0, { a: 1 })), true);
  assert.equal(sameSetting(undefined, exp(5)), false);
});

test("undoing a stop restores the running setting, with its parameters", () => {
  const e = entry({ before: exp(25, { model: "glm-x" }), after: exp(0, { model: "glm-x" }), detail: "extraction_model: 25% → 0%", target: "extraction_model" });
  const p = plan("e1", [e], { experiments: { extraction_model: exp(0, { model: "glm-x" }) } });
  assert.equal(p.ok, true); assert.deepEqual(p.restore, exp(25, { model: "glm-x" }));
});

// ---------- the kill switch ----------

const gen = (over) => ({ id: "g1", action: "pause_generation", at: "2026-12-02T10:00:00Z", actor: "bob", target: "generation", before: null, after: { enabled: false }, detail: "paused generation", ...over });

test("a pause can be undone while the flag still says paused; it restores 'nothing set' (running)", () => {
  const p = plan("g1", [gen()], { generation: { enabled: false } });
  assert.equal(p.ok, true); assert.equal(p.target, "generation"); assert.equal(p.restore, null);
});

test("a timed pause is matched on its end time too", () => {
  const timed = gen({ after: { enabled: false, until: "2026-12-02T11:00:00Z" } });
  assert.equal(plan("g1", [timed], { generation: { enabled: false, until: "2026-12-02T11:00:00Z" } }).ok, true);
  assert.match(plan("g1", [timed], { generation: { enabled: false, until: "2026-12-02T12:00:00Z" } }).reason, /kill switch has changed/);
});

test("a resume can be undone (pausing again), restoring the earlier pause including its end time", () => {
  const resume = gen({ id: "g2", action: "resume_generation", before: { enabled: false, until: "2026-12-02T23:00:00Z" }, after: { enabled: true } });
  const p = plan("g2", [resume], { generation: { enabled: true } });
  assert.equal(p.ok, true); assert.deepEqual(p.restore, { enabled: false, until: "2026-12-02T23:00:00Z" });
});

test("someone else flipping the kill switch since makes the undo refuse", () => {
  assert.match(plan("g1", [gen()], { generation: { enabled: true } }).reason, /kill switch has changed/);
});

test("unreadable recorded state is refused rather than guessed", () => {
  assert.match(plan("g1", [gen({ after: "garbage" })], { generation: { enabled: false } }).reason, /unreadable/);
  assert.match(plan("e1", [entry({ after: { nope: true } })], {}).reason, /unreadable/);
  assert.match(plan("e1", [entry({ before: { nope: true } })], { experiments: { email_gate: exp(10) } }).reason, /unreadable/);
});
