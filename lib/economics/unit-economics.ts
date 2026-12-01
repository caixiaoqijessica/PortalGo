/**
 * Unit economics for a possible paid plan. Pure; no I/O.
 *
 * Two kinds of inputs:
 *  - MEASURED from the run log: cost per run, cache hit share, waste, runs per active user.
 *  - ASSUMED by you: price, payment fees, conversion, fixed costs. Nothing here is a real price:
 *    every default is a placeholder to be replaced. See docs/unit-economics.md.
 *
 * Cost per run is only known when the unit prices in `api_cost_rates` have been filled in. With
 * all-zero rates the measured costs are reported as UNKNOWN (null), never as a free product.
 */

export type CostRates = Record<string, number>;

/** Estimated spend of one run: sum of (call count × unit price). */
export function estimateRunCost(
  apiCalls: Record<string, number> | null | undefined,
  rates: CostRates
): number {
  let total = 0;
  for (const [metric, count] of Object.entries(apiCalls ?? {})) {
    total += Number(count) * (rates[metric] ?? 0);
  }
  return total;
}

export type RunForCost = {
  status: "success" | "degraded" | "failed" | "rejected";
  mode: "live" | "mock";
  cache_hit: boolean;
  api_calls: Record<string, number> | null;
};

export type MeasuredCosts = {
  /** At least one unit price is above zero. When false, every cost below is unknown. */
  ratesConfigured: boolean;
  attempted: number;
  cacheHits: number;
  paidRuns: number;
  completedPaidRuns: number;
  cacheHitShare: number | null;
  totalSpendUsd: number;
  /** Spend ÷ paid runs, failed runs' spend included. */
  avgCostPerPaidRunUsd: number | null;
  /** Spend ÷ completed paid runs: what a DELIVERED list really costs, waste included. */
  avgCostPerCompletedRunUsd: number | null;
  /** Share of spend that went to runs that produced nothing. */
  wasteShare: number | null;
};

export function measureCosts(runs: RunForCost[], rates: CostRates): MeasuredCosts {
  const ratesConfigured = Object.values(rates).some((r) => r > 0);

  const attempted = runs.filter((r) => r.mode === "live" && r.status !== "rejected");
  const cacheHits = attempted.filter((r) => r.cache_hit);
  const paid = attempted.filter((r) => !r.cache_hit);
  const completedPaid = paid.filter(
    (r) => r.status === "success" || r.status === "degraded"
  );

  const spend = (rows: RunForCost[]) =>
    rows.reduce((sum, r) => sum + estimateRunCost(r.api_calls, rates), 0);
  const totalSpend = spend(paid);
  const failedSpend = spend(paid.filter((r) => r.status === "failed"));

  return {
    ratesConfigured,
    attempted: attempted.length,
    cacheHits: cacheHits.length,
    paidRuns: paid.length,
    completedPaidRuns: completedPaid.length,
    cacheHitShare: attempted.length === 0 ? null : cacheHits.length / attempted.length,
    totalSpendUsd: totalSpend,
    avgCostPerPaidRunUsd:
      ratesConfigured && paid.length > 0 ? totalSpend / paid.length : null,
    avgCostPerCompletedRunUsd:
      ratesConfigured && completedPaid.length > 0
        ? totalSpend / completedPaid.length
        : null,
    wasteShare:
      ratesConfigured && totalSpend > 0 ? failedSpend / totalSpend : null,
  };
}

export type ActivityRow = {
  subject_hash: string | null;
  status: RunForCost["status"];
  mode: RunForCost["mode"];
};

/** How much each active subject uses the product (completed live runs per subject). */
export function activityStats(rows: ActivityRow[]): {
  subjects: number;
  completedRuns: number;
  runsPerSubject: number | null;
  repeatSubjects: number;
} {
  const perSubject = new Map<string, number>();
  let completed = 0;
  for (const r of rows) {
    if (r.mode !== "live" || !r.subject_hash) continue;
    if (r.status !== "success" && r.status !== "degraded") continue;
    completed++;
    perSubject.set(r.subject_hash, (perSubject.get(r.subject_hash) ?? 0) + 1);
  }
  return {
    subjects: perSubject.size,
    completedRuns: completed,
    runsPerSubject: perSubject.size === 0 ? null : completed / perSubject.size,
    repeatSubjects: [...perSubject.values()].filter((n) => n >= 2).length,
  };
}

// ---------- the model ----------

export type EconomicsInput = {
  /** Monthly price of the paid plan, USD. ASSUMPTION. */
  priceUsd: number;
  /** Payment processor percentage fee. ASSUMPTION: check your provider. */
  paymentFeePct: number;
  /** Payment processor fixed fee per charge, USD. ASSUMPTION. */
  paymentFixedFeeUsd: number;
  /** Hosting, database, domain, tools per month, USD. ASSUMPTION. */
  fixedMonthlyCostUsd: number;
  /** Monthly active users (free + paying). */
  activeUsersPerMonth: number;
  /** Share of active users who pay, %. ASSUMPTION (haircut stated interest heavily). */
  conversionPct: number;
  /** Completed runs per active user per month. MEASURED. */
  runsPerActiveUserPerMonth: number;
  /** Average spend per paid run, USD. MEASURED (needs api_cost_rates). */
  avgCostPerPaidRunUsd: number;
  /** Share of runs served from cache (free), 0–1. MEASURED. */
  cacheHitShare: number;
  /** Paying users run this many times more than free users. ASSUMPTION. */
  paidUserRunsMultiplier: number;
  /** Share of revenue refunded, %. ASSUMPTION. */
  refundRatePct: number;
};

