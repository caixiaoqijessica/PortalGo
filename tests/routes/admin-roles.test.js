// Named users and roles through the REAL admin server actions: who may do what, that the audit log
// says who did it, that a reason is required where it should be, and that sessions can't be forged.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { createAdminHarness } = require("../helpers/admin-harness");

const h = createAdminHarness();
const { actions, auth, form, run } = h;
const out = require("../helpers/paths").OUT;

const pause = (extra = {}) => form({ enable: "false", confirm: "on", note: "traffic spike", ...extra });
const exp = (percent, extra = {}) => form({ key: "email_gate", treatmentPercent: String(percent), note: "ramp", ...extra });

test("each person signs in with their own token and gets their own named session", async () => {
  for (const [name, token] of Object.entries(h.TOKENS)) {
    h.reset(); h.signOut();
    const r = await run(actions.loginAction, form({ token }));
    assert.equal(r.redirect, "/admin/runs", name);
    const cookie = h.jar.get(auth.ADMIN_COOKIE);
    assert.match(cookie, new RegExp(`^${name}\\.[0-9a-f]{64}$`));
    assert.ok(!cookie.includes(token), "the cookie never contains the token");
  }
});

test("sign-in is logged with who (never the token)", async () => {
  h.reset(); h.signOut();
  const lines = []; const real = console.log; console.log = (...a) => lines.push(a.join(" "));
  try { await run(actions.loginAction, form({ token: h.TOKENS.bob })); } finally { console.log = real; }
  const entry = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((l) => l && l.event === "admin_login");
  assert.deepEqual([entry.actor, entry.role], ["bob", "operator"]);
  assert.ok(!lines.join("\n").includes(h.TOKENS.bob));
});

test("the session says who and what role, read from configuration on every request", async () => {
  h.reset(); h.as("bob");
  assert.deepEqual(await auth.getAdminSession(), { name: "bob", role: "operator" });
  h.signOut(); assert.equal(await auth.getAdminSession(), null);
});

test("a forged session is refused: edited name, borrowed signature, unknown user, junk", async () => {
  h.reset();
  const bob = auth.adminSessionValue("bob"); const alice = auth.adminSessionValue("alice");
  const sig = (v) => v.slice(v.indexOf(".") + 1);
  for (const forged of [`alice.${sig(bob)}`, `bob.${sig(alice)}`, `mallory.${sig(bob)}`, `bob.`, `.${sig(bob)}`, sig(bob), `bob.${sig(bob).toUpperCase()}`, `bob.${sig(bob).slice(0, 63)}`, "", "deadbeef"]) {
    h.jar.set(auth.ADMIN_COOKIE, forged);
    assert.equal(await auth.getAdminSession(), null, forged);
    const r = await run(actions.setGenerationAction, pause()); assert.equal(r.redirect, "/admin/runs"); assert.equal(h.flagDoc(), undefined);
  }
});

test("removing a user, or changing their token, signs them out everywhere", async () => {
  h.reset(); h.as("bob");
  assert.ok(await auth.getAdminSession());
  process.env.ADMIN_USERS = `alice:owner:${h.TOKENS.alice},carol:viewer:${h.TOKENS.carol}`;
  assert.equal(await auth.getAdminSession(), null, "removed");
  process.env.ADMIN_USERS = `alice:owner:${h.TOKENS.alice},bob:operator:a-brand-new-token-for-bob-0123`;
  assert.equal(await auth.getAdminSession(), null, "token rotated: the old cookie is dead");
});

test("changing someone's role takes effect on their next request, without signing in again", async () => {
  h.reset(); h.as("bob");
  assert.equal((await run(actions.setGenerationAction, pause())).redirect, "/admin/runs", "operator may pause");
  h.reset(); h.as("bob");
  process.env.ADMIN_USERS = `alice:owner:${h.TOKENS.alice},bob:viewer:${h.TOKENS.bob}`; // demoted
  assert.equal((await run(actions.setGenerationAction, pause())).redirect, "/admin/runs?controls=forbidden");
  assert.equal(h.flagDoc(), undefined);
});

test("the legacy ADMIN_TOKEN still signs in, as the owner 'admin'", async () => {
  h.reset(); h.signOut(); process.env.ADMIN_USERS = ""; process.env.ADMIN_TOKEN = "legacy-admin-token-0123456789ab";
  try {
    assert.equal((await run(actions.loginAction, form({ token: "legacy-admin-token-0123456789ab" }))).redirect, "/admin/runs");
    assert.deepEqual(await auth.getAdminSession(), { name: "admin", role: "owner" });
    assert.equal((await run(actions.setGenerationAction, pause())).redirect, "/admin/runs");
    assert.equal(h.audit()[0].actor, "admin");
  } finally { delete process.env.ADMIN_TOKEN; }
});

