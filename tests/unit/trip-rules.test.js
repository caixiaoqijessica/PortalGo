// Trip rules (lib/trips/rules.ts): who may do what, the trip details people type, and the batches of
// video links they paste. Pure, so the browser and the server run the same checks.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const rules = require(path.join(require("../helpers/paths").OUT, "lib/trips/rules.js"));

test("roles: owners do everything, editors all but manage, viewers only view", () => {
  const table = {};
  for (const role of rules.ROLES) table[role] = ["view", "rate", "edit", "manage"].filter((a) => rules.can(role, a));
  assert.deepEqual(table, {
    owner: ["view", "rate", "edit", "manage"],
    editor: ["view", "rate", "edit"],
    viewer: ["view"],
  });
  assert.equal(rules.can("stranger", "view"), false, "an unknown role may do nothing");
  assert.equal(rules.can("owner", "delete-everything"), false);
});

test("a new trip needs a name; the rest get defaults", () => {
  assert.deepEqual(rules.checkTripFields({ name: "  Lisbon   in  May " }, { partial: false }), {
    ok: true,
    value: { name: "Lisbon in May", destination: null, startDate: null, dayCount: null, pace: "normal" },
  });
  for (const name of [undefined, "", "   ", 42, "x".repeat(81), "Lis\u200bbon"]) {
    const res = rules.checkTripFields({ name }, { partial: false });
    assert.equal(res.ok, false, `refused: ${JSON.stringify(name)}`);
    assert.equal(res.code, "INVALID_NAME");
  }
  assert.equal(rules.checkTripFields({ name: "é".repeat(80) }, { partial: false }).ok, true, "80 characters, not 80 bytes");
  assert.equal(rules.checkTripFields({ name: "😀".repeat(80) }, { partial: false }).ok, true, "counted like Postgres char_length");
});

test("an update checks only what it sends; null clears; empty strings clear optional text", () => {
  assert.deepEqual(rules.checkTripFields({ pace: "packed" }, { partial: true }), { ok: true, value: { pace: "packed" } });
  assert.deepEqual(rules.checkTripFields({ destination: null, startDate: "", dayCount: null }, { partial: true }), {
    ok: true,
    value: { destination: null, startDate: null, dayCount: null },
  });
  assert.deepEqual(rules.checkTripFields({ destination: "  " }, { partial: true }), { ok: true, value: { destination: null } });
  assert.deepEqual(rules.checkTripFields({}, { partial: true }), { ok: true, value: {} });
  assert.equal(rules.checkTripFields({ name: null }, { partial: true }).code, "INVALID_NAME", "a name can't be cleared");
});

test("dates are real calendar days; days 1 to 30; pace from the list", () => {
  for (const ok of ["2027-02-28", "2028-02-29", "2000-01-01", "2100-12-31"]) assert.equal(rules.isTripDate(ok), true, ok);
  for (const bad of ["2027-02-29", "2027-13-01", "2027-1-01", "27-01-01", "1999-12-31", "2101-01-01", "2027-01-01T00:00:00Z", 20270101, null]) {
    assert.equal(rules.isTripDate(bad), false, String(bad));
  }
  assert.equal(rules.checkTripFields({ startDate: "2027-02-30" }, { partial: true }).code, "INVALID_DATE");
  for (const bad of [0, 31, 2.5, "3", -1]) assert.equal(rules.checkTripFields({ dayCount: bad }, { partial: true }).code, "INVALID_DAYS", String(bad));
  assert.equal(rules.checkTripFields({ dayCount: 30 }, { partial: true }).ok, true);
  assert.equal(rules.checkTripFields({ pace: "frantic" }, { partial: true }).code, "INVALID_PACE");
  assert.equal(rules.checkTripFields({ destination: "x".repeat(81) }, { partial: true }).code, "INVALID_DESTINATION");
});

test("links: one per video however it was pasted, unsupported ones reported, order kept", () => {
  const res = rules.checkLinks([
    "https://www.tiktok.com/@a/video/123?is_from_webapp=1",
    "tiktok.com/@a/video/123",
    "https://youtu.be/abcDEF?si=x  https://www.youtube.com/watch?v=abcDEF\nhttps://www.instagram.com/reel/CODE/",
    "https://evil.example/?tiktok.com",
    "not a link",
  ]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.links.map((l) => [l.platform, l.videoKey]), [
    ["tiktok", "tiktok:123"],
    ["youtube", "youtube:abcDEF"],
    ["instagram", "instagram:CODE"],
  ]);
  assert.equal(res.links[0].url, "https://www.tiktok.com/@a/video/123?is_from_webapp=1", "the fetch-safe link is kept");
  assert.deepEqual(res.repeated, ["https://tiktok.com/@a/video/123", "https://www.youtube.com/watch?v=abcDEF"]);
  assert.deepEqual(res.invalid, ["https://evil.example/?tiktok.com", "not", "a", "link"]);
});

test("links: a host that only looks right, credentials and odd ports are refused", () => {
  const res = rules.checkLinks([
    "https://tiktok.com.evil.example/@a/video/1",
    "https://user:pw@www.tiktok.com/@a/video/2",
    "https://www.tiktok.com:8443/@a/video/3",
    "javascript:alert(1)",
  ]);
  assert.equal(res.links.length, 0);
  assert.equal(res.invalid.length, 4);
});

test("links: none, or more than 30 at once, is refused before anything is looked at", () => {
  assert.equal(rules.checkLinks([]).code, "NO_LINKS");
  assert.equal(rules.checkLinks("   \n ").code, "NO_LINKS");
  assert.equal(rules.checkLinks(null).code, "NO_LINKS");
  assert.equal(rules.checkLinks([1, 2, {}]).code, "NO_LINKS", "non-strings are ignored");
  const thirty = Array.from({ length: 30 }, (_, i) => `https://www.tiktok.com/@a/video/${i}`);
  assert.equal(rules.checkLinks(thirty).links.length, 30);
  assert.equal(rules.checkLinks([...thirty, "https://www.tiktok.com/@a/video/99"]).code, "TOO_MANY_LINKS");
  assert.equal(rules.checkLinks(thirty.join("\n") + " https://youtu.be/x").code, "TOO_MANY_LINKS", "counted after splitting");
});

test("links: what is echoed back is shortened", () => {
  const res = rules.checkLinks(["x".repeat(5000)]);
  assert.equal(res.invalid[0].length, 200);
});
