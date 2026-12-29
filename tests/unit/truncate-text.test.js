const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { OUT } = require("../helpers/paths");
const { truncateText } = require(path.join(OUT, "lib/truncate-text.js"));
const { formatPlacesListTitle } = require(path.join(OUT, "lib/places-list-title.js"));

test("short text is kept, long text is cut within the limit", () => {
  assert.equal(truncateText("  Seoul  ", 10), "Seoul");
  assert.equal(truncateText("abcdefghij", 10), "abcdefghij");
  assert.equal(truncateText("abcdefghijk", 10), "abcdefghi…");
});

test("a title is never cut through an emoji or a flag", () => {
  for (let pad = 80; pad <= 100; pad++) {
    const title = formatPlacesListTitle({ placeCount: 1, videoTitle: `${"x".repeat(pad)}🇰🇷🇧🇷👨‍👩‍👧brasil e mais` });
    assert.ok(title.length <= 100);
    assert.ok(title.isWellFormed(), `half an emoji at ${pad}`);
    assert.match(title, /^x+(🇰🇷(🇧🇷(👨‍👩‍👧[a-z ]*)?)?)?…$/u);
  }
});