// ---------- viewer: read-only ----------

test("viewer: every change is refused with 'forbidden', and nothing is written", async () => {
  h.reset(); h.as("carol");
  const cases = [
    [actions.setGenerationAction, pause(), "/admin/runs?controls=forbidden"],
    [actions.setGenerationAction, form({ enable: "true" }), "/admin/runs?controls=forbidden"],
    [actions.reviewExperimentAction, exp(10), "/admin/experiments?notice=forbidden"],
    [actions.updateExperimentAction, exp(10), "/admin/experiments?notice=forbidden"],
    [actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "0" }), "/admin/experiments?notice=forbidden"],
    [actions.undoChangeAction, form({ id: "anything", returnTo: "/admin/runs" }), "/admin/runs?controls=forbidden"],
    [actions.undoChangeAction, form({ id: "anything", returnTo: "/admin/experiments" }), "/admin/experiments?notice=forbidden"],
    [actions.triageFeedbackAction, form({ id: "11111111-1111-4111-8111-111111111111", status: "actioned" }), "/admin/feedback?notice=forbidden"],
    [actions.triageFeedbackAction, form({ id: "11111111-1111-4111-8111-111111111111", status: "actioned", returnTo: "/admin/feedback?type=rating" }), "/admin/feedback?type=rating&notice=forbidden"],
    [actions.saveBacklogItemAction, form({ title: "A new idea", reach: "10", impact: "1", confidence: "0.5", effort: "1" }), "/admin/backlog?notice=forbidden"],
  ];
  for (const [fn, data, expected] of cases) assert.equal((await run(fn, data)).redirect, expected);
  assert.equal(h.db.docs.size, 0, "nothing was written anywhere");
});

// ---------- operator ----------

test("operator: pauses (with confirmation and reason), resumes, and changes experiments up to 50 %", async () => {
  h.reset(); h.as("bob");
  assert.equal((await run(actions.setGenerationAction, pause())).redirect, "/admin/runs");
  assert.equal(h.flagDoc().generationEnabled, false);
  assert.equal((await run(actions.setGenerationAction, form({ enable: "true" }))).redirect, "/admin/runs");
  assert.equal((await run(actions.updateExperimentAction, exp(50))).redirect, "/admin/experiments?notice=saved");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 50);
});

test("operator: above 50 % is forbidden even with the typed confirmation; nothing is written", async () => {
  h.reset(); h.as("bob");
  for (const fn of [actions.reviewExperimentAction, actions.updateExperimentAction]) {
    const r = await run(fn, exp(51, { confirmText: "email_gate" }));
    assert.equal(r.redirect, "/admin/experiments?notice=forbidden");
  }
  assert.equal(h.expDoc(), undefined);
});

test("operator: may triage (reaches the storage layer, whatever it then answers)", async () => {
  h.reset(); h.as("bob");
  const r = await run(actions.triageFeedbackAction, form({ id: "11111111-1111-4111-8111-111111111111", status: "actioned" }));
  assert.notEqual(r.redirect, "/admin/feedback?notice=forbidden");
});

// ---------- owner ----------

test("owner: above 50 % needs the typed name; with it, the change is applied", async () => {
  h.reset(); h.as("alice");
  assert.equal((await run(actions.updateExperimentAction, exp(80))).redirect, "/admin/experiments?notice=confirm");
  assert.equal((await run(actions.updateExperimentAction, exp(80, { confirmText: "email_gate" }))).redirect, "/admin/experiments?notice=saved");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 80);
});

// ---------- who is in the audit log ----------

