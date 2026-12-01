// Unit tests for the golden-set scoring maths (evals/lib/score.js). Pure functions, no I/O.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { normalizeName, scoreCase, aggregate, checkThresholds } = require("../../evals/lib/score");

test("normalizeName ignores case, accents, typographic quotes and spacing", () => {
  assert.equal(normalizeName("  Café   de Flore "), "cafe de flore");
  assert.equal(normalizeName("L’Ami Jean"), "l'ami jean");
  assert.equal(normalizeName("L'AMI JEAN"), "l'ami jean");
  assert.equal(normalizeName(undefined), "");
});

test("normalizeName leaves CJK text alone", () => {
  assert.equal(normalizeName("バー トレンチ"), "バー トレンチ");
});

test("a perfect answer scores 1 / 1 and passes", () => {
  const s = scoreCase({ expected: ["A", "B"], returned: ["a", "B"] });
  assert.deepEqual([s.tp, s.fp, s.fn, s.precision, s.recall, s.pass], [2, 0, 0, 1, 1, true]);
});

test("an extra (hallucinated) name lowers precision and fails the case", () => {
  const s = scoreCase({ expected: ["A", "B"], returned: ["A", "B", "Z"] });
  assert.deepEqual([s.tp, s.fp, s.fn], [2, 1, 0]);
  assert.ok(Math.abs(s.precision - 2 / 3) < 1e-9);
  assert.equal(s.recall, 1);
  assert.deepEqual(s.extra, ["Z"]);
  assert.equal(s.pass, false);
});

test("a missed name lowers recall and fails the case", () => {
  const s = scoreCase({ expected: ["A", "B"], returned: ["A"] });
  assert.deepEqual([s.tp, s.fp, s.fn], [1, 0, 1]);
  assert.equal(s.precision, 1);
  assert.equal(s.recall, 0.5);
  assert.deepEqual(s.missed, ["B"]);
  assert.equal(s.pass, false);
});

test("a name returned twice counts once", () => {
  const s = scoreCase({ expected: ["A"], returned: ["A", "a"] });
  assert.deepEqual([s.tp, s.fp], [1, 0]);
});

test("aliases are accepted for an expected place", () => {
  const ok = scoreCase({
    expected: [{ name: "Tokyo Tower", aliases: ["Tōkyō Tawā"] }],
    returned: ["Tokyo Tawa"],
  });
  assert.equal(ok.pass, true, "alias matching is accent-insensitive like names");
  const s = scoreCase({
    expected: [{ name: "Tokyo Tower", aliases: ["Tōkyō Tawā"] }],
    returned: ["Tokyo Taawa"],
  });
  assert.equal(s.pass, false, "an unlisted spelling is not an alias");
});

test("one expected place cannot be claimed twice", () => {
  const s = scoreCase({
    expected: [{ name: "A", aliases: ["A2"] }],
    returned: ["A", "A2"],
  });
  assert.deepEqual([s.tp, s.fp], [1, 1]);
});

test("an expected error passes only on the matching code", () => {
  assert.equal(scoreCase({ expectError: "NO_PLACES_FOUND", errorCode: "NO_PLACES_FOUND" }).pass, true);
  assert.equal(scoreCase({ expectError: "NO_PLACES_FOUND", errorCode: "LLM_BAD_JSON" }).pass, false);
  assert.equal(scoreCase({ expectError: "NO_PLACES_FOUND", errorCode: null, returned: ["X"] }).pass, false);
});

test("an unexpected failure scores zero recall", () => {
  const s = scoreCase({ expected: ["A"], returned: [], errorCode: "LLM_BAD_JSON" });
  assert.equal(s.recall, 0);
  assert.equal(s.pass, false);
});

test("aggregate is micro-averaged: big cases count for more", () => {
  const big = scoreCase({ expected: ["A", "B", "C", "D"], returned: ["A", "B", "C", "D"] });
  const small = scoreCase({ expected: ["E"], returned: ["X"] });
  const m = aggregate([big, small]);
  assert.deepEqual([m.tp, m.fp, m.fn], [4, 1, 1]);
  assert.equal(m.precision, 4 / 5);
  assert.equal(m.recall, 4 / 5);
  assert.equal(m.hallucinationRate, 1 / 5);
  assert.equal(m.exactMatchRate, 0.5);
});

test("error cases count towards exact-match but not towards precision / recall", () => {
  const ok = scoreCase({ expected: ["A"], returned: ["A"] });
  const err = scoreCase({ expectError: "NO_PLACES_FOUND", errorCode: "NO_PLACES_FOUND" });
  const m = aggregate([ok, err]);
  assert.deepEqual([m.placeCases, m.errorCases, m.tp], [1, 1, 1]);
  assert.equal(m.exactMatchRate, 1);
});

test("aggregate of nothing is vacuously perfect, not NaN", () => {
  const m = aggregate([]);
  assert.deepEqual([m.precision, m.recall, m.hallucinationRate, m.exactMatchRate], [1, 1, 0, 1]);
  assert.ok(Number.isFinite(m.f1));
});

test("checkThresholds reports each violated rule and nothing else", () => {
  const metrics = { precision: 0.8, recall: 0.9, f1: 0.85, exactMatchRate: 0.6, hallucinationRate: 0.2 };
  const v = checkThresholds(metrics, {
    minPrecision: 0.9,
    minRecall: 0.9,
    minF1: 0.8,
    minExactMatchRate: 0.7,
    maxHallucinationRate: 0.1,
  });
  assert.equal(v.length, 3);
  assert.ok(v.some((x) => x.startsWith("precision")));
  assert.ok(v.some((x) => x.startsWith("exact-match")));
  assert.ok(v.some((x) => x.startsWith("hallucination")));
  assert.deepEqual(checkThresholds(metrics, {}), []);
});

test("a threshold equal to the score passes (>= / <=)", () => {
  const m = { precision: 1, recall: 1, f1: 1, exactMatchRate: 1, hallucinationRate: 0 };
  assert.deepEqual(
    checkThresholds(m, { minPrecision: 1, minRecall: 1, minF1: 1, minExactMatchRate: 1, maxHallucinationRate: 0 }),
    []
  );
});
