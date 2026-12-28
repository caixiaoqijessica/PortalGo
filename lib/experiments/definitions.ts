/**
 * The experiments PortalGo can run. Pure data, safe to import anywhere.
 *
 * Every experiment is two-armed: `control` is today's production behaviour (it takes no
 * parameters) and `treatment` carries the parameters below. All experiments default to 0 %
 * treatment, so shipping this code changes nothing until someone turns one on in
 * /admin/experiments (audited) or sets the allocation in Firestore.
 */
export type ExperimentKey = "extraction_model" | "vision_sampling" | "email_gate";
export type Variant = "control" | "treatment";
export type ParamValue = string | number;

export type ParamSpec =
  | {
      name: string;
      kind: "int";
      label: string;
      min: number;
      max: number;
      /** Suggested treatment value; shown as the form default. */
      suggested?: number;
    }
  | {
      name: string;
      kind: "string";
      label: string;
      pattern: RegExp;
      hint: string;
      suggested?: string;
    };

export type ExperimentDef = {
  key: ExperimentKey;
  title: string;
  hypothesis: string;
  /** Who reads the assignment: the pipeline on the server, or the browser UI. */
  consumer: "server" | "client";
  params: ParamSpec[];
  primaryMetric: string;
  guardrails: string[];
  /** What `control` means, so results are read correctly. */
  controlDescription: string;
};

export const EXPERIMENTS: Record<ExperimentKey, ExperimentDef> = {
  extraction_model: {
    key: "extraction_model",
    title: "Extraction model",
    hypothesis:
      "A different LLM for place extraction raises completion or quality without raising latency or cost.",
    consumer: "server",
    params: [
      {
        name: "model",
        kind: "string",
        label: "Treatment model id",
        pattern: /^[A-Za-z0-9._-]{1,64}$/,
        hint: "Letters, digits, dot, underscore, dash (max 64). Must be a model your Zhipu account can call.",
      },
    ],
    primaryMetric:
      "Completion rate (success + degraded) of attempted live runs, cache hits excluded",
    guardrails: [
      "p95 total latency",
      "NO_PLACES_FOUND share",
      "LLM_* failure share",
      "thumbs-up rate",
    ],
    controlDescription: "ZHIPU_MODEL, or glm-4-flash when unset",
  },
  vision_sampling: {
    key: "vision_sampling",
    title: "Vision frame sampling",
    hypothesis:
      "Sampling fewer video frames cuts vision latency and cost without hurting how many places are found.",
    consumer: "server",
    params: [
      {
        name: "intervalSec",
        kind: "int",
        label: "Seconds between frames (control: 2)",
        min: 1,
        max: 10,
        suggested: 4,
      },
      {
        name: "maxFrames",
        kind: "int",
        label: "Max frames per video (control: 20)",
        min: 4,
        max: 30,
        suggested: 10,
      },
    ],
    primaryMetric:
      "Places extracted per run among runs that used the vision fallback, plus completion rate",
    guardrails: [
      "completion rate",
      "places extracted",
      "p95 latency",
      "estimated cost per run",
    ],
    controlDescription: "a frame every 2 s, at most 20 frames, spread over the whole video",
  },
  email_gate: {
    key: "email_gate",
    title: "Email gate timing",
    hypothesis:
      "Showing the list before asking for an email raises activation, and the drop in email capture is small enough to be worth it.",
    consumer: "client",
    params: [],
    primaryMetric:
      "Visitors who receive a result (link submitted → generation succeeded); read alongside email capture rate",
    guardrails: [
      "email capture rate at export",
      "export completion rate",
      "refusals from anonymous quota",
    ],
    controlDescription: "email required before generating (today)",
  },
};

export const EXPERIMENT_KEYS = Object.keys(EXPERIMENTS) as ExperimentKey[];

export function isExperimentKey(value: unknown): value is ExperimentKey {
  // hasOwn, not `in`: "toString", "constructor" and "__proto__" are `in` every object.
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(EXPERIMENTS, value)
  );
}
