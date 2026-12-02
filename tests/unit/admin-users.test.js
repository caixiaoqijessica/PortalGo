// Named admin users, roles and the permission matrix (lib/admin-users.ts). Pure.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const U = require(path.join(require("../helpers/paths").OUT, "lib/admin-users.js"));

const T1 = "alice-token-0123456789abcdef";
const T2 = "bob-token-0123456789abcdefgh";
const T3 = "carol-token-0123456789abcdefg";
const parse = (env) => U.parseAdminUsers(env);
const names = (r) => r.users.map((u) => `${u.name}:${u.role}`);

test("nothing configured: no users, no problems", () => {
  assert.deepEqual(parse({}), { users: [], problems: [] });
});

test("the original ADMIN_TOKEN still works and signs in as the owner 'admin'", () => {
  const r = parse({ ADMIN_TOKEN: T1 });
  assert.deepEqual(names(r), ["admin:owner"]); assert.equal(r.users[0].token, T1);
  assert.deepEqual(parse({ ADMIN_TOKEN: "short" }).users, [], "too short is ignored, as before");
  assert.deepEqual(parse({ ADMIN_TOKEN: "   " }).users, []);
});

test("ADMIN_USERS: name:role:token, comma or newline separated, whitespace trimmed", () => {
  const r = parse({ ADMIN_USERS: ` alice:owner:${T1} ,\n bob:operator:${T2}\n\ncarol:viewer:${T3}, ` });
  assert.deepEqual(names(r), ["alice:owner", "bob:operator", "carol:viewer"]); assert.deepEqual(r.problems, []);
});

test("ADMIN_USERS and ADMIN_TOKEN together: the legacy token is added as 'admin' (owner)", () => {
  assert.deepEqual(names(parse({ ADMIN_USERS: `bob:operator:${T2}`, ADMIN_TOKEN: T1 })), ["bob:operator", "admin:owner"]);
});

test("a token may contain colons (everything after the second colon)", () => {
  const token = "a:b:c-token-0123456789abcdef";
  assert.equal(parse({ ADMIN_USERS: `alice:owner:${token}` }).users[0].token, token);
});

test("bad entries are ignored with a reason, and the reason never contains a token", () => {
  const secret = "this-is-a-secret-token-1234567890";
  const r = parse({
    ADMIN_USERS: [
      "justaname", "noToken:owner", `Upper:owner:${secret}`, `has space:owner:${secret}`, `${"x".repeat(33)}:owner:${secret}`,
      `ok1:boss:${secret}`, "ok2:owner:tooshort", `ok3:viewer:${T1}`, `ok3:owner:${T2}`, `ok4:viewer:${T1}`, ":owner:" + secret,
    ].join(","),
  });
  assert.deepEqual(names(r), ["ok3:viewer"], "only the first valid entry survives; later clashes are dropped");
  assert.equal(r.problems.length, 10);
  assert.ok(r.problems.every((p) => !p.includes(secret) && !p.includes(T1) && !p.includes(T2)), r.problems.join("\n"));
  assert.match(r.problems.join("\n"), /expected name:role:token/); assert.match(r.problems.join("\n"), /role must be viewer, operator or owner/);
  assert.match(r.problems.join("\n"), /at least 16 characters/); assert.match(r.problems.join("\n"), /name is already used/); assert.match(r.problems.join("\n"), /token is already used/);
});

test("ADMIN_TOKEN that clashes with ADMIN_USERS is ignored with a reason (never two users with one token)", () => {
  const sameName = parse({ ADMIN_USERS: `admin:viewer:${T1}`, ADMIN_TOKEN: T2 });
  assert.deepEqual(names(sameName), ["admin:viewer"]); assert.match(sameName.problems.join(" "), /already defines a user named "admin"/);
  const sameToken = parse({ ADMIN_USERS: `alice:owner:${T1}`, ADMIN_TOKEN: T1 });
  assert.deepEqual(names(sameToken), ["alice:owner"]); assert.match(sameToken.problems.join(" "), /same token is already used/);
});

test("role order: viewer < operator < owner", () => {
  assert.equal(U.atLeast("owner", "operator"), true); assert.equal(U.atLeast("operator", "operator"), true);
  assert.equal(U.atLeast("viewer", "operator"), false); assert.equal(U.atLeast("operator", "owner"), false); assert.equal(U.atLeast("viewer", "viewer"), true);
});

test("permission matrix: exactly what each role may do", () => {
  const expected = {
    viewer:   { view: true,  triage: false, pause: false, resume: false, experiment: false, experiment_high: false, undo: false },
    operator: { view: true,  triage: true,  pause: true,  resume: true,  experiment: true,  experiment_high: false, undo: true },
    owner:    { view: true,  triage: true,  pause: true,  resume: true,  experiment: true,  experiment_high: true,  undo: true },
  };
  for (const [role, perms] of Object.entries(expected)) {
    for (const [perm, allowed] of Object.entries(perms)) assert.equal(U.can(role, perm), allowed, `${role} ${perm}`);
  }
});

test("a share above 50 % needs the owner; exactly 50 % does not", () => {
  assert.equal(U.HIGH_ALLOCATION_PERCENT, 50);
  assert.equal(U.experimentPermission(0), "experiment"); assert.equal(U.experimentPermission(50), "experiment");
  assert.equal(U.experimentPermission(50.01), "experiment_high"); assert.equal(U.experimentPermission(100), "experiment_high");
});
