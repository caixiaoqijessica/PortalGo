// Rules for changes made from the console: reasons, typed confirmation, the experiment review text,
// timed pauses and how an expiry is judged. All pure.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const out = require("../helpers/paths").OUT;
const C = require(path.join(out, "lib/admin-changes.js"));
const R = require(path.join(out, "lib/experiments/review.js"));
const F = require(path.join(out, "lib/guardrails/flags.js"));

test("a required reason must be at least 3 characters after trimming; optional ones may be empty", () => {
  assert.deepEqual(C.checkReason("  traffic spike  ", true), { ok: true, reason: "traffic spike" });
  for (const bad of ["", "  ", "ab", " a ", null, undefined]) assert.deepEqual(C.checkReason(bad, true), { ok: false }, JSON.stringify(bad));
  assert.deepEqual(C.checkReason("", false), { ok: true });
  assert.deepEqual(C.checkReason(null, false), { ok: true });
  assert.deepEqual(C.checkReason("x", false), { ok: true, reason: "x" }, "optional: whatever was typed is kept");
});

test("reasons are capped at 200 characters", () => {
  assert.equal(C.checkReason("y".repeat(500), true).reason.length, 200);
});

test("typed confirmation must match the key exactly (after trimming), not loosely", () => {
  assert.equal(C.typedConfirmationMatches(" email_gate ", "email_gate"), true);
  for (const bad of ["EMAIL_GATE", "email gate", "email_gat", "yes", "", null, undefined, "email_gate!"]) assert.equal(C.typedConfirmationMatches(bad, "email_gate"), false, JSON.stringify(bad));
});

// ---------- review ----------

const setting = (treatmentPercent, params = {}) => ({ treatmentPercent, params });
const review = (key, before, after) => R.reviewExperimentChange(key, before, after);

test("review: starting an experiment says who is affected and that assignment is sticky", () => {
  const r = review("email_gate", undefined, setting(10));
  assert.equal(r.kind, "start"); assert.match(r.headline, /Start .* at 10%/);
  assert.ok(r.lines.some((l) => /About 10% of users/.test(l))); assert.ok(r.lines.some((l) => /sticky/.test(l)));
  assert.ok(r.lines.some((l) => /within about 10 seconds/.test(l)));
  assert.deepEqual([r.needsOwner, r.needsTypedConfirm, r.warnings], [false, false, []]);
});

test("review: raising only adds users; lowering sends some back to control", () => {
  const up = review("email_gate", setting(10), setting(25));
  assert.equal(up.kind, "raise"); assert.ok(up.lines.some((l) => /only adds users to treatment/.test(l)));
  const down = review("email_gate", setting(50), setting(10));
  assert.equal(down.kind, "lower"); assert.ok(down.lines.some((l) => /go back to control/.test(l)));
});

test("review: stopping says everyone returns to control and results are kept", () => {
  const r = review("email_gate", setting(25), setting(0));
  assert.equal(r.kind, "stop"); assert.match(r.headline, /^Stop /); assert.ok(r.lines.some((l) => /Everyone goes back to control/.test(l)));
  assert.ok(r.lines.some((l) => /results gathered so far stay/.test(l)));
});

test("review: more than 50 % needs an owner and a typed confirmation, and says why", () => {
  const r = review("email_gate", setting(50), setting(51));
  assert.equal(r.needsOwner, true); assert.equal(r.needsTypedConfirm, true);
  assert.ok(r.warnings.some((w) => /more than half of users/.test(w) && /type "email_gate"/.test(w)));
  assert.equal(review("email_gate", setting(25), setting(50)).needsOwner, false, "50 is the last level an operator may set");
});

test("review: a big step skips the suggested ramp and is warned about", () => {
  const r = review("email_gate", undefined, setting(40));
  assert.ok(r.warnings.some((w) => /big step \(\+40 points\)/.test(w) && /0 → 10 → 25 → 50 → 100/.test(w)));
  assert.deepEqual(review("email_gate", setting(10), setting(30)).warnings.filter((w) => /big step/.test(w)), [], "+20 is within a normal step");
});

test("review: parameter changes are listed old -> new, and only while it runs", () => {
  const before = setting(10, { model: "glm-a" }); const after = setting(10, { model: "glm-b" });
  const r = review("extraction_model", before, after);
  assert.equal(r.kind, "params"); assert.ok(r.lines.some((l) => /Treatment model id: glm-a → glm-b/.test(l)));
  assert.ok(r.lines.some((l) => /apply to people already in treatment/.test(l)));
  const stop = review("extraction_model", before, setting(0, { model: "glm-b" }));
  assert.ok(!stop.lines.some((l) => /glm-a/.test(l)), "stopping doesn't list parameter noise");
});

test("review: no-op changes are called out as no change", () => {
  assert.equal(review("email_gate", setting(10), setting(10)).kind, "none");
  assert.equal(review("email_gate", undefined, setting(0)).kind, "none");
  assert.match(review("email_gate", setting(10), setting(10)).headline, /No change/);
});

// ---------- timed pause ----------

const NOW = new Date("2026-12-02T10:00:00Z");

