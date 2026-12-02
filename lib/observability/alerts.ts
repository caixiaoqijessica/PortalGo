/**
 * Alert rules and notification planning. Pure: no I/O, so every rule is tested without a database.
 *
 * The thresholds are the "suggested alert thresholds" table in docs/observability.md. They are
 * starting points, not numbers derived from usage; tune them from `generation_runs` after a week.
 *
 * Two separate jobs:
 *   1. evaluateAlerts()      what is wrong right now?           (also drives the console banner)
 *   2. planNotifications()   who should be told, and when?      (only the scheduled check sends)
 * Keeping them apart means the banner always shows the truth, while messages are de-duplicated:
 * one when an alert starts, a reminder if it lasts, one when it clears.
 */
import type { HealthResult } from "./health-status";
import { summarizeRuns, type RunLike } from "./stats";

export type AlertRun = RunLike & { mode?: "live" | "mock" };

export const ALERT_KEYS = [
  "completion_low",
  "scraper_failing",
  "config_regression",
  "budget_burn",
  "users_turned_away",
  "latency_high",
  "health_not_ok",
] as const;
export type AlertKey = (typeof ALERT_KEYS)[number];

export type AlertSeverity = "critical" | "warning";

export type Alert = {
  key: AlertKey;
  severity: AlertSeverity;
  title: string;
  /** What was measured, with the numbers. Contains no emails, URLs or other personal data. */
  detail: string;
};

/** Static headline per rule (also used when announcing that an alert cleared). */
export const ALERT_TITLES: Record<AlertKey, string> = {
  completion_low: "Completion rate is low",
  scraper_failing: "Video pages can't be read",
  config_regression: "A Google API is being rejected",
  budget_burn: "Daily run budget is nearly used up",
  users_turned_away: "Users are being turned away",
  latency_high: "Runs are slow",
  health_not_ok: "Health check is not OK",
};

/**
 * Neutral names for what each rule watches. Used where a rule is listed without saying whether it
 * is firing ("not judged: completion rate"): the titles above are problem statements and would read
 * as if the problem were present.
 */
export const ALERT_SUBJECTS: Record<AlertKey, string> = {
  completion_low: "completion rate",
  scraper_failing: "video page reads",
  config_regression: "Google API errors",
  budget_burn: "daily budget",
  users_turned_away: "refused requests",
  latency_high: "latency",
  health_not_ok: "health check",
};

export type AlertThresholds = {
  /** Look-back for run-based rules. */
  windowMinutes: number;
  /** Rate rules need at least this many attempted runs, so one failure in two runs isn't an incident. */
  minRuns: number;
  /** Alert when completion falls below this %. */
  completionPctMin: number;
  /** Alert when more than this % of runs hit PLATFORM_PARSE_FAILED. */
  scraperFailedSharePctMax: number;
  /** Alert when more than this % of DAILY_RUN_BUDGET is used. */
  budgetBurnPctMax: number;
  /** Alert when p95 end-to-end latency exceeds this (ms). The soft run deadline is 250 s. */
  p95MsMax: number;
};

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  windowMinutes: 60,
  minRuns: 10,
  completionPctMin: 80,
  scraperFailedSharePctMax: 20,
  budgetBurnPctMax: 80,
  p95MsMax: 120_000,
};

/** Consecutive checks an alert must persist before anyone is told (default 1). */
const CONFIRM_CHECKS: Partial<Record<AlertKey, number>> = {
  // One failed ping is noise; two in a row is an outage.
  health_not_ok: 2,
};

export type AlertInputs = {
  /** Runs inside the look-back window. Null when the run log could not be read. */
  runs: AlertRun[] | null;
  /** Runs started today vs the daily budget. Null when the counters could not be read. */
  budget: { used: number; limit: number } | null;
  health: HealthResult | null;
};

export type Evaluation = {
  alerts: Alert[];
  /** Rules that could not be judged because their data source was unavailable. Not "all clear". */
  skipped: AlertKey[];
};

