/**
 * Guardrail limits, read from the environment.
 *
 * The defaults are starting points chosen to keep a free prototype safe, NOT numbers derived
 * from usage data: tune them from `generation_runs` once real traffic exists.
 */
export type GuardrailConfig = {
  /** Runs one email may start per UTC day. */
  dailyRunsPerUser: number;
  /** Runs one IP may start per UTC hour. */
  hourlyRunsPerIp: number;
  /** Runs the whole app may start per UTC day (a cost ceiling). */
  dailyRunBudget: number;
  /** How long a successful result is served from cache. */
  cacheTtlHours: number;
  /** False when GENERATION_ENABLED is off: a hard kill switch the console cannot override. */
  generationEnabledByEnv: boolean;
};

export const DEFAULT_GUARDRAILS: GuardrailConfig = {
  dailyRunsPerUser: 10,
  hourlyRunsPerIp: 30,
  dailyRunBudget: 300,
  cacheTtlHours: 168,
  generationEnabledByEnv: true,
};

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

const OFF_VALUES = new Set(["false", "0", "off", "no", "disabled"]);

export function getGuardrailConfig(
  env: Record<string, string | undefined> = process.env
): GuardrailConfig {
  return {
    dailyRunsPerUser: positiveInt(
      env.DAILY_RUNS_PER_USER,
      DEFAULT_GUARDRAILS.dailyRunsPerUser
    ),
    hourlyRunsPerIp: positiveInt(
      env.HOURLY_RUNS_PER_IP,
      DEFAULT_GUARDRAILS.hourlyRunsPerIp
    ),
    dailyRunBudget: positiveInt(
      env.DAILY_RUN_BUDGET,
      DEFAULT_GUARDRAILS.dailyRunBudget
    ),
    cacheTtlHours: positiveInt(
      env.CACHE_TTL_HOURS,
      DEFAULT_GUARDRAILS.cacheTtlHours
    ),
    generationEnabledByEnv: !OFF_VALUES.has(
      (env.GENERATION_ENABLED ?? "").trim().toLowerCase()
    ),
  };
}
