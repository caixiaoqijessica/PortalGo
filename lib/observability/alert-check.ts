/**
 * The alert check: gather what's needed, decide what is wrong, tell people once, remember it.
 *
 * Everything that touches the outside world is injected (`AlertCheckDeps`), so the whole flow is
 * tested with fakes. `defaultAlertDeps()` wires the real run log, counters, health and webhook.
 * The same `gatherAlertInputs` + `evaluateAlerts` feed the banner on /admin/runs, so what the
 * console shows and what the webhook says can't drift apart.
 */
import { fetchWithTimeout } from "../http";
import { getGuardrailConfig } from "../guardrails/config";
import { FirestoreAlertStateStore, FirestoreCounterStore } from "../guardrails/firestore-stores";
import { runsStartedToday } from "../guardrails/limits";
import { isFirebaseConfigured } from "../firebase-admin";
import {
  DEFAULT_ALERT_THRESHOLDS,
  evaluateAlerts,
  formatNotification,
  planNotifications,
  revertUnsent,
  type Alert,
  type AlertInputs,
  type AlertKey,
  type AlertRun,
  type AlertState,
  type AlertThresholds,
  type Evaluation,
} from "./alerts";
import { getHealthConfig, healthFromConfig, type HealthResult } from "./health-status";
import { listRuns } from "./run-store";

export type AlertStateStore = {
  read(): Promise<AlertState>;
  write(state: AlertState): Promise<void>;
};

export type AlertSources = {
  /** Runs started in the last N minutes, or null when the run log can't be read. */
  loadRuns: (sinceMinutes: number) => Promise<AlertRun[] | null>;
  /** Runs started today against the daily budget, or null when the counters can't be read. */
  loadBudget: () => Promise<{ used: number; limit: number } | null>;
  health: () => HealthResult;
};

export type AlertCheckDeps = AlertSources & {
  /** Null when Firebase isn't configured: without state, every check would repeat itself. */
  state: AlertStateStore | null;
  /** Null when no webhook is configured. */
  send: ((text: string) => Promise<void>) | null;
  consoleUrl?: string;
  thresholds?: AlertThresholds;
  reminderMinutes?: number;
  now?: Date;
};

export type AlertCheckReport = {
  checkedAt: string;
  windowMinutes: number;
  /** Live runs in the window (the sample the rate rules were judged on). */
  liveRuns: number;
  active: Alert[];
  /** Rules that could not be judged because their data was unavailable. */
  skipped: AlertKey[];
  notified: AlertKey[];
  resolved: AlertKey[];
  webhook: "sent" | "failed" | "nothing_to_send" | "not_configured";
  /** Problems with the check itself (data sources, state, delivery). Contains no secrets. */
  warnings: string[];
};

/** Read every source once; a source that fails becomes null (not "healthy") plus a warning. */
export async function gatherAlertInputs(
  sources: AlertSources,
  thresholds: AlertThresholds,
  warnings: string[] = []
): Promise<AlertInputs> {
  let runs: AlertRun[] | null = null;
  try {
    runs = await sources.loadRuns(thresholds.windowMinutes);
    if (runs === null) warnings.push("The run log could not be read, so run-based alerts were not judged.");
  } catch {
    warnings.push("The run log could not be read, so run-based alerts were not judged.");
  }

  let budget: AlertInputs["budget"] = null;
  try {
    budget = await sources.loadBudget();
    if (budget === null) warnings.push("The daily budget counter could not be read.");
  } catch {
    warnings.push("The daily budget counter could not be read.");
  }

  return { runs, budget, health: sources.health() };
}