const RUN_BASED: AlertKey[] = [
  "completion_low",
  "scraper_failing",
  "config_regression",
  "users_turned_away",
  "latency_high",
];

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)}s`;
}

function touchesCode(run: AlertRun, code: string): boolean {
  return run.error_code === code || (run.issues ?? []).some((i) => i.code === code);
}

export function evaluateAlerts(
  inputs: AlertInputs,
  t: AlertThresholds = DEFAULT_ALERT_THRESHOLDS
): Evaluation {
  const alerts: Alert[] = [];
  const skipped: AlertKey[] = [];
  const push = (key: AlertKey, severity: AlertSeverity, detail: string) =>
    alerts.push({ key, severity, title: ALERT_TITLES[key], detail });

  if (inputs.runs === null) {
    skipped.push(...RUN_BASED);
  } else {
    // Demo runs cost nothing and prove nothing about the real pipeline.
    const live = inputs.runs.filter((r) => r.mode !== "mock");
    const summary = summarizeRuns(live);
    const attempted = live.filter((r) => r.status !== "rejected");
    const window = `${t.windowMinutes} min`;

    if (
      summary.attempted >= t.minRuns &&
      summary.completionPct !== null &&
      summary.completionPct < t.completionPctMin
    ) {
      const top = summary.topFailures[0];
      push(
        "completion_low",
        "critical",
        `${summary.completionPct}% of ${summary.attempted} live runs in the last ${window} finished with a result ` +
          `(alerts below ${t.completionPctMin}%).` +
          (top ? ` Most common failure: ${top.key} (${top.count}).` : "")
      );
    }

    const parseFailed = attempted.filter((r) => touchesCode(r, "PLATFORM_PARSE_FAILED")).length;
    if (summary.attempted >= t.minRuns) {
      const share = Math.round((1000 * parseFailed) / summary.attempted) / 10;
      if (share > t.scraperFailedSharePctMax) {
        push(
          "scraper_failing",
          "critical",
          `${share}% of ${summary.attempted} live runs in the last ${window} could not read the video page ` +
            `(PLATFORM_PARSE_FAILED; alerts above ${t.scraperFailedSharePctMax}%). A platform may have changed its page.`
        );
      }
    }

    const denied = attempted.filter((r) => touchesCode(r, "GEOCODE_DENIED")).length;
    const enrichFailed = attempted.filter((r) => touchesCode(r, "PLACES_ENRICH_FAILED")).length;
    if (denied > 0 || enrichFailed > 0) {
      const parts = [
        denied > 0 ? `GEOCODE_DENIED in ${denied} run${denied === 1 ? "" : "s"}` : null,
        enrichFailed > 0 ? `PLACES_ENRICH_FAILED in ${enrichFailed} run${enrichFailed === 1 ? "" : "s"}` : null,
      ].filter(Boolean);
      push(
        "config_regression",
        "warning",
        `${parts.join(", ")} in the last ${window}. Usually a disabled API, a restricted key or an exhausted quota.`
      );
    }

    const turnedAway = inputs.runs.filter(
      (r) => r.status === "rejected" && (r.error_code === "CAPACITY_REACHED" || r.error_code === "GUARDRAIL_CHECK_FAILED")
    ).length;
    if (turnedAway > 0) {
      push(
        "users_turned_away",
        "warning",
        `${turnedAway} request${turnedAway === 1 ? " was" : "s were"} refused in the last ${window} ` +
          `(CAPACITY_REACHED or GUARDRAIL_CHECK_FAILED): the daily budget is spent or the limit counters are unreachable.`
      );
    }

    const completed = summary.success + summary.degraded;
    if (completed >= t.minRuns && summary.p95Ms !== null && summary.p95Ms > t.p95MsMax) {
      push(
        "latency_high",
        "warning",
        `p95 end-to-end latency is ${seconds(summary.p95Ms)} over ${completed} completed runs in the last ${window} ` +
          `(alerts above ${seconds(t.p95MsMax)}). Runs are approaching the soft deadline.`
      );
    }
  }

  if (inputs.budget === null) {
    skipped.push("budget_burn");
  } else if (inputs.budget.limit > 0) {
    const pct = Math.round((1000 * inputs.budget.used) / inputs.budget.limit) / 10;
    if (pct > t.budgetBurnPctMax) {
      push(
        "budget_burn",
        "warning",
        `${inputs.budget.used} of ${inputs.budget.limit} runs used today (${pct}%; alerts above ${t.budgetBurnPctMax}%). ` +
          `Real users will be refused when it reaches 100%.`
      );
    }
  }

  if (inputs.health && inputs.health.status !== "ok") {
    push(
      "health_not_ok",
      inputs.health.status === "unavailable" ? "critical" : "warning",
      `Health is "${inputs.health.status}". ${inputs.health.reason ?? ""}`.trim()
    );
  }

  return { alerts, skipped };
}

// ---------------------------------------------------------------------------
// Notification planning
// ---------------------------------------------------------------------------

export type AlertStateEntry = {
  /** When the alert was first seen in this episode. */
  since: string;
  /** Consecutive checks it has been active. */
  streak: number;
  /** When a notification was last sent for it. Absent until one has been. */
  lastNotifiedAt?: string;
};
export type AlertState = Partial<Record<AlertKey, AlertStateEntry>>;

export type Resolved = { key: AlertKey; title: string; since: string };

export type NotificationPlan = {
  /** Alerts to announce now: new, or still active past the reminder interval. */
  notify: Alert[];
  /** Alerts that were announced earlier and have now cleared. */
  resolved: Resolved[];
  nextState: AlertState;
};

export const DEFAULT_REMINDER_MINUTES = 6 * 60;

export function planNotifications(
  active: Alert[],
  prev: AlertState,
  now: Date,
  options: { reminderMinutes?: number; skipped?: AlertKey[] } = {}
): NotificationPlan {
  const reminderMs = (options.reminderMinutes ?? DEFAULT_REMINDER_MINUTES) * 60_000;
  const skipped = new Set(options.skipped ?? []);
  const nowIso = now.toISOString();

  const notify: Alert[] = [];
  const nextState: AlertState = {};

  for (const alert of active) {
    const before = prev[alert.key];
    const streak = (before?.streak ?? 0) + 1;
    let lastNotifiedAt = before?.lastNotifiedAt;

    const confirmed = streak >= (CONFIRM_CHECKS[alert.key] ?? 1);
    const due =
      lastNotifiedAt === undefined ||
      now.getTime() - new Date(lastNotifiedAt).getTime() >= reminderMs;

    if (confirmed && due) {
      notify.push(alert);
      lastNotifiedAt = nowIso;
    }
    nextState[alert.key] = {
      since: before?.since ?? nowIso,
      streak,
      ...(lastNotifiedAt ? { lastNotifiedAt } : {}),
    };
  }

  const resolved: Resolved[] = [];
  for (const key of ALERT_KEYS) {
    const before = prev[key];
    if (!before || nextState[key]) continue;
    if (skipped.has(key)) {
      // No data this time: we can't say it cleared, so keep the episode open.
      nextState[key] = before;
      continue;
    }
    // Only announce the end of something that was announced at the start.
    if (before.lastNotifiedAt) resolved.push({ key, title: ALERT_TITLES[key], since: before.since });
  }

  return { notify, resolved, nextState };
}

/**
 * The state to store when a message could not be delivered: leave every notification looking
 * unsent so the next check tries again, but keep streaks and start times moving.
 */
export function revertUnsent(plan: NotificationPlan, prev: AlertState): AlertState {
  const state: AlertState = { ...plan.nextState };

  for (const alert of plan.notify) {
    const entry = state[alert.key];
    if (!entry) continue;
    const before = prev[alert.key]?.lastNotifiedAt;
    state[alert.key] = {
      since: entry.since,
      streak: entry.streak,
      ...(before ? { lastNotifiedAt: before } : {}),
    };
  }
  for (const r of plan.resolved) state[r.key] = prev[r.key];

  return state;
}

/** Plain-text message for a chat webhook. */
export function formatNotification(plan: Pick<NotificationPlan, "notify" | "resolved">, consoleUrl?: string): string {
  const lines: string[] = [];
  for (const a of plan.notify) {
    lines.push(`${a.severity === "critical" ? "🔴" : "🟠"} PortalGo: ${a.title}`);
    lines.push(a.detail);
  }
  for (const r of plan.resolved) {
    lines.push(`🟢 PortalGo: resolved, ${r.title.toLowerCase()} (since ${r.since.slice(0, 16).replace("T", " ")} UTC)`);
  }
  if (consoleUrl && plan.notify.length > 0) lines.push(`Console: ${consoleUrl}`);
  return lines.join("\n");
}

/** Parse stored state defensively: a hand-edited or old document must never crash a check. */
export function sanitizeAlertState(raw: unknown): AlertState {
  if (!raw || typeof raw !== "object") return {};
  const state: AlertState = {};
  for (const key of ALERT_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (!value || typeof value !== "object") continue;
    const { since, streak, lastNotifiedAt } = value as Record<string, unknown>;
    if (typeof since !== "string" || Number.isNaN(Date.parse(since))) continue;
    const entry: AlertStateEntry = {
      since,
      streak: typeof streak === "number" && Number.isInteger(streak) && streak >= 1 ? streak : 1,
    };
    if (typeof lastNotifiedAt === "string" && !Number.isNaN(Date.parse(lastNotifiedAt))) {
      entry.lastNotifiedAt = lastNotifiedAt;
    }
    state[key] = entry;
  }
  return state;
}
