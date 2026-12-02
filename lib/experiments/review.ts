/**
 * Plain-language preview of an experiment change, shown BEFORE it is applied. Pure.
 *
 * The point is to put the consequence in front of the person who is about to press the button:
 * who is affected, what is reversible, and what the number they typed actually does. It never
 * decides anything itself; the server re-checks permissions and validity when the change is applied.
 */
import { HIGH_ALLOCATION_PERCENT } from "../admin-users";
import type { ExperimentSetting } from "./config";
import { EXPERIMENTS, type ExperimentKey } from "./definitions";

export type ChangeKind = "none" | "start" | "raise" | "lower" | "stop" | "params";

export type ChangeReview = {
  kind: ChangeKind;
  headline: string;
  lines: string[];
  warnings: string[];
  /** More than half of users: an owner must apply it, and must type the experiment's key. */
  needsOwner: boolean;
  needsTypedConfirm: boolean;
};

const SUGGESTED_RAMP = "0 → 10 → 25 → 50 → 100";
const BIG_STEP_POINTS = 25;

export function reviewExperimentChange(
  key: ExperimentKey,
  before: ExperimentSetting | undefined,
  after: ExperimentSetting
): ChangeReview {
  const def = EXPERIMENTS[key];
  const from = before?.treatmentPercent ?? 0;
  const to = after.treatmentPercent;

  // Parameter differences matter only while the experiment is (or will be) running.
  const paramLines: string[] = [];
  if (to > 0) {
    for (const spec of def.params) {
      const was = before?.params?.[spec.name];
      const now = after.params?.[spec.name];
      if (String(was ?? "") !== String(now ?? "")) {
        paramLines.push(`${spec.label}: ${was ?? "not set"} → ${now ?? "not set"}`);
      }
    }
  }

  let kind: ChangeKind;
  if (to === 0 && from === 0) kind = "none";
  else if (to === 0) kind = "stop";
  else if (from === 0) kind = "start";
  else if (to > from) kind = "raise";
  else if (to < from) kind = "lower";
  else kind = paramLines.length > 0 ? "params" : "none";

  const lines: string[] = [];
  const warnings: string[] = [];

  switch (kind) {
    case "none":
      return {
        kind,
        headline: `No change: ${def.title} is already ${to === 0 ? "off" : `at ${to}% with these settings`}.`,
        lines: [],
        warnings: [],
        needsOwner: false,
        needsTypedConfirm: false,
      };
    case "stop":
      lines.push("Everyone goes back to control (today's behaviour) within about 10 seconds.");
      lines.push("The results gathered so far stay on the experiments page.");
      break;
    case "start":
      lines.push(`About ${to}% of users will be put in the treatment arm; the rest stay in control.`);
      lines.push("Assignment is sticky: a person who is in treatment stays there.");
      break;
    case "raise":
      lines.push(`Treatment grows from ${from}% to ${to}% of users.`);
      lines.push("Raising the share only adds users to treatment. Nobody already in treatment is moved.");
      break;
    case "lower":
      lines.push(`Treatment shrinks from ${from}% to ${to}% of users.`);
      lines.push("People whose bucket now falls outside the share go back to control. Everyone else is unchanged.");
      break;
    case "params":
      lines.push(`The share stays at ${to}%; only the settings below change.`);
      break;
  }
  lines.push(...paramLines);
  if (paramLines.length > 0 && kind !== "start" && kind !== "stop") {
    lines.push("Setting changes apply to people already in treatment as soon as they take effect.");
  }
  lines.push("Takes effect within about 10 seconds (settings are cached briefly).");

  if ((kind === "start" || kind === "raise") && to - from > BIG_STEP_POINTS) {
    warnings.push(
      `That is a big step (+${to - from} points). The suggested ramp is ${SUGGESTED_RAMP}; bigger steps leave less time to notice a problem.`
    );
  }
  const high = to > HIGH_ALLOCATION_PERCENT;
  if (high) {
    warnings.push(
      `This puts more than half of users in an arm that isn't proven yet. An owner must apply it, and you must type "${key}" to confirm.`
    );
  }

  const headline =
    kind === "stop"
      ? `Stop ${def.title}`
      : kind === "start"
        ? `Start ${def.title} at ${to}%`
        : kind === "raise"
          ? `Raise ${def.title} from ${from}% to ${to}%`
          : kind === "lower"
            ? `Lower ${def.title} from ${from}% to ${to}%`
            : `Change the settings of ${def.title}`;

  return { kind, headline, lines, warnings, needsOwner: high, needsTypedConfirm: high };
}
