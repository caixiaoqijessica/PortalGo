// Phase 4 pure logic: unit economics, decision gates, survey/price assignment and validation.
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const path = require("node:path");
const lib = path.join(require("../helpers/paths").OUT, "lib");

const E = require(path.join(lib, "economics/unit-economics.js"));
const G = require(path.join(lib, "decisions/gates.js"));
const P = require(path.join(lib, "survey/price.js"));
const SC = require(path.join(lib, "survey/client.js"));
const FT = require(path.join(lib, "feedback/types.js"));
const FS = require(path.join(lib, "feedback/summary.js"));

const { test } = require("node:test");
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const UUID = "123e4567-e89b-42d3-a456-426614174000";

const INPUT = { priceUsd: 5, paymentFeePct: 2.9, paymentFixedFeeUsd: 0.3, fixedMonthlyCostUsd: 25, activeUsersPerMonth: 1000, conversionPct: 3,
  runsPerActiveUserPerMonth: 3, avgCostPerPaidRunUsd: 0.02, cacheHitShare: 0.2, paidUserRunsMultiplier: 2, refundRatePct: 5 };

(async () => {
  await test("estimateRunCost: calls × unit price; unknown metrics free; null calls zero", () => {
    const rates = { zhipu_chat: 0.001, google_geocode: 0.005, compute_seconds: 0.0001 };
    assert.ok(near(E.estimateRunCost({ zhipu_chat: 2, google_geocode: 3, compute_seconds: 40, mystery: 99 }, rates), 0.002 + 0.015 + 0.004));
    assert.equal(E.estimateRunCost(null, rates), 0); assert.equal(E.estimateRunCost({}, rates), 0);
  });
  const run = (o) => ({ status: "success", mode: "live", cache_hit: false, api_calls: { zhipu_chat: 1 }, ...o });
  await test("measureCosts with all-zero rates: costs are UNKNOWN (null), never reported as free", () => {
    const m = E.measureCosts([run({}), run({})], { zhipu_chat: 0, compute_seconds: 0 });
    assert.equal(m.ratesConfigured, false); assert.equal(m.avgCostPerPaidRunUsd, null); assert.equal(m.avgCostPerCompletedRunUsd, null); assert.equal(m.wasteShare, null);
    assert.equal(m.paidRuns, 2, "counts still available");
    assert.equal(E.measureCosts([], {}).ratesConfigured, false);
  });
  await test("measureCosts: excludes cache hits, refusals and demo runs; includes failed spend; computes waste and cache share", () => {
    const rates = { zhipu_chat: 0.01 };
    const m = E.measureCosts([run({}), run({ status: "degraded" }), run({ status: "failed" }), run({ cache_hit: true, api_calls: {} }), run({ status: "rejected", api_calls: {} }), run({ mode: "mock" })], rates);
    assert.equal(m.attempted, 4); assert.equal(m.cacheHits, 1); assert.equal(m.paidRuns, 3); assert.equal(m.completedPaidRuns, 2);
    assert.ok(near(m.totalSpendUsd, 0.03)); assert.ok(near(m.avgCostPerPaidRunUsd, 0.01)); assert.ok(near(m.avgCostPerCompletedRunUsd, 0.015));
    assert.ok(near(m.wasteShare, 1 / 3)); assert.ok(near(m.cacheHitShare, 0.25));
  });
  await test("activityStats: completed live runs per subject; repeat subjects; anonymous rows without an id ignored", () => {
    const rows = [{ subject_hash: "a", status: "success", mode: "live" }, { subject_hash: "a", status: "degraded", mode: "live" }, { subject_hash: "b", status: "success", mode: "live" },
      { subject_hash: "b", status: "failed", mode: "live" }, { subject_hash: "c", status: "success", mode: "mock" }, { subject_hash: null, status: "success", mode: "live" }];
    const s = E.activityStats(rows); assert.equal(s.subjects, 2); assert.equal(s.completedRuns, 3); assert.equal(s.repeatSubjects, 1); assert.ok(near(s.runsPerSubject, 1.5));
    assert.equal(E.activityStats([]).runsPerSubject, null);
  });

  await test("computeEconomics: matches the hand-computed example in docs/unit-economics.md", () => {
    const o = E.computeEconomics(INPUT);
    assert.ok(near(o.costPerFreeUserUsd, 0.048)); assert.ok(near(o.costPerPayingUserUsd, 0.096)); assert.ok(near(o.netRevenuePerPayingUserUsd, 4.305));
    assert.ok(near(o.contributionPerPayingUserUsd, 4.209)); assert.ok(near(o.contributionMarginPct, 84.18, 0.01));
    assert.ok(near(o.payingUsers, 30)); assert.ok(near(o.monthlyRevenueUsd, 150)); assert.ok(near(o.monthlyProfitUsd, 54.71, 0.01));
    assert.ok(near(o.breakEvenConversionPct, 1.7148, 0.001)); assert.ok(near(o.breakEvenPayingUsers, 17.148, 0.01));
  });
  await test("identity: profit at the break-even conversion is ~0 (for several inputs)", () => {
    for (const over of [{}, { priceUsd: 3 }, { priceUsd: 12, fixedMonthlyCostUsd: 400 }, { avgCostPerPaidRunUsd: 0.2 }, { cacheHitShare: 0 }, { refundRatePct: 20 }]) {
      const base = { ...INPUT, ...over }; const o = E.computeEconomics(base);
      if (o.breakEvenConversionPct == null) continue;
      const at = E.computeEconomics({ ...base, conversionPct: o.breakEvenConversionPct });
      assert.ok(Math.abs(at.monthlyProfitUsd) < 1e-6, JSON.stringify(over) + " -> " + at.monthlyProfitUsd);
    }
  });
  await test("no solution when a payer loses money or there are no users; zero price handled", () => {
    assert.equal(E.computeEconomics({ ...INPUT, priceUsd: 0.3 }).breakEvenConversionPct, null, "price below the fixed fee");
    assert.equal(E.computeEconomics({ ...INPUT, activeUsersPerMonth: 0 }).breakEvenConversionPct, null);
    const free = E.computeEconomics({ ...INPUT, priceUsd: 0 }); assert.equal(free.contributionMarginPct, 0); assert.ok(free.monthlyProfitUsd < 0);
    const huge = E.computeEconomics({ ...INPUT, fixedMonthlyCostUsd: 100000 }); assert.ok(huge.breakEvenConversionPct > 100, "can exceed 100 = not achievable");
  });
  await test("fees and refunds reduce net revenue; heavier payers reduce contribution; more cache = lower cost", () => {
    const o = E.computeEconomics(INPUT);
    assert.ok(E.computeEconomics({ ...INPUT, paymentFeePct: 10 }).netRevenuePerPayingUserUsd < o.netRevenuePerPayingUserUsd);
    assert.ok(E.computeEconomics({ ...INPUT, refundRatePct: 30 }).netRevenuePerPayingUserUsd < o.netRevenuePerPayingUserUsd);
    assert.ok(E.computeEconomics({ ...INPUT, paidUserRunsMultiplier: 10 }).contributionPerPayingUserUsd < o.contributionPerPayingUserUsd);
    assert.ok(E.computeEconomics({ ...INPUT, cacheHitShare: 0.9 }).costPerFreeUserUsd < o.costPerFreeUserUsd);
  });
  await test("sensitivity: grid shape; profit rises with conversion and with price", () => {
    const grid = E.sensitivity(INPUT, [3, 5, 8], [1, 3, 5]);
    assert.equal(grid.length, 3); assert.equal(grid[0].cells.length, 3);
    for (const row of grid) for (let i = 1; i < row.cells.length; i++) assert.ok(row.cells[i].profitUsd > row.cells[i - 1].profitUsd);
    assert.ok(grid[2].cells[1].profitUsd > grid[0].cells[1].profitUsd);
    assert.ok(near(grid[1].cells[1].profitUsd, E.computeEconomics(INPUT).monthlyProfitUsd));
  });
  await test("parseEconomicsInput: takes valid values, ignores blank/invalid/out-of-range", () => {
    const o = E.parseEconomicsInput({ priceUsd: "8", conversionPct: "250", paymentFeePct: "abc", fixedMonthlyCostUsd: "", cacheHitShare: "0.5", paidUserRunsMultiplier: "0.5", refundRatePct: "-1", activeUsersPerMonth: "2000" }, INPUT);
    assert.equal(o.priceUsd, 8); assert.equal(o.conversionPct, 3); assert.equal(o.paymentFeePct, 2.9); assert.equal(o.fixedMonthlyCostUsd, 25);
    assert.equal(o.cacheHitShare, 0.5); assert.equal(o.paidUserRunsMultiplier, 2, "min is 1"); assert.equal(o.refundRatePct, 5); assert.equal(o.activeUsersPerMonth, 2000);
    assert.deepEqual(E.parseEconomicsInput({}, INPUT), INPUT);
  });
  await test("baseInputFrom: measured where known, placeholders otherwise; unknown cost stays 0 (and is flagged by ratesConfigured)", () => {
    const m = E.measureCosts([run({})], { zhipu_chat: 0 });
    const b = E.baseInputFrom(m, { runsPerSubject: null });
    assert.equal(b.avgCostPerPaidRunUsd, 0); assert.equal(b.runsPerActiveUserPerMonth, 2); assert.equal(b.priceUsd, E.PLACEHOLDER_ASSUMPTIONS.priceUsd); assert.equal(m.ratesConfigured, false);
  });

  const lists = (n, subject, over = {}) => Array.from({ length: n }, () => ({ subject_hash: subject, status: "success", mode: "live", ...over }));
  const subjects = (count, repeaters) => Array.from({ length: count }, (_, i) => lists(i < repeaters ? 2 : 1, "s" + i)).flat();
  await test("repeat use: minimum sample, threshold boundary, and what is excluded", () => {
    assert.equal(G.repeatUseGate(subjects(49, 49)).status, "insufficient_data", "100 % repeat but only 49 users");
    assert.equal(G.repeatUseGate(subjects(50, 9)).status, "not_met"); assert.equal(G.repeatUseGate(subjects(50, 10)).status, "met", "exactly 20 %");
    const g = G.repeatUseGate([...subjects(50, 10), ...lists(5, "x", { mode: "mock" }), ...lists(5, "y", { status: "failed" }), ...lists(5, null)]);
    assert.equal(g.n, 50, "demo runs, failures and subject-less rows don't count"); assert.equal(g.value, "20%");
    assert.equal(G.repeatUseGate([]).value, "—"); assert.equal(G.repeatUseGate([]).status, "insufficient_data");
  });
  await test("remote opens: per 100 lists, boundary, minimum sample, unavailable counter", () => {
    assert.equal(G.remoteOpensGate(3, 29).status, "insufficient_data"); assert.equal(G.remoteOpensGate(3, 30).status, "met", "10 per 100 exactly");
    assert.equal(G.remoteOpensGate(2, 30).status, "not_met"); assert.equal(G.remoteOpensGate(15, 100).value, "15 per 100");
    const off = G.remoteOpensGate(null, 500); assert.equal(off.status, "insufficient_data"); assert.match(off.note, /unavailable/);
    assert.equal(G.remoteOpensGate(0, 0).status, "insufficient_data");
  });
  await test("stated demand: needs ≥ 5 triaged items; unknown is not zero", () => {
    assert.equal(G.accountsDemandGate(null).status, "insufficient_data"); assert.equal(G.accountsDemandGate(4).status, "not_met"); assert.equal(G.accountsDemandGate(5).status, "met");
  });

  const pmfRows = (very, somewhat, not, gone = 0) => [...Array(very).fill("very"), ...Array(somewhat).fill("somewhat"), ...Array(not).fill("not"), ...Array(gone).fill("no_longer_use")].map((answer) => ({ type: "pmf", answer, price_point_usd: null }));
  await test("PMF: 40 % very-disappointed over ≥ 40 answers; 'no longer use' and other types excluded", () => {
    assert.equal(G.pmfGate(pmfRows(39, 0, 0)).status, "insufficient_data");
    assert.equal(G.pmfGate(pmfRows(16, 14, 10)).status, "met", "16/40 = 40 %"); assert.equal(G.pmfGate(pmfRows(15, 15, 10)).status, "not_met");
    const withNoise = G.pmfGate([...pmfRows(16, 14, 10, 50), { type: "price_interest", answer: "yes", price_point_usd: 5 }]);
    assert.equal(withNoise.n, 40); assert.equal(withNoise.status, "met");
    assert.equal(G.pmfGate([]).value, "—");
  });
  const priceRows = (price, yes, maybe, no) => [...Array(yes).fill("yes"), ...Array(maybe).fill("maybe"), ...Array(no).fill("no")].map((answer) => ({ type: "price_interest", answer, price_point_usd: price }));
  await test("price table groups by price point, sorted, ignoring junk", () => {
    const t = G.priceInterestTable([...priceRows(8, 1, 1, 8), ...priceRows(3, 5, 5, 20), { type: "price_interest", answer: "dunno", price_point_usd: 5 }, { type: "price_interest", answer: "yes", price_point_usd: null }, { type: "pmf", answer: "very", price_point_usd: 3 }]);
    assert.deepEqual(t.map((r) => r.priceUsd), [3, 8]); assert.equal(t[0].n, 30); assert.equal(t[0].yes, 5); assert.ok(near(t[0].yesPct, 16.667, 0.01)); assert.equal(t[1].n, 10);
  });
  await test("price gate: judged at ONE target price; ≥ 10 % yes over ≥ 30 answers", () => {
    const t = G.priceInterestTable([...priceRows(3, 6, 4, 20), ...priceRows(5, 2, 8, 20), ...priceRows(8, 1, 0, 9)]);
    assert.equal(G.priceGate(t, 3).status, "met", "6/30 = 20 %"); assert.equal(G.priceGate(t, 5).status, "not_met", "2/30 = 6.7 %");
    assert.equal(G.priceGate(t, 8).status, "insufficient_data", "only 10 answers at $8 even though 10 % said yes");
    assert.equal(G.priceGate(t, null).status, "insufficient_data"); assert.equal(G.priceGate(t, 99).status, "insufficient_data");
    assert.equal(G.priceGate(G.priceInterestTable(priceRows(4, 3, 0, 27)), 4).status, "met", "exactly 10 %");
  });
  await test("waitlist: ≥ 25 signups; unknown is not zero", () => {
    assert.equal(G.waitlistGate(null).status, "insufficient_data"); assert.equal(G.waitlistGate(24).status, "not_met"); assert.equal(G.waitlistGate(25).status, "met");
  });
  await test("economics gate: needs costs AND stated interest; margin ≥ 50 % and break-even ≤ 30 % of stated yes", () => {
    const good = E.computeEconomics(INPUT); // margin 84 %, break-even 1.71 %
    assert.equal(G.economicsGate(null, 10).status, "insufficient_data"); assert.equal(G.economicsGate(good, null).status, "insufficient_data");
    assert.equal(G.economicsGate(good, 10).status, "met", "plausible conversion 3 % ≥ 1.71 %");
    assert.equal(G.economicsGate(good, 5).status, "not_met", "plausible 1.5 % < 1.71 %");
    assert.equal(G.economicsGate({ ...good, contributionMarginPct: 49 }, 50).status, "not_met", "thin margin fails even with huge interest");
    assert.equal(G.economicsGate({ ...good, breakEvenConversionPct: null }, 50).status, "not_met", "never breaks even");
  });
  await test("summarizeGates: collecting > not yet > passed, with blockers named", () => {
    const g = (status, label = status) => ({ id: label, label, metric: "", threshold: "", value: "", n: 0, minN: 0, status });
    assert.deepEqual(G.summarizeGates([g("met"), g("met")]), { met: 2, total: 2, verdict: "gate_passed", blockers: [] });
    const mixed = G.summarizeGates([g("met", "a"), g("not_met", "b"), g("insufficient_data", "c")]);
    assert.equal(mixed.verdict, "collecting_evidence", "can't call it 'not yet' while data is missing"); assert.deepEqual(mixed.blockers, ["b", "c"]);
    assert.equal(G.summarizeGates([g("met"), g("not_met")]).verdict, "not_yet");
    assert.equal(G.summarizeGates([]).verdict, "collecting_evidence", "zero gates is no evidence, not a pass");
  });
  await test("thresholds are the documented ones (a change must be deliberate)", () => {
    assert.deepEqual(G.THRESHOLDS, { repeatUsePct: 20, repeatUseMinSubjects: 50, remoteOpensPer100: 10, remoteOpensMinCompletedRuns: 30, accountsFeedbackItems: 5, pmfVeryPct: 40, pmfMinResponses: 40, priceYesPct: 10, priceMinResponses: 30, waitlistSignups: 25, contributionMarginPct: 50, statedToActualFactor: 0.3 });
  });

  await test("parsePricePoints: clean, dedupe, sort, bounds, cap, rounding", () => {
    assert.deepEqual(P.parsePricePoints("8, 3,5,3"), [3, 5, 8]); assert.deepEqual(P.parsePricePoints(undefined), []); assert.deepEqual(P.parsePricePoints(""), []);
    assert.deepEqual(P.parsePricePoints("0.1, 600, abc, -3, 4.999, 2"), [2, 5], "junk and out-of-range dropped, 4.999 -> 5");
    assert.equal(P.parsePricePoints("1,2,3,4,5,6,7,8,9").length, 6, "capped"); assert.deepEqual(P.parsePricePoints("0.5, 500"), [0.5, 500]);
  });
  await test("surveyEnabled parsing: off unless explicitly on", () => {
    for (const v of ["true", "1", "ON", " yes "]) assert.equal(P.surveyEnabled({ SURVEY_ENABLED: v }), true, v);
    for (const v of [undefined, "", "false", "0", "enabled", "maybe"]) assert.equal(P.surveyEnabled({ SURVEY_ENABLED: v }), false, String(v));
  });
  await test("pricePointFor: deterministic, one of the points, roughly uniform, null when none", () => {
    const pts = [3, 5, 8]; assert.equal(P.pricePointFor([], "x"), null);
    const hashes = Array.from({ length: 30000 }, (_, i) => createHmac("sha256", "k").update(String(i)).digest("hex"));
    const counts = new Map(); for (const h of hashes) { const p = P.pricePointFor(pts, h); assert.ok(pts.includes(p)); assert.equal(p, P.pricePointFor(pts, h)); counts.set(p, (counts.get(p) ?? 0) + 1); }
    for (const p of pts) assert.ok(Math.abs(counts.get(p) / hashes.length - 1 / 3) < 0.02, `${p}: ${counts.get(p)}`);
    assert.equal(P.pricePointFor([5], hashes[0]), 5);
  });
  await test("survey eligibility helpers: experience buckets and the 30-day cooldown", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 20].map(SC.bucketFor), ["first", "first", "few", "few", "many", "many"]);
    const now = 10_000_000_000, day = 86_400_000;
    assert.equal(SC.cooldownActive(null, now), false); assert.equal(SC.cooldownActive(now - day, now), true); assert.equal(SC.cooldownActive(now - 29 * day, now), true);
    assert.equal(SC.cooldownActive(now - 30 * day, now), false, "exactly 30 days: allowed again"); assert.equal(SC.cooldownActive(now - 90 * day, now), false);
  });

  const fb = (o) => FT.parseFeedback({ visitorId: UUID, ...o });
  await test("pmf: known answer + experience required; optional benefit text is cleaned", () => {
    const ok = fb({ type: "pmf", answer: "very", experience: "few", comment: "  saves\n me time  ", itineraryId: "123e4567-e89b-42d3-a456-426614174999" });
    assert.equal(ok.ok, true); assert.equal(ok.value.comment, "saves me time"); assert.equal(ok.value.experience, "few");
    for (const bad of [{ answer: "love" }, { answer: undefined }, { experience: "lots" }, { experience: undefined }]) assert.equal(fb({ type: "pmf", answer: "very", experience: "few", ...bad }).ok, false, JSON.stringify(bad));
    assert.ok(!("itineraryId" in fb({ type: "pmf", answer: "not", experience: "first", itineraryId: "nope" }).value), "invalid list id dropped, not an error");
  });
  await test("price_interest: yes/maybe/no, a price within bounds with ≤ 2 decimals, experience", () => {
    const base = { type: "price_interest", answer: "yes", experience: "many", pricePointUsd: 5 };
    assert.equal(fb(base).ok, true); assert.equal(fb({ ...base, pricePointUsd: 0.5 }).ok, true); assert.equal(fb({ ...base, pricePointUsd: 7.25 }).ok, true);
    for (const bad of [{ answer: "sure" }, { pricePointUsd: 0.49 }, { pricePointUsd: 501 }, { pricePointUsd: "5" }, { pricePointUsd: 5.123 }, { pricePointUsd: NaN }, { pricePointUsd: undefined }, { experience: "x" }]) assert.equal(fb({ ...base, ...bad }).ok, false, JSON.stringify(bad));
  });
  await test("survey answers never carry triage fields or unknown columns", () => {
    const v = fb({ type: "pmf", answer: "very", experience: "few", status: "actioned", theme: "x", price_point_usd: 9 }).value;
    for (const k of ["status", "theme", "price_point_usd"]) assert.ok(!(k in v), k);
  });
  await test("summarizeFeedback tolerates the new types (counted by type, not mixed into ratings)", () => {
    const s = FS.summarizeFeedback([{ type: "pmf", rating: null, reasons: [], reason: null, kept_count: null, total_count: null, status: "new" }, { type: "price_interest", rating: null, reasons: [], reason: null, kept_count: null, total_count: null, status: "new" }]);
    assert.equal(s.byType.pmf, 1); assert.equal(s.byType.price_interest, 1); assert.equal(s.thumbsUp + s.thumbsDown, 0);
  });

})();
