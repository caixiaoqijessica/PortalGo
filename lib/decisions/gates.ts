/**
 * Decision gates: the evidence required before building user accounts or payments.
 *
 * A gate is a metric, a threshold and a minimum sample size. "Met" needs BOTH the threshold and
 * enough data; with too little data the status is `insufficient_data`, never a guess.
 *
 * The thresholds below are PROPOSALS, chosen to be agreed and written down BEFORE looking at the
 * numbers (otherwise they get fitted to whatever the data says). Change them in one commit with
 * a note in the decision record. Passing every gate means "worth a serious look", not "build it".
 * See docs/decisions/0001-user-accounts.md and 0002-payments-and-pricing.md.
 *
 * Pure; no I/O.
 */
import type { EconomicsOutput } from "../economics/unit-economics";

export type GateStatus = "met" | "not_met" | "insufficient_data";

export type Gate = {
  id: string;
  label: string;
  /** What is measured, in plain words. */
  metric: string;
  /** The rule, e.g. "≥ 20%". */
  threshold: string;
  /** The current value, formatted ("—" when unknown). */
  value: string;
  /** Sample size behind the value. */
  n: number;
  /** Minimum sample before the status can be trusted. */
  minN: number;
  status: GateStatus;
  note?: string;
};

export const THRESHOLDS = {
  /** Accounts: share of active subjects who come back for a second completed run. */
  repeatUsePct: 20,
  repeatUseMinSubjects: 50,
  /** Accounts: lists opened somewhere other than where they were made, per 100 completed runs. */
  remoteOpensPer100: 10,
  remoteOpensMinCompletedRuns: 30,
  /** Accounts: feedback items triaged under the "accounts" theme. */
  accountsFeedbackItems: 5,
  /** Payments: "very disappointed" share (Sean Ellis test). */
  pmfVeryPct: 40,
  pmfMinResponses: 40,
  /** Payments: share answering "yes, I'd pay" at the target price. */
  priceYesPct: 10,
  priceMinResponses: 30,
  /** Payments: people who gave an email to hear about a paid plan. */
  waitlistSignups: 25,
  /** Payments: contribution margin per paying user at the target price. */
  contributionMarginPct: 50,
  /** Stated "yes" overstates real purchases; assume this fraction would actually convert. */
  statedToActualFactor: 0.3,
} as const;

const pct = (n: number) => `${Math.round(n * 10) / 10}%`;

function statusFor(met: boolean, n: number, minN: number): GateStatus {
  if (n < minN) return "insufficient_data";
  return met ? "met" : "not_met";
}

// ---------- accounts ----------

export type RepeatUseRow = {
  subject_hash: string | null;
  status: string;
  mode: string;
};

export function repeatUseGate(rows: RepeatUseRow[]): Gate {
  const perSubject = new Map<string, number>();
  for (const r of rows) {
    if (r.mode !== "live" || !r.subject_hash) continue;
    if (r.status !== "success" && r.status !== "degraded") continue;
    perSubject.set(r.subject_hash, (perSubject.get(r.subject_hash) ?? 0) + 1);
  }
  const subjects = perSubject.size;
  const repeat = [...perSubject.values()].filter((n) => n >= 2).length;
  const value = subjects === 0 ? null : (100 * repeat) / subjects;

  return {
    id: "accounts.repeat_use",
    label: "People come back",
    metric: "Share of active users (by email or browser) with 2+ completed lists in 28 days",
    threshold: `≥ ${THRESHOLDS.repeatUsePct}%`,
    value: value == null ? "—" : pct(value),
    n: subjects,
    minN: THRESHOLDS.repeatUseMinSubjects,
    status: statusFor(value != null && value >= THRESHOLDS.repeatUsePct, subjects, THRESHOLDS.repeatUseMinSubjects),
    note:
      "A person who uses a second device or clears storage counts as two users, which understates this.",
  };
}

