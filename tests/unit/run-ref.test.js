// Run references: the short code a user quotes to support (lib/observability/run-ref.ts). Pure.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const R = require(path.join(require("../helpers/paths").OUT, "lib/observability/run-ref.js"));

const UUID = "1a2b3c4d-5e6f-4a1b-8c9d-0e1f2a3b4c5d";

test("a reference is the first 8 hex characters of the run id", () => {
  assert.equal(R.runReference(UUID), "1a2b3c4d");
  assert.equal(R.runReference(UUID.toUpperCase()), "1a2b3c4d", "always lower-case");
});

test("anything that isn't a UUID-shaped id gives no reference rather than a wrong one", () => {
  assert.equal(R.runReference(""), "");
  assert.equal(R.runReference("not-a-uuid"), "");
  assert.equal(R.runReference("zzzzzzzz-0000"), "");
});

test("parseRunReference accepts what people actually paste", () => {
  for (const input of ["1a2b3c4d", "  1A2B3C4D  ", "Ref: 1a2b3c4d", "ref:1A2B3C4D", "(Reference: 1a2b3c4d)",
    "It failed. (Reference: 1a2b3c4d) Please help", "reference 1a2b3c4d.", UUID]) {
    assert.equal(R.parseRunReference(input), "1a2b3c4d", JSON.stringify(input));
  }
});

test("parseRunReference refuses to guess: wrong length, non-hex, an unbroken longer hex string, non-strings", () => {
  for (const input of ["", "   ", "1a2b3c4", "zzzzzzzz", "1a2b3c4d5", "1a2b3c4d5e6f", null, undefined, 12345678, {}]) {
    assert.equal(R.parseRunReference(input), null, JSON.stringify(input));
  }
});

test("runIdRange brackets every UUID that starts with the reference, and nothing else", () => {
  const { min, max } = R.runIdRange("1a2b3c4d");
  assert.equal(min, "1a2b3c4d-0000-0000-0000-000000000000");
  assert.equal(max, "1a2b3c4d-ffff-ffff-ffff-ffffffffffff");
  // UUIDs compare as text in the same order as the database orders them.
  assert.ok(UUID >= min && UUID <= max);
  assert.ok("1a2b3c4c-ffff-4fff-bfff-ffffffffffff" < min, "previous prefix is outside");
  assert.ok("1a2b3c4e-0000-4000-8000-000000000000" > max, "next prefix is outside");
});

test("runIdRange rejects anything that isn't a valid reference (it is used in a database filter)", () => {
  for (const bad of ["", "1a2b3c4", "1a2b3c4d5", "ZZZZZZZZ", "1a2b3c4d'; drop", "1A2B3C4D"]) {
    assert.throws(() => R.runIdRange(bad), /valid run reference/, JSON.stringify(bad));
  }
});

test("withReference appends the reference, or leaves the message alone without one", () => {
  assert.equal(R.withReference("Something went wrong.", "1a2b3c4d"), "Something went wrong. (Reference: 1a2b3c4d)");
  assert.equal(R.withReference("Something went wrong."), "Something went wrong.");
  assert.equal(R.withReference("Something went wrong.", ""), "Something went wrong.");
  assert.equal(R.withReference("Something went wrong.", null), "Something went wrong.");
});

test("a message with a reference parses back to the same reference (support's copy-paste path)", () => {
  const shown = R.withReference("We couldn't start your request just now. Please try again in a moment.", R.runReference(UUID));
  assert.equal(R.parseRunReference(shown), "1a2b3c4d");
});
