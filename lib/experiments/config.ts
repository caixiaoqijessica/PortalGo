/** Experiment allocation settings and their validation. Pure; no I/O. */
import {
  EXPERIMENTS,
  type ExperimentKey,
  type ParamSpec,
  type ParamValue,
} from "./definitions";

export type ExperimentSetting = {
  /** Share of subjects in the treatment arm, 0–100 (up to 2 decimals). 0 = experiment off. */
  treatmentPercent: number;
  params: Record<string, ParamValue>;
  updatedAt?: string;
  note?: string;
};

export type ExperimentConfig = Partial<Record<ExperimentKey, ExperimentSetting>>;

export function isRunning(setting: ExperimentSetting | undefined): boolean {
  return Boolean(setting && setting.treatmentPercent > 0);
}

/** EXPERIMENTS_DISABLED=true forces every subject into control, regardless of stored settings. */
export function experimentsDisabledByEnv(
  env: Record<string, string | undefined> = process.env
): boolean {
  return ["true", "1", "on", "yes"].includes(
    (env.EXPERIMENTS_DISABLED ?? "").trim().toLowerCase()
  );
}

function parseParam(
  spec: ParamSpec,
  raw: unknown
): { ok: true; value: ParamValue } | { ok: false; error: string } {
  if (spec.kind === "int") {
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
      return {
        ok: false,
        error: `${spec.label}: enter a whole number from ${spec.min} to ${spec.max}.`,
      };
    }
    return { ok: true, value: n };
  }
  const s = String(raw ?? "").trim();
  if (!spec.pattern.test(s)) {
    return { ok: false, error: `${spec.label}: ${spec.hint}` };
  }
  return { ok: true, value: s };
}

export type SettingInput = {
  treatmentPercent: unknown;
  params?: Record<string, unknown>;
  note?: unknown;
};

/**
 * Validate an allocation change. A running experiment (percent > 0) must have every parameter
 * valid; an experiment at 0 % keeps whatever valid parameters were given so they aren't lost.
 */
export function validateSetting(
  key: ExperimentKey,
  input: SettingInput
): { ok: true; value: ExperimentSetting } | { ok: false; error: string } {
  const def = EXPERIMENTS[key];

  // A blank field must not be read as 0 (which would silently stop a running experiment).
  if (
    input.treatmentPercent == null ||
    String(input.treatmentPercent).trim() === ""
  ) {
    return { ok: false, error: "Enter a treatment share from 0 to 100." };
  }

  const percent =
    typeof input.treatmentPercent === "number"
      ? input.treatmentPercent
      : Number(String(input.treatmentPercent).trim());
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    return { ok: false, error: "Treatment share must be a number from 0 to 100." };
  }
  const rounded = Math.round(percent * 100) / 100;
  if (Math.abs(rounded - percent) > 1e-9) {
    return { ok: false, error: "Treatment share can have at most 2 decimals." };
  }

  const params: Record<string, ParamValue> = {};
  for (const spec of def.params) {
    const raw = input.params?.[spec.name];
    const missing = raw == null || String(raw).trim() === "";
    if (missing && percent === 0) continue;
    const parsed = parseParam(spec, raw);
    if (!parsed.ok) return parsed;
    params[spec.name] = parsed.value;
  }

  const note = String(input.note ?? "").trim().slice(0, 200);
  return {
    ok: true,
    value: {
      treatmentPercent: percent,
      params,
      ...(note ? { note } : {}),
    },
  };
}