export function remoteOpensGate(
  remoteOpens: number | null,
  completedRuns: number
): Gate {
  const available = remoteOpens != null;
  const per100 =
    available && completedRuns > 0 ? (100 * remoteOpens) / completedRuns : null;
  return {
    id: "accounts.remote_opens",
    label: "Lists need to follow people",
    metric: "Lists opened in a browser that didn't create them, per 100 completed lists (28 days)",
    threshold: `≥ ${THRESHOLDS.remoteOpensPer100} per 100`,
    value: per100 == null ? "—" : `${Math.round(per100 * 10) / 10} per 100`,
    n: completedRuns,
    minN: THRESHOLDS.remoteOpensMinCompletedRuns,
    status: available
      ? statusFor(per100 != null && per100 >= THRESHOLDS.remoteOpensPer100, completedRuns, THRESHOLDS.remoteOpensMinCompletedRuns)
      : "insufficient_data",
    note: available
      ? "Includes shared links opened by other people, which also shows share demand."
      : "The counter is unavailable (Firestore not configured or unreachable).",
  };
}

export function accountsDemandGate(count: number | null): Gate {
  return {
    id: "accounts.stated_demand",
    label: "Users ask for it",
    metric: 'Feedback items you triaged with the theme "accounts" (90 days)',
    threshold: `≥ ${THRESHOLDS.accountsFeedbackItems} items`,
    value: count == null ? "—" : String(count),
    n: count ?? 0,
    minN: 0,
    status:
      count == null
        ? "insufficient_data"
        : count >= THRESHOLDS.accountsFeedbackItems
          ? "met"
          : "not_met",
    note: "Depends on tagging suggestions in /admin/feedback; untagged feedback isn't counted.",
  };
}

// ---------- payments ----------

export type SurveyAnswerRow = {
  type: string;
  answer: string | null;
  price_point_usd: number | null;
};

export function pmfGate(rows: SurveyAnswerRow[]): Gate {
  const answers = rows.filter(
    (r) => r.type === "pmf" && ["very", "somewhat", "not"].includes(r.answer ?? "")
  );
  const very = answers.filter((r) => r.answer === "very").length;
  const value = answers.length === 0 ? null : (100 * very) / answers.length;

  return {
    id: "payments.pmf",
    label: "People would miss it",
    metric: '"Very disappointed" if they could no longer use PortalGo (people who no longer use it are excluded)',
    threshold: `≥ ${THRESHOLDS.pmfVeryPct}%`,
    value: value == null ? "—" : pct(value),
    n: answers.length,
    minN: THRESHOLDS.pmfMinResponses,
    status: statusFor(value != null && value >= THRESHOLDS.pmfVeryPct, answers.length, THRESHOLDS.pmfMinResponses),
    note: "Read it with the experience split: first-time users can't say how much they'd miss it.",
  };
}

export type PriceRow = {
  priceUsd: number;
  n: number;
  yes: number;
  maybe: number;
  no: number;
  yesPct: number | null;
};

export function priceInterestTable(rows: SurveyAnswerRow[]): PriceRow[] {
  const byPrice = new Map<number, { yes: number; maybe: number; no: number }>();
  for (const r of rows) {
    if (r.type !== "price_interest" || r.price_point_usd == null) continue;
    if (!["yes", "maybe", "no"].includes(r.answer ?? "")) continue;
    const entry = byPrice.get(r.price_point_usd) ?? { yes: 0, maybe: 0, no: 0 };
    entry[r.answer as "yes" | "maybe" | "no"]++;
    byPrice.set(r.price_point_usd, entry);
  }
  return [...byPrice.entries()]
    .map(([priceUsd, e]) => {
      const n = e.yes + e.maybe + e.no;
      return { priceUsd, n, ...e, yesPct: n === 0 ? null : (100 * e.yes) / n };
    })
    .sort((a, b) => a.priceUsd - b.priceUsd);
}