export async function runAlertCheck(deps: AlertCheckDeps): Promise<AlertCheckReport> {
  const now = deps.now ?? new Date();
  const thresholds = deps.thresholds ?? DEFAULT_ALERT_THRESHOLDS;
  const warnings: string[] = [];

  const inputs = await gatherAlertInputs(deps, thresholds, warnings);
  const { alerts, skipped } = evaluateAlerts(inputs, thresholds);

  const report: AlertCheckReport = {
    checkedAt: now.toISOString(),
    windowMinutes: thresholds.windowMinutes,
    liveRuns: (inputs.runs ?? []).filter((r) => r.mode !== "mock").length,
    active: alerts,
    skipped,
    notified: [],
    resolved: [],
    webhook: "not_configured",
    warnings,
  };

  if (!deps.send) return report;
  if (!deps.state) {
    warnings.push("Firebase is not configured, so alert state can't be kept; not sending, to avoid repeating messages.");
    return report;
  }

  let prev: AlertState;
  try {
    prev = await deps.state.read();
  } catch {
    warnings.push("Alert state could not be read; not sending, to avoid repeating messages.");
    return report;
  }

  const plan = planNotifications(alerts, prev, now, {
    reminderMinutes: deps.reminderMinutes,
    skipped,
  });
  let nextState = plan.nextState;

  if (plan.notify.length === 0 && plan.resolved.length === 0) {
    report.webhook = "nothing_to_send";
  } else {
    try {
      await deps.send(formatNotification(plan, deps.consoleUrl));
      report.webhook = "sent";
      report.notified = plan.notify.map((a) => a.key);
      report.resolved = plan.resolved.map((r) => r.key);
    } catch (err) {
      report.webhook = "failed";
      // The sender's messages never contain the URL (it is a secret), so they're safe to report.
      warnings.push(err instanceof Error ? err.message : "The webhook request failed.");
      // Not delivered: leave it looking unsent so the next check tries again.
      nextState = revertUnsent(plan, prev);
    }
  }

  if (JSON.stringify(nextState) !== JSON.stringify(prev)) {
    try {
      await deps.state.write(nextState);
    } catch {
      warnings.push("Alert state could not be saved; the next check may repeat a message.");
    }
  }

  return report;
}

// ---------------------------------------------------------------------------
// Real wiring
// ---------------------------------------------------------------------------

/**
 * Chat webhook sender. Accepts Slack-style incoming webhooks (`text`) and Discord-style
 * (`content`) by sending both. HTTPS only. Errors never include the URL: it contains the secret.
 */
export function createWebhookSender(url: string): (text: string) => Promise<void> {
  return async (text: string) => {
    let response: Response;
    try {
      response = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, content: text }),
        },
        { timeoutMs: 5000, retries: 1, backoffMs: 500 }
      );
    } catch {
      throw new Error("The webhook request failed (network error or timeout).");
    }
    if (!response.ok) throw new Error(`The webhook answered HTTP ${response.status}.`);
  };
}

/** ALERT_WEBHOOK_URL, if set and https; otherwise null. */
export function webhookUrlFromEnv(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.ALERT_WEBHOOK_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

export function defaultAlertSources(): AlertSources {
  return {
    async loadRuns(sinceMinutes) {
      const { rows, error } = await listRuns({ sinceDays: 1, sinceMinutes, limit: 2000 });
      return error ? null : rows;
    },
    async loadBudget() {
      if (!isFirebaseConfigured()) return null;
      return {
        used: await runsStartedToday(new FirestoreCounterStore()),
        limit: getGuardrailConfig().dailyRunBudget,
      };
    },
    health: () => healthFromConfig(getHealthConfig()),
  };
}

export function defaultAlertDeps(): AlertCheckDeps {
  const url = webhookUrlFromEnv();
  const base = process.env.ALERT_CONSOLE_URL?.trim().replace(/\/+$/, "");
  return {
    ...defaultAlertSources(),
    state: isFirebaseConfigured() ? new FirestoreAlertStateStore() : null,
    send: url ? createWebhookSender(url) : null,
    consoleUrl: base ? `${base}/admin/runs` : undefined,
  };
}

/** What the console banner shows: the same evaluation, without sending anything. */
export async function loadAlertStatus(
  sources: AlertSources = defaultAlertSources(),
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS
): Promise<Evaluation & { warnings: string[]; windowMinutes: number }> {
  const warnings: string[] = [];
  const inputs = await gatherAlertInputs(sources, thresholds, warnings);
  return { ...evaluateAlerts(inputs, thresholds), warnings, windowMinutes: thresholds.windowMinutes };
}
