/**
 * Scoring for the golden-set evaluation. Pure; no I/O.
 *
 * A case is scored on the PLACE NAMES the extraction step returns, compared with the names a
 * careful human would extract from the same source text.
 *
 *   precision = correct names returned ÷ names returned      (how much of what we show is right)
 *   recall    = correct names returned ÷ names expected       (how much of what's there we found)
 *   hallucination rate = names returned that aren't expected ÷ names returned
 *
 * Names are compared after normalisation (case, accents, typographic quotes, spacing), and an
 * expected place may list aliases.
 */

/**
 * Lower-case, strip accents, unify quotes and collapse whitespace. CJK text is unchanged: the
 * decomposition that exposes Latin accents also splits kana voicing marks (バ → ハ + ゙), so the
 * result is recomposed with NFC before returning.
 */
function normalizeName(name) {
  return String(name ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .normalize("NFC")
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function expectedEntries(expected) {
  return (expected ?? []).map((entry) =>
    typeof entry === "string"
      ? { name: entry, keys: new Set([normalizeName(entry)]) }
      : {
          name: entry.name,
          keys: new Set([entry.name, ...(entry.aliases ?? [])].map(normalizeName)),
        }
  );
}

/** Compare one case's returned names with its expected places. */
function scoreCase({ expected = [], returned = [], expectError = null, errorCode = null }) {
  // Cases that must fail with a specific error code.
  if (expectError) {
    const pass = errorCode === expectError;
    return {
      kind: "error",
      pass,
      expectedError: expectError,
      errorCode,
      tp: 0,
      fp: 0,
      fn: 0,
      precision: pass ? 1 : 0,
      recall: pass ? 1 : 0,
      returned: [],
      missed: [],
      extra: [],
    };
  }

  const entries = expectedEntries(expected);
  const matched = new Set();
  const extra = [];
  const seen = new Set();

  for (const name of returned) {
    const key = normalizeName(name);
    if (seen.has(key)) continue; // a name returned twice is still one name
    seen.add(key);
    const hit = entries.findIndex((e, i) => !matched.has(i) && e.keys.has(key));
    if (hit >= 0) matched.add(hit);
    else extra.push(name);
  }

  const tp = matched.size;
  const fp = extra.length;
  const fn = entries.length - tp;
  const returnedCount = tp + fp;

  return {
    kind: "places",
    // A run that was expected to produce places but failed outright scores zero recall.
    pass: fp === 0 && fn === 0 && errorCode === null,
    tp,
    fp,
    fn,
    precision: returnedCount === 0 ? (entries.length === 0 ? 1 : 0) : tp / returnedCount,
    recall: entries.length === 0 ? 1 : tp / entries.length,
    returned,
    missed: entries.filter((_, i) => !matched.has(i)).map((e) => e.name),
    extra,
    errorCode,
  };
}

/** Micro-averaged metrics over cases (sums of tp/fp/fn, so big cases count for more). */
function aggregate(results) {
  const gated = results.filter((r) => r.kind === "places");
  const tp = gated.reduce((n, r) => n + r.tp, 0);
  const fp = gated.reduce((n, r) => n + r.fp, 0);
  const fn = gated.reduce((n, r) => n + r.fn, 0);

  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  return {
    cases: results.length,
    placeCases: gated.length,
    errorCases: results.length - gated.length,
    passed: results.filter((r) => r.pass).length,
    exactMatchRate: results.length === 0 ? 1 : results.filter((r) => r.pass).length / results.length,
    tp,
    fp,
    fn,
    precision,
    recall,
    f1,
    hallucinationRate: tp + fp === 0 ? 0 : fp / (tp + fp),
  };
}

/** Compare aggregate metrics with thresholds; returns the list of violated rules. */
function checkThresholds(metrics, thresholds) {
  const violations = [];
  const min = (name, value, limit) => {
    if (limit != null && value < limit) {
      violations.push(`${name} ${value.toFixed(3)} is below the minimum ${limit}`);
    }
  };
  min("precision", metrics.precision, thresholds.minPrecision);
  min("recall", metrics.recall, thresholds.minRecall);
  min("f1", metrics.f1, thresholds.minF1);
  min("exact-match rate", metrics.exactMatchRate, thresholds.minExactMatchRate);
  if (
    thresholds.maxHallucinationRate != null &&
    metrics.hallucinationRate > thresholds.maxHallucinationRate
  ) {
    violations.push(
      `hallucination rate ${metrics.hallucinationRate.toFixed(3)} is above the maximum ${thresholds.maxHallucinationRate}`
    );
  }
  return violations;
}

module.exports = { normalizeName, scoreCase, aggregate, checkThresholds };
