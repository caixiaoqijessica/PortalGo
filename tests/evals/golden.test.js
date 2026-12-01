// Runs the golden set (offline replay) as part of `npm test`, so a change to the extraction code
// that makes it worse fails CI. Live mode (real model) is never run here: it costs money.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { evaluate, loadCases } = require("../../evals/run");

const THRESHOLDS = require("../../evals/thresholds.json");

let reportPromise;
const report = () => (reportPromise ??= evaluate({ live: false }));

test("the golden set is big and varied enough to mean something", () => {
  const cases = loadCases().map((c) => c.data);
  assert.ok(cases.length >= 20, `only ${cases.length} cases`);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length, "duplicate case ids");
  assert.ok(cases.filter((c) => c.expectError).length >= 3, "need error-path cases");
  assert.ok(cases.filter((c) => c.tags?.includes("hallucination")).length >= 3, "need hallucination cases");
  assert.ok(new Set(cases.map((c) => c.platform)).size >= 3, "need several platforms");
});

test("every case is well-formed, synthetic and replayable", () => {
  for (const { file, data: c } of loadCases()) {
    const name = path.basename(file);
    assert.equal(name, `${c.id}.json`, `${name}: file name must match its id`);
    assert.ok(c.description, `${c.id}: description`);
    assert.equal(c.synthetic, true, `${c.id}: golden-set text must be synthetic, not scraped user content`);
    assert.equal(typeof c.sourceText, "string", `${c.id}: sourceText`);
    assert.ok(c.expectError || Array.isArray(c.expected?.places), `${c.id}: needs expected.places or expectError`);
    const replayable = c.modelOutput !== undefined || typeof c.modelOutputRaw === "string" || c.contentRichness === "minimal";
    assert.ok(replayable, `${c.id}: needs a recorded model output to replay`);
  }
});

test("offline replay stays within the thresholds", async () => {
  const r = await report();
  assert.deepEqual(r.violations, [], r.violations.join("; "));
  assert.deepEqual(
    r.unexpectedErrors.map((e) => `${e.id}: ${e.errorCode}`),
    [],
    "cases failed with an error they did not expect"
  );
});

test("every case that is not a documented limitation passes exactly", async () => {
  const r = await report();
  const failing = r.results
    .filter((x) => !x.knownLimitation && !x.pass)
    .map((x) => `${x.id} (extra: ${x.extra.join(", ") || "-"}; missed: ${x.missed.join(", ") || "-"}; error: ${x.errorCode ?? "-"})`);
  assert.deepEqual(failing, []);
});

test("documented limitations still fail: fixing one means removing its flag", async () => {
  const r = await report();
  const fixed = r.nowFixed.map((x) => x.id);
  assert.deepEqual(
    fixed,
    [],
    `now passing, so delete "knownLimitation" from: ${fixed.join(", ")} (and move it into the gated set)`
  );
  assert.ok(r.results.some((x) => x.knownLimitation), "the set should keep its known weaknesses visible");
});

test("thresholds file is complete for both modes", () => {
  for (const mode of ["offline", "live"]) {
    for (const key of ["minPrecision", "minRecall", "minF1", "maxHallucinationRate", "minExactMatchRate"]) {
      assert.equal(typeof THRESHOLDS[mode]?.[key], "number", `${mode}.${key}`);
    }
  }
  assert.ok(THRESHOLDS.offline.minPrecision >= THRESHOLDS.live.minPrecision, "offline must be at least as strict as live");
});

test("the offline run cannot touch the network or leak its fake key", async () => {
  const before = { fetch: global.fetch, key: process.env.ZHIPU_API_KEY };
  await report();
  const { runCase } = require("../../evals/lib/run-case");
  const attempts = [];
  global.fetch = async (url) => {
    attempts.push(String(url));
    throw new Error("network blocked by test");
  };
  try {
    // A case that reaches the model is served by run-case's own stub, never by this fetch.
    const sample = loadCases().find((c) => c.data.modelOutput && !c.data.expectError).data;
    const run = await runCase(sample, { live: false });
    assert.equal(run.errorCode, null);
    assert.deepEqual(attempts, []);
  } finally {
    global.fetch = before.fetch;
  }
  assert.equal(process.env.ZHIPU_API_KEY, before.key, "ZHIPU_API_KEY must be restored after a run");
});

test("regression guard: a place with no evidence is not trusted if its name is absent from the source", async () => {
  const { runCase } = require("../../evals/lib/run-case");
  const run = await runCase({
    id: "inline",
    platform: "tiktok",
    contentRichness: "rich",
    sourceText: "Caption: great night out at Bar Trench",
    modelOutput: {
      places: [
        { name: "Bar Trench", confidence: 95, evidence: "Bar Trench" },
        { name: "Eiffel Tower", confidence: 99 },
      ],
    },
  });
  assert.deepEqual(run.returned, ["Bar Trench"]);
});

test("regression guard: typographic and straight apostrophes match each other", async () => {
  const { runCase } = require("../../evals/lib/run-case");
  for (const [source, modelName] of [
    ["Caption: dinner at L’Ami Jean", "L'Ami Jean"],
    ["Caption: dinner at L'Ami Jean", "L’Ami Jean"],
  ]) {
    const run = await runCase({
      id: "inline",
      platform: "tiktok",
      contentRichness: "rich",
      sourceText: source,
      modelOutput: { places: [{ name: modelName, confidence: 95, evidence: modelName }] },
    });
    assert.deepEqual(run.returned, [modelName], `${JSON.stringify(source)} vs ${modelName}`);
  }
});

test("case files are valid UTF-8 JSON with a trailing newline (clean diffs)", () => {
  for (const { file } of loadCases()) {
    const text = fs.readFileSync(file, "utf8");
    JSON.parse(text);
    assert.ok(text.endsWith("\n"), `${path.basename(file)} should end with a newline`);
  }
});
