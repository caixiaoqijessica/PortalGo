/**
 * Experiment results: per-arm statistics and the tests used to read them. Pure; no I/O.
 *
 * This is decision SUPPORT, not an automatic verdict. At prototype traffic most experiments will
 * not reach significance: the page says so and reports how many runs a decision would need.
 */
import type { ExperimentKey } from "./definitions";
import { percentile } from "../observability/stats";

export type RunForAnalysis = {
  created_at: string;
  status: "success" | "degraded" | "failed" | "rejected";
  mode: "live" | "mock";
  cache_hit: boolean;
  used_vision: boolean;
  total_ms: number;
  places_extracted: number | null;
  itinerary_id: string | null;
  experiments: Record<string, { variant: string } | undefined> | null;
};

export type QualitySignal = {
  type: string;
  itinerary_id: string | null;
  rating: "up" | "down" | null;
  kept_count: number | null;
  total_count: number | null;
};

export type ArmStats = {
  n: number;
  completed: number;
  clean: number;
  rejected: number;
  completionPct: number | null;
  cleanPct: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  avgPlaces: number | null;
  thumbsUp: number;
  thumbsDown: number;
  thumbsUpPct: number | null;
  /** Mean share of extracted places the user kept at export (0–100). */
  keptPct: number | null;
  keptSamples: number;
};

// ---------- statistics ----------

export type ProportionTest = {
  pControl: number;
  pTreatment: number;
  /** treatment − control, in absolute proportion points (0.05 = +5 points). */
  diff: number;
  z: number;
  significant: boolean;
  /** 95 % confidence interval for the difference. */
  ciLow: number;
  ciHigh: number;
};

const Z_975 = 1.959964;
const Z_80_POWER = 0.841621;

/** Two-proportion z-test (pooled), control vs treatment. Null when either arm is empty. */
export function compareProportions(
  xControl: number,
  nControl: number,
  xTreatment: number,
  nTreatment: number
): ProportionTest | null {
  if (nControl === 0 || nTreatment === 0) return null;
  const pC = xControl / nControl;
  const pT = xTreatment / nTreatment;
  const diff = pT - pC;

  const pooled = (xControl + xTreatment) / (nControl + nTreatment);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / nControl + 1 / nTreatment));
  const z = sePooled === 0 ? 0 : diff / sePooled;

  const seDiff = Math.sqrt((pC * (1 - pC)) / nControl + (pT * (1 - pT)) / nTreatment);
  return {
    pControl: pC,
    pTreatment: pT,
    diff,
    z,
    significant: Math.abs(z) >= Z_975,
    ciLow: diff - Z_975 * seDiff,
    ciHigh: diff + Z_975 * seDiff,
  };
}

/**
 * Runs needed PER ARM to detect an absolute change of `minDetectable` from `baseRate`
 * (two-sided, alpha 0.05, power 0.8). E.g. 0.80 → 0.85 needs about 900 per arm.
 */
export function requiredSampleSize(baseRate: number, minDetectable: number): number | null {
  const p1 = baseRate;
  const p2 = baseRate + minDetectable;
  if (!(p1 > 0 && p1 < 1 && p2 > 0 && p2 < 1) || minDetectable === 0) return null;
  const pBar = (p1 + p2) / 2;
  const numerator =
    Z_975 * Math.sqrt(2 * pBar * (1 - pBar)) +
    Z_80_POWER * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2));
  return Math.ceil((numerator * numerator) / (minDetectable * minDetectable));
}

export type SrmCheck = {
  expectedTreatmentShare: number;
  observedTreatmentShare: number;
  chi2: number;
  /** chi2 > 10.83 ≈ p < 0.001: the split is not what was configured. */
  mismatch: boolean;
};

