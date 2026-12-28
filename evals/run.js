#!/usr/bin/env node
/**
 * Golden-set evaluation of the place-extraction step.
 *
 *   npm run eval                       replay recorded model answers (offline, deterministic)
 *   npm run eval -- --live             call the real model on the same source text (needs ZHIPU_API_KEY)
 *   npm run eval -- --live --record    ...and save what the model said into the case files
 *   npm run eval -- --case <id>        run one case
 *   npm run eval -- --json             machine-readable report
 *
 * Exit code 0 = within thresholds, 1 = a threshold was missed (or a case misbehaved), 2 = bad usage.
 * See evals/README.md.
 */
const fs = require("node:fs");
const path = require("node:path");
const { runCase } = require("./lib/run-case");
const { scoreCase, aggregate, checkThresholds } = require("./lib/score");

const CASES_DIR = path.join(__dirname, "cases");
const THRESHOLDS = require("./thresholds.json");

function loadCases() {
  return fs
    .readdirSync(CASES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ file: path.join(CASES_DIR, f), data: JSON.parse(fs.readFileSync(path.join(CASES_DIR, f), "utf8")) }));
}

function parseArgs(argv) {
  const args = { live: false, record: false, json: false, caseId: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--live") args.live = true;
    else if (a === "--record") args.record = true;
    else if (a === "--json") args.json = true;
    else if (a === "--case") args.caseId = argv[++i];
    else return { error: `Unknown argument: ${a}` };
  }
  if (args.record && !args.live) return { error: "--record only makes sense with --live" };
  return args;
}

/** Run every case and score it. Shared with tests/evals/golden.test.js. */
async function evaluate({ live = false, caseId = null, record = false } = {}) {
  const loaded = loadCases().filter((c) => !caseId || c.data.id === caseId);
  const results = [];

  for (const { file, data } of loaded) {
    const run = await runCase(data, { live });
    const score = scoreCase({
      expected: data.expected?.places,
      returned: run.returned,
      expectError: data.expectError ?? null,
      errorCode: run.errorCode,
    });
    results.push({
      id: data.id,
      description: data.description,
      tags: data.tags ?? [],
      knownLimitation: data.knownLimitation ?? null,
      note: run.note,
      ...score,
    });

    if (record && live && run.recorded != null) {
      delete data.modelOutput;
      delete data.modelOutputRaw;
      try {
        data.modelOutput = JSON.parse(run.recorded);
      } catch {
        data.modelOutputRaw = run.recorded;
      }
      fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    }
  }

  // Cases with a documented known limitation are reported but don't count against the gate:
  // they exist to keep the weakness visible, and to tell us when it gets fixed.
  const gated = results.filter((r) => !r.knownLimitation);
  const metrics = aggregate(gated);
  const mode = live ? "live" : "offline";
  const violations = checkThresholds(metrics, THRESHOLDS[mode] ?? {});
  const unexpectedErrors = results.filter(
    (r) => r.errorCode && r.errorCode !== r.expectedError && !r.knownLimitation && r.kind === "places"
  );
  const nowFixed = results.filter((r) => r.knownLimitation && r.pass);

  return { mode, results, metrics, all: aggregate(results), violations, unexpectedErrors, nowFixed };
}

function pct(n) {
  return `${(n * 100).toFixed(1)}%`;
}

function printReport(report) {
  const { results, metrics, violations, mode } = report;
  console.log(`\nGolden-set evaluation (${mode})\n`);

  for (const r of results) {
    const mark = r.pass ? "PASS" : r.knownLimitation ? "KNOWN" : "FAIL";
    console.log(`${mark.padEnd(6)} ${r.id}`);
    if (!r.pass) {
      if (r.kind === "error") console.log(`         expected error ${r.expectedError}, got ${r.errorCode ?? "none"}`);
      if (r.extra?.length) console.log(`         extra:   ${r.extra.join(" | ")}`);
      if (r.missed?.length) console.log(`         missed:  ${r.missed.join(" | ")}`);
      if (r.errorCode && r.kind === "places") console.log(`         error:   ${r.errorCode}${r.note ? ` (${r.note})` : ""}`);
      if (r.knownLimitation) console.log(`         known limitation: ${r.knownLimitation}`);
    } else if (r.knownLimitation) {
      console.log("         now passing: remove its knownLimitation flag");
    }
  }

  console.log(
    `\nGated cases ${metrics.cases} (known limitations excluded): ${metrics.passed} exact\n` +
      `  precision ${pct(metrics.precision)}   recall ${pct(metrics.recall)}   F1 ${pct(metrics.f1)}\n` +
      `  hallucination rate ${pct(metrics.hallucinationRate)}   exact-match ${pct(metrics.exactMatchRate)}`
  );

  if (violations.length === 0) console.log("\nWithin thresholds.");
  else {
    console.log("\nBelow thresholds:");
    for (const v of violations) console.log(`  - ${v}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.error(args.error);
    process.exit(2);
  }
  if (args.live && !process.env.ZHIPU_API_KEY && !process.env.AI_API_KEY) {
    console.error("--live needs ZHIPU_API_KEY (and optionally ZHIPU_MODEL), or AI_API_KEY, AI_BASE_URL and AI_MODEL.");
    process.exit(2);
  }

  const report = await evaluate(args);
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);

  process.exit(report.violations.length > 0 || report.unexpectedErrors.length > 0 ? 1 : 0);
}

module.exports = { evaluate, loadCases };

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