test("every change records WHO made it, with the reason and the before/after state", async () => {
  h.reset();
  h.as("bob"); await run(actions.setGenerationAction, pause({ note: "queue is backing up" }));
  h.as("alice"); await run(actions.updateExperimentAction, exp(80, { confirmText: "email_gate", note: "ship to most" }));
  h.as("bob"); await run(actions.setGenerationAction, form({ enable: "true", note: "fixed" }));
  const a = h.audit();
  assert.deepEqual(a.map((e) => [e.actor, e.action, e.target]), [["bob", "pause_generation", "generation"], ["alice", "experiment_update", "email_gate"], ["bob", "resume_generation", "generation"]]);
  assert.equal(a[0].note, "queue is backing up"); assert.deepEqual([a[0].before, a[0].after], [null, { enabled: false }]);
  assert.deepEqual([a[1].before, a[1].after.treatmentPercent, a[1].note], [null, 80, "ship to most"]);
  assert.deepEqual([a[2].before, a[2].after], [{ enabled: false }, { enabled: true }]);
  assert.ok(a.every((e) => typeof e.at === "string" && !/undefined/.test(JSON.stringify(e))), "no undefined values reach Firestore");
});

// ---------- reasons ----------

test("reason: required to pause and to start or change an experiment; optional to resume and to stop", async () => {
  h.reset(); h.as("bob");
  for (const note of [undefined, "", "  ", "ab"]) {
    const data = pause(); if (note === undefined) data.delete("note"); else data.set("note", note);
    assert.equal((await run(actions.setGenerationAction, data)).redirect, "/admin/runs?controls=reason", JSON.stringify(note));
  }
  assert.equal(h.flagDoc(), undefined);
  for (const note of [undefined, "", "ab"]) {
    const data = form({ key: "email_gate", treatmentPercent: "10" }); if (note !== undefined) data.set("note", note);
    assert.equal((await run(actions.updateExperimentAction, data)).redirect, "/admin/experiments?notice=reason", JSON.stringify(note));
    assert.equal((await run(actions.reviewExperimentAction, data)).redirect, "/admin/experiments?notice=reason", "review asks too");
  }
  assert.equal(h.expDoc(), undefined);
  await run(actions.setGenerationAction, pause());
  assert.equal((await run(actions.setGenerationAction, form({ enable: "true" }))).redirect, "/admin/runs", "resume without a reason");
  await run(actions.updateExperimentAction, exp(25));
  assert.equal((await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "0" }))).redirect, "/admin/experiments?notice=saved", "stop without a reason");
  assert.equal(h.expDoc().email_gate.treatmentPercent, 0);
});

test("pause still needs the confirmation tick, checked before the reason", async () => {
  h.reset(); h.as("bob");
  assert.equal((await run(actions.setGenerationAction, form({ enable: "false", note: "spike" }))).redirect, "/admin/runs?controls=confirm");
});

// ---------- the review step ----------

test("review: validates and checks the role, then redirects to the review screen. It saves nothing.", async () => {
  h.reset(); h.as("bob");
  const r = await run(actions.reviewExperimentAction, form({ key: "extraction_model", treatmentPercent: "20", param_model: "glm-test", note: "try it" }));
  const url = new URL(r.redirect, "http://x");
  assert.equal(url.pathname, "/admin/experiments");
  assert.deepEqual(Object.fromEntries(url.searchParams), { review: "extraction_model", percent: "20", note: "try it", p_model: "glm-test" });
  assert.equal(h.db.docs.size, 0, "reviewing changes nothing");
});

test("review: bad input never reaches the review screen", async () => {
  h.reset(); h.as("bob");
  assert.match((await run(actions.reviewExperimentAction, exp(250))).redirect, /^\/admin\/experiments\?notice=invalid&msg=/);
  assert.match((await run(actions.reviewExperimentAction, form({ key: "extraction_model", treatmentPercent: "20", param_model: "bad model!", note: "x y z" }))).redirect, /notice=invalid/);
  assert.equal((await run(actions.reviewExperimentAction, form({ key: "__proto__", treatmentPercent: "10", note: "xyz" }))).redirect, "/admin/experiments?notice=unknown");
  assert.equal((await run(actions.reviewExperimentAction, form({ key: "email_gate", treatmentPercent: "", note: "xyz" }))).redirect.includes("notice=invalid"), true, "a blank share is not 0");
});

test("review is a courtesy, not a gate: applying directly is checked just as hard", async () => {
  h.reset(); h.as("bob");
  assert.equal((await run(actions.updateExperimentAction, form({ key: "email_gate", treatmentPercent: "10" }))).redirect, "/admin/experiments?notice=reason", "skipping the review doesn't skip the rules");
  assert.equal(h.expDoc(), undefined);
});

// ---------- timed pause ----------