/** Sample-ratio mismatch: did the arms get the share of traffic that was configured? */
export function sampleRatioCheck(
  nControl: number,
  nTreatment: number,
  treatmentPercent: number
): SrmCheck | null {
  const total = nControl + nTreatment;
  const share = treatmentPercent / 100;
  if (total < 20 || share <= 0 || share >= 1) return null;
  const expT = total * share;
  const expC = total * (1 - share);
  const chi2 =
    (nTreatment - expT) ** 2 / expT + (nControl - expC) ** 2 / expC;
  return {
    expectedTreatmentShare: share,
    observedTreatmentShare: nTreatment / total,
    chi2,
    mismatch: chi2 > 10.83,
  };
}

// ---------- per-arm aggregation ----------

function pct(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.round((1000 * part) / whole) / 10;
}

export function armStats(
  runs: RunForAnalysis[],
  signals: QualitySignal[]
): ArmStats {
  const attempted = runs.filter((r) => r.status !== "rejected");
  const completedRuns = attempted.filter(
    (r) => r.status === "success" || r.status === "degraded"
  );
  const totals = completedRuns.map((r) => r.total_ms);
  const places = completedRuns
    .map((r) => r.places_extracted)
    .filter((n): n is number => typeof n === "number");

  // Join quality signals to this arm through the saved list id.
  const ids = new Set(
    runs.map((r) => r.itinerary_id).filter((id): id is string => Boolean(id))
  );
  const mine = signals.filter((s) => s.itinerary_id && ids.has(s.itinerary_id));
  const up = mine.filter((s) => s.type === "rating" && s.rating === "up").length;
  const down = mine.filter((s) => s.type === "rating" && s.rating === "down").length;
  const kept = mine
    .filter(
      (s) =>
        s.type === "export_outcome" &&
        s.total_count != null &&
        s.total_count > 0 &&
        s.kept_count != null
    )
    .map((s) => (s.kept_count as number) / (s.total_count as number));

  const p50 = percentile(totals, 0.5);
  const p95 = percentile(totals, 0.95);

  return {
    n: attempted.length,
    completed: completedRuns.length,
    clean: attempted.filter((r) => r.status === "success").length,
    rejected: runs.length - attempted.length,
    completionPct: pct(completedRuns.length, attempted.length),
    cleanPct: pct(attempted.filter((r) => r.status === "success").length, attempted.length),
    p50Ms: p50 == null ? null : Math.round(p50),
    p95Ms: p95 == null ? null : Math.round(p95),
    avgPlaces:
      places.length === 0
        ? null
        : Math.round((10 * places.reduce((a, b) => a + b, 0)) / places.length) / 10,
    thumbsUp: up,
    thumbsDown: down,
    thumbsUpPct: pct(up, up + down),
    keptPct:
      kept.length === 0
        ? null
        : Math.round((1000 * kept.reduce((a, b) => a + b, 0)) / kept.length) / 10,
    keptSamples: kept.length,
  };
}

// ---------- experiment-level analysis ----------

export type ExperimentResult = {
  key: ExperimentKey;
  control: ArmStats;
  treatment: ArmStats;
  /** Completion-rate comparison (the primary metric for the pipeline experiments). */
  completion: ProportionTest | null;
  srm: SrmCheck | null;
  /** Runs needed per arm to detect a 5-point change in completion from the control baseline. */
  requiredPerArm: number | null;
  /** Plain-language reading of the numbers, including what NOT to conclude. */
  notes: string[];
  /** Raised when the treatment looks harmful enough to consider rolling back. */
  warnings: string[];
};

export type AnalysisOptions = {
  key: ExperimentKey;
  treatmentPercent: number;
  /** Only runs on/after this time (the last allocation change), as ISO string. */
  since?: string;
};

/**
 * Which runs belong in an experiment's comparison.
 *  - always: live runs that carry an assignment for this experiment
 *  - pipeline experiments: cache hits are excluded (they didn't run the pipeline), and
 *    vision_sampling only counts runs that actually used vision
 *  - email_gate: cache hits stay in (a served result is a served result)
 */