export function priceGate(table: PriceRow[], targetPriceUsd: number | null): Gate {
  const row = targetPriceUsd == null ? undefined : table.find((r) => r.priceUsd === targetPriceUsd);
  const n = row?.n ?? 0;
  const value = row?.yesPct ?? null;
  return {
    id: "payments.price_interest",
    label: "Some would pay",
    metric:
      targetPriceUsd == null
        ? "Share answering \"yes, I'd pay\" at your target price (no target chosen)"
        : `Share answering "yes, I'd pay" at $${targetPriceUsd}/month`,
    threshold: `≥ ${THRESHOLDS.priceYesPct}%`,
    value: value == null ? "—" : pct(value),
    n,
    minN: THRESHOLDS.priceMinResponses,
    status:
      targetPriceUsd == null
        ? "insufficient_data"
        : statusFor(value != null && value >= THRESHOLDS.priceYesPct, n, THRESHOLDS.priceMinResponses),
    note: "Stated willingness to pay overstates real purchases; the waitlist and the economics gate below correct for that.",
  };
}

export function waitlistGate(count: number | null): Gate {
  return {
    id: "payments.waitlist",
    label: "People act, not just answer",
    metric: "People who gave an email to hear about a paid plan",
    threshold: `≥ ${THRESHOLDS.waitlistSignups} signups`,
    value: count == null ? "—" : String(count),
    n: count ?? 0,
    minN: 0,
    status:
      count == null
        ? "insufficient_data"
        : count >= THRESHOLDS.waitlistSignups
          ? "met"
          : "not_met",
    note: "An email costs the user something; it is a stronger signal than a survey answer.",
  };
}

/**
 * Do the numbers work at the target price? Needs measured costs and a stated-interest figure.
 * Passes when the margin per paying user is healthy AND the conversion needed to break even is
 * no more than the fraction of stated "yes" that we assume would really pay.
 */
export function economicsGate(
  economics: EconomicsOutput | null,
  statedYesPct: number | null
): Gate {
  const base = {
    id: "payments.economics",
    label: "The numbers work",
    metric: "Contribution margin per paying user, and break-even conversion vs plausible conversion",
    threshold: `margin ≥ ${THRESHOLDS.contributionMarginPct}% and break-even ≤ ${THRESHOLDS.statedToActualFactor * 100}% of stated yes`,
    n: 0,
    minN: 0,
  };

  if (!economics || statedYesPct == null) {
    return {
      ...base,
      value: "—",
      status: "insufficient_data",
      note: "Needs unit prices in api_cost_rates (so cost per run is known) and price-survey answers at the target price.",
    };
  }

  const plausible = statedYesPct * THRESHOLDS.statedToActualFactor;
  const margin = economics.contributionMarginPct;
  const breakEven = economics.breakEvenConversionPct;
  const met =
    margin >= THRESHOLDS.contributionMarginPct &&
    breakEven != null &&
    breakEven <= plausible;

  return {
    ...base,
    value: `margin ${pct(margin)}; break-even ${breakEven == null ? "never" : pct(breakEven)} vs plausible ${pct(plausible)}`,
    status: met ? "met" : "not_met",
    note: "Uses the assumptions on /admin/economics; change them there and re-check.",
  };
}

// ---------- roll-up ----------

export type DecisionVerdict = "collecting_evidence" | "not_yet" | "gate_passed";

export function summarizeGates(gates: Gate[]): {
  met: number;
  total: number;
  verdict: DecisionVerdict;
  blockers: string[];
} {
  const met = gates.filter((g) => g.status === "met").length;
  const blockers = gates.filter((g) => g.status !== "met").map((g) => g.label);
  let verdict: DecisionVerdict;
  // No gates at all is "no evidence", never a vacuous pass.
  if (gates.length === 0 || gates.some((g) => g.status === "insufficient_data")) verdict = "collecting_evidence";
  else if (met === gates.length) verdict = "gate_passed";
  else verdict = "not_yet";
  return { met, total: gates.length, verdict, blockers };
}