export type EconomicsOutput = {
  costPerFreeUserUsd: number;
  costPerPayingUserUsd: number;
  netRevenuePerPayingUserUsd: number;
  contributionPerPayingUserUsd: number;
  /** Contribution as a share of the price, %. */
  contributionMarginPct: number;
  payingUsers: number;
  monthlyRevenueUsd: number;
  monthlyProfitUsd: number;
  /**
   * Share of active users who must pay for the whole product (free users' costs and fixed costs
   * included) to break even, %. Null when no conversion can ever cover it at this price.
   * Can exceed 100, which means "not achievable".
   */
  breakEvenConversionPct: number | null;
  breakEvenPayingUsers: number | null;
};

export function computeEconomics(i: EconomicsInput): EconomicsOutput {
  const paidRunShare = 1 - i.cacheHitShare;
  const costPerFree = i.runsPerActiveUserPerMonth * paidRunShare * i.avgCostPerPaidRunUsd;
  const costPerPaying = costPerFree * i.paidUserRunsMultiplier;

  // Fees are charged on every payment; refunds return part of the price.
  const feePerPayment = i.priceUsd * (i.paymentFeePct / 100) + i.paymentFixedFeeUsd;
  const refundPerPayment = i.priceUsd * (i.refundRatePct / 100);
  const netRevenue = i.priceUsd - feePerPayment - refundPerPayment;
  const contribution = netRevenue - costPerPaying;

  const paying = (i.activeUsersPerMonth * i.conversionPct) / 100;
  const free = i.activeUsersPerMonth - paying;
  const profit =
    paying * contribution - free * costPerFree - i.fixedMonthlyCostUsd;

  // profit(c) = N·c·(net − costPay) − N·(1−c)·costFree − fixed = 0, solved for c.
  const n = i.activeUsersPerMonth;
  const denominator = netRevenue - costPerPaying + costPerFree;
  const breakEven =
    n > 0 && denominator > 0
      ? (i.fixedMonthlyCostUsd / n + costPerFree) / denominator
      : null;

  return {
    costPerFreeUserUsd: costPerFree,
    costPerPayingUserUsd: costPerPaying,
    netRevenuePerPayingUserUsd: netRevenue,
    contributionPerPayingUserUsd: contribution,
    contributionMarginPct: i.priceUsd > 0 ? (contribution / i.priceUsd) * 100 : 0,
    payingUsers: paying,
    monthlyRevenueUsd: paying * i.priceUsd,
    monthlyProfitUsd: profit,
    breakEvenConversionPct: breakEven == null ? null : breakEven * 100,
    breakEvenPayingUsers: breakEven == null ? null : breakEven * n,
  };
}

/** Monthly profit for every (price, conversion) pair, everything else held constant. */
export function sensitivity(
  base: EconomicsInput,
  prices: number[],
  conversionsPct: number[]
): { price: number; cells: { conversionPct: number; profitUsd: number }[] }[] {
  return prices.map((price) => ({
    price,
    cells: conversionsPct.map((conversionPct) => ({
      conversionPct,
      profitUsd: computeEconomics({ ...base, priceUsd: price, conversionPct })
        .monthlyProfitUsd,
    })),
  }));
}

/**
 * PLACEHOLDER assumptions: starting points for a calculator, not facts. Replace every one with
 * your provider's real fees and your real plan before relying on an output.
 */
export const PLACEHOLDER_ASSUMPTIONS = {
  priceUsd: 5,
  paymentFeePct: 2.9,
  paymentFixedFeeUsd: 0.3,
  fixedMonthlyCostUsd: 25,
  activeUsersPerMonth: 1000,
  conversionPct: 3,
  paidUserRunsMultiplier: 2,
  refundRatePct: 5,
} as const;

/** Calculator defaults: measured values where we have them, placeholders for the rest. */
export function baseInputFrom(
  measured: MeasuredCosts,
  activity: { runsPerSubject: number | null }
): EconomicsInput {
  return {
    ...PLACEHOLDER_ASSUMPTIONS,
    runsPerActiveUserPerMonth: activity.runsPerSubject ?? 2,
    avgCostPerPaidRunUsd: measured.avgCostPerPaidRunUsd ?? 0,
    cacheHitShare: measured.cacheHitShare ?? 0,
  };
}

// ---------- input parsing for the admin calculator ----------

type Range = { min: number; max: number };

const RANGES: Record<keyof EconomicsInput, Range> = {
  priceUsd: { min: 0, max: 1000 },
  paymentFeePct: { min: 0, max: 30 },
  paymentFixedFeeUsd: { min: 0, max: 5 },
  fixedMonthlyCostUsd: { min: 0, max: 1_000_000 },
  activeUsersPerMonth: { min: 0, max: 10_000_000 },
  conversionPct: { min: 0, max: 100 },
  runsPerActiveUserPerMonth: { min: 0, max: 1000 },
  avgCostPerPaidRunUsd: { min: 0, max: 100 },
  cacheHitShare: { min: 0, max: 1 },
  paidUserRunsMultiplier: { min: 1, max: 20 },
  refundRatePct: { min: 0, max: 100 },
};

/** Take what is valid from the query string and fall back to `base` for the rest. */
export function parseEconomicsInput(
  params: Record<string, string | undefined>,
  base: EconomicsInput
): EconomicsInput {
  const out = { ...base };
  for (const key of Object.keys(RANGES) as (keyof EconomicsInput)[]) {
    const raw = params[key];
    if (raw == null || raw.trim() === "") continue;
    const n = Number(raw);
    const { min, max } = RANGES[key];
    if (Number.isFinite(n) && n >= min && n <= max) out[key] = n;
  }
  return out;
}