test("timed pause: records when it ends; the choice is validated; resume has no end time", async () => {
  h.reset(); h.as("bob");
  const before = Date.now();
  assert.equal((await run(actions.setGenerationAction, pause({ duration: "1h" }))).redirect, "/admin/runs");
  const until = Date.parse(h.flagDoc().until);
  assert.ok(until >= before + 3_600_000 - 1000 && until <= Date.now() + 3_600_000 + 1000, "about an hour from now");
  assert.equal(h.audit()[0].after.until, h.flagDoc().until); assert.match(h.audit()[0].detail, /^paused generation until \d\d:\d\d UTC$/);

  h.reset(); h.as("bob");
  assert.equal((await run(actions.setGenerationAction, pause({ duration: "5 years" }))).redirect, "/admin/runs?controls=duration");
  assert.equal(h.flagDoc(), undefined);
  await run(actions.setGenerationAction, pause()); assert.equal(h.flagDoc().until, null, "default: until resumed");
  await run(actions.setGenerationAction, form({ enable: "true", duration: "1h" })); assert.equal(h.flagDoc().until, null, "resuming ignores a duration");
});

test("timed pause: the console flag expires by itself, the env switch never does", async () => {
  h.reset(); h.as("bob");
  await run(actions.setGenerationAction, pause({ duration: "15m" }));
  const store = new h.stores.FirestoreFlagStore(); const cfg = { generationEnabledByEnv: true };
  const now = Date.now();
  assert.deepEqual([(await h.flags.getGenerationState(store, cfg, now)).enabled, (await h.flags.getGenerationState(store, cfg, now)).source], [false, "flag"]);
  h.flags.resetFlagCache();
  const later = await h.flags.getGenerationState(store, cfg, now + 16 * 60_000);
  assert.equal(later.enabled, true); assert.ok(later.autoResumedAt);
  h.flags.resetFlagCache();
  assert.deepEqual(await h.flags.getGenerationState(store, { generationEnabledByEnv: false }, now + 16 * 60_000), { enabled: false, source: "env" });
});

// ---------- bearer tokens by role ----------

test("bearer tokens: operator or owner for sensitive endpoints, any user for read-only ones", () => {
  const req = (token) => new Request("http://x/api/health?deep=1", { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const T = h.TOKENS;
  assert.deepEqual([T.alice, T.bob, T.carol].map((t) => auth.hasAdminBearer(req(t))), [true, true, false], "default: operator or above");
  assert.deepEqual([T.alice, T.bob, T.carol].map((t) => auth.hasAdminBearer(req(t), "viewer")), [true, true, true]);
  assert.deepEqual([T.alice, T.bob, T.carol].map((t) => auth.hasAdminBearer(req(t), "owner")), [true, false, false]);
  for (const bad of [undefined, "nope", T.alice + "x", ""]) assert.equal(auth.hasAdminBearer(req(bad), "viewer"), false, JSON.stringify(bad));
  assert.deepEqual([T.alice, T.bob, T.carol].map((t) => auth.hasAlertCheckBearer(req(t))), [true, true, false], "a read-only user can't trigger the alert check");
  assert.deepEqual(auth.adminFromBearer(req(T.bob)), { name: "bob", role: "operator" });
});

test("authenticateToken names the owner of a token; verifyAdminToken is just yes/no", () => {
  assert.deepEqual(auth.authenticateToken(h.TOKENS.carol), { name: "carol", role: "viewer" });
  assert.equal(auth.authenticateToken("wrong"), null); assert.equal(auth.authenticateToken(""), null);
  assert.equal(auth.verifyAdminToken(h.TOKENS.alice), true); assert.equal(auth.verifyAdminToken(h.TOKENS.alice + "!"), false);
});

test("bad ADMIN_USERS entries are reported to the owner, never with a token", () => {
  process.env.ADMIN_USERS = `${h.usersEnv()},broken,x:boss:${"t".repeat(20)}`;
  const problems = auth.adminUserProblems();
  assert.equal(problems.length, 2); assert.ok(problems.every((p) => !p.includes("t".repeat(20))));
  process.env.ADMIN_USERS = h.usersEnv();
});

test("the debug and alert endpoints use the same role rules (viewer tokens are refused)", async () => {
  // Loaded here, after the mocks are installed. A viewer must not reach a route that spends money.
  const alerts = require(path.join(out, "app/api/alerts/check/route.js"));
  const call = (token) => alerts.GET(new Request("http://x/api/alerts/check", { headers: { authorization: `Bearer ${token}` } }));
  assert.equal((await call(h.TOKENS.carol)).status, 401);
  assert.equal((await call(h.TOKENS.bob)).status, 200);
});