export function selectRuns(
  runs: RunForAnalysis[],
  key: ExperimentKey,
  since?: string
): { control: RunForAnalysis[]; treatment: RunForAnalysis[] } {
  const control: RunForAnalysis[] = [];
  const treatment: RunForAnalysis[] = [];

  for (const run of runs) {
    if (run.mode !== "live") continue;
    if (since && run.created_at < since) continue;
    const variant = run.experiments?.[key]?.variant;
    if (variant !== "control" && variant !== "treatment") continue;

    if (key !== "email_gate" && run.cache_hit) continue;
    if (key === "vision_sampling" && !run.used_vision) continue;

    (variant === "treatment" ? treatment : control).push(run);
  }
  return { control, treatment };
}

const MIN_N_FOR_GUARDRAIL = 30;

export function analyzeExperiment(
  runs: RunForAnalysis[],
  signals: QualitySignal[],
  options: AnalysisOptions
): ExperimentResult {
  const { control: cRuns, treatment: tRuns } = selectRuns(runs, options.key, options.since);
  const control = armStats(cRuns, signals);
  const treatment = armStats(tRuns, signals);

  const completion = compareProportions(
    control.completed,
    control.n,
    treatment.completed,
    treatment.n
  );
  const srm = sampleRatioCheck(control.n, treatment.n, options.treatmentPercent);

  const baseline = control.completionPct != null && control.n >= 20 ? control.completionPct / 100 : 0.8;
  const requiredPerArm = requiredSampleSize(Math.min(baseline, 0.94), 0.05);

  const notes: string[] = [];
  const warnings: string[] = [];

  notes.push(
    `Runs analysed: control ${control.n}, treatment ${treatment.n}` +
      (options.since ? ` (since the last allocation change)` : "") +
      "."
  );

  if (completion) {
    const pts = (completion.diff * 100).toFixed(1);
    const lo = (completion.ciLow * 100).toFixed(1);
    const hi = (completion.ciHigh * 100).toFixed(1);
    if (completion.significant) {
      notes.push(
        `Completion rate differs: ${Number(pts) >= 0 ? "+" : ""}${pts} points for treatment (95% CI ${lo} to ${hi}, z = ${completion.z.toFixed(2)}).`
      );
    } else {
      notes.push(
        `No significant difference in completion rate yet (${Number(pts) >= 0 ? "+" : ""}${pts} points, 95% CI ${lo} to ${hi}). That is not evidence the arms are equal.`
      );
    }
  } else {
    notes.push("Not enough runs in both arms to compare yet.");
  }

  if (requiredPerArm != null) {
    notes.push(
      `To detect a 5-point change in completion rate you need about ${requiredPerArm.toLocaleString()} runs per arm.`
    );
  }

  if (srm?.mismatch) {
    warnings.push(
      `Sample-ratio mismatch: expected ${(srm.expectedTreatmentShare * 100).toFixed(1)}% in treatment, observed ${(srm.observedTreatmentShare * 100).toFixed(1)}% (χ² = ${srm.chi2.toFixed(1)}). The assignment may be broken; don't trust the results.`
    );
  }

  const enough = control.n >= MIN_N_FOR_GUARDRAIL && treatment.n >= MIN_N_FOR_GUARDRAIL;
  if (completion?.significant && completion.diff < 0) {
    warnings.push(
      "Guardrail: treatment completes significantly LESS often than control. Consider rolling back."
    );
  }
  if (
    enough &&
    control.p95Ms != null &&
    treatment.p95Ms != null &&
    treatment.p95Ms > control.p95Ms * 1.25
  ) {
    warnings.push(
      `Guardrail: treatment p95 latency is ${Math.round(
        (treatment.p95Ms / control.p95Ms - 1) * 100
      )}% higher than control.`
    );
  }

  return { key: options.key, control, treatment, completion, srm, requiredPerArm, notes, warnings };
}