test("pause options: default is until-resumed; the others end at now + N minutes", () => {
  assert.deepEqual(F.pauseUntil(undefined, NOW), { ok: true }); assert.deepEqual(F.pauseUntil("", NOW), { ok: true }); assert.deepEqual(F.pauseUntil("manual", NOW), { ok: true });
  assert.deepEqual(F.pauseUntil("15m", NOW), { ok: true, until: "2026-12-02T10:15:00.000Z" });
  assert.deepEqual(F.pauseUntil("1h", NOW), { ok: true, until: "2026-12-02T11:00:00.000Z" });
  assert.deepEqual(F.pauseUntil("4h", NOW), { ok: true, until: "2026-12-02T14:00:00.000Z" });
  assert.deepEqual(F.pauseUntil("24h", NOW), { ok: true, until: "2026-12-03T10:00:00.000Z" });
});

test("a tampered duration is rejected, never defaulted or parsed", () => {
  for (const bad of ["5m", "999h", "-1", "1h; drop", "Infinity", "0", "NaN", " 1h ", "1H"]) assert.deepEqual(F.pauseUntil(bad, NOW), { ok: false }, JSON.stringify(bad));
});

test("stateFromFlag: a timed pause is paused until its end time, then enabled with a record of when it ended", () => {
  const flag = { enabled: false, note: "spike", updatedAt: "2026-12-02T10:00:00.000Z", until: "2026-12-02T11:00:00.000Z" };
  const during = F.stateFromFlag(flag, Date.parse("2026-12-02T10:59:59Z"));
  assert.deepEqual(during, { enabled: false, source: "flag", updatedAt: flag.updatedAt, note: "spike", until: flag.until });
  assert.deepEqual(F.stateFromFlag(flag, Date.parse("2026-12-02T11:00:00Z")), { enabled: true, source: null, autoResumedAt: flag.until }, "at the end time it is over");
  assert.equal(F.stateFromFlag(flag, Date.parse("2026-12-03T00:00:00Z")).enabled, true);
});

test("stateFromFlag: a manual pause never expires; enabled and absent flags are running; junk 'until' can't pause forever", () => {
  assert.equal(F.stateFromFlag({ enabled: false }, Date.parse("2030-01-01")).enabled, false);
  assert.deepEqual(F.stateFromFlag(null, 1), { enabled: true, source: null });
  assert.deepEqual(F.stateFromFlag({ enabled: true, until: "2099-01-01T00:00:00Z" }, 1), { enabled: true, source: null });
  assert.equal(F.stateFromFlag({ enabled: false, until: "not a date" }, 1).enabled, false, "an unreadable end time keeps the pause (the safe side)");
});

test("expiry applies even to a cached flag: the cache holds the flag, not the verdict", async () => {
  F.resetFlagCache();
  const flag = { enabled: false, until: "2026-12-02T11:00:00.000Z", updatedAt: "x" };
  let reads = 0; const store = { async readGenerationFlag() { reads++; return flag; }, async writeGenerationFlag() {}, async recentAudit() { return []; } };
  const cfg = { generationEnabledByEnv: true };
  const t0 = Date.parse("2026-12-02T10:59:55Z");
  assert.equal((await F.getGenerationState(store, cfg, t0)).enabled, false);
  const later = await F.getGenerationState(store, cfg, t0 + 6000); // 5 s past the end, still inside the 10 s cache window
  assert.equal(reads, 1, "served from cache"); assert.equal(later.enabled, true); assert.equal(later.autoResumedAt, flag.until);
  F.resetFlagCache();
});

test("the env kill switch ignores any console timing: it can never be expired from the console", async () => {
  F.resetFlagCache();
  const store = { async readGenerationFlag() { throw new Error("must not read"); }, async writeGenerationFlag() {}, async recentAudit() { return []; } };
  assert.deepEqual(await F.getGenerationState(store, { generationEnabledByEnv: false }, Date.parse("2030-01-01")), { enabled: false, source: "env" });
});

test("flagMatchesSnapshot: how 'the current value is still what that change set' is judged", () => {
  assert.equal(F.flagMatchesSnapshot(null, null), true, "no flag == nothing set");
  assert.equal(F.flagMatchesSnapshot({ enabled: true }, null), true, "an enabled flag == nothing set");
  assert.equal(F.flagMatchesSnapshot({ enabled: false }, null), false);
  assert.equal(F.flagMatchesSnapshot({ enabled: false, until: "2026-12-02T11:00:00Z" }, { enabled: false, until: "2026-12-02T11:00:00Z" }), true);
  assert.equal(F.flagMatchesSnapshot({ enabled: false, until: "2026-12-02T12:00:00Z" }, { enabled: false, until: "2026-12-02T11:00:00Z" }), false, "a different end time is a different change");
  assert.equal(F.flagMatchesSnapshot({ enabled: false }, { enabled: false, until: "2026-12-02T11:00:00Z" }), false);
  assert.equal(F.flagMatchesSnapshot(null, { enabled: false }), false);
  assert.equal(F.flagMatchesSnapshot(null, { enabled: true }), true);
});
