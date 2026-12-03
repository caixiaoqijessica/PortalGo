import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { adminUserProblems, getAdminSession, isAdminConfigured } from "@/lib/admin-auth";
import { can, type Role } from "@/lib/admin-users";
import { listRuns, type RunQuery, type RunRow } from "@/lib/observability/run-store";
import { summarizeRuns } from "@/lib/observability/stats";
import { parseRunReference, runReference } from "@/lib/observability/run-ref";
import { loadAlertStatus } from "@/lib/observability/alert-check";
import { ALERT_SUBJECTS } from "@/lib/observability/alerts";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import {
  getGuardrailConfig,
  type GuardrailConfig,
} from "@/lib/guardrails/config";
import {
  PAUSE_OPTIONS,
  getGenerationState,
  type AuditEntry,
  type GenerationState,
} from "@/lib/guardrails/flags";
import {
  FirestoreCounterStore,
  FirestoreExperimentStore,
  FirestoreFlagStore,
} from "@/lib/guardrails/firestore-stores";
import { planUndo } from "@/lib/guardrails/undo";
import { AuditList } from "../_components/AuditList";
import { getLoginLimitConfig } from "@/lib/guardrails/login-limit";
import { runsStartedToday } from "@/lib/guardrails/limits";
import { DEMO_USERS, isDemoMode } from "@/lib/demo/mode";
import { demoToolAction, loginAction, logoutAction, setGenerationAction } from "../actions";

export const metadata: Metadata = {
  title: "Runs · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const STATUSES = ["success", "degraded", "failed", "rejected"] as const;
const STAGES = ["caption", "vision", "extract", "geocode", "enrich", "finalize"];
const PLATFORMS = ["tiktok", "instagram", "youtube", "unknown"];
const WINDOWS = [1, 7, 14, 30];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function pick<T extends string>(
  value: string | undefined,
  allowed: readonly T[]
): T | undefined {
  return allowed.find((a) => a === value);
}

function seconds(ms: number | null): string {
  return ms == null ? "—" : `${(ms / 1000).toFixed(1)}s`;
}

function formatTime(iso: string): string {
  return new Date(iso).toISOString().replace("T", " ").slice(0, 19) + "Z";
}

const BADGE: Record<RunRow["status"], string> = {
  success: "bg-emerald-100 text-emerald-800",
  degraded: "bg-amber-100 text-amber-800",
  failed: "bg-red-100 text-red-800",
  rejected: "bg-violet-100 text-violet-800",
};

type ControlsData = {
  cfg: GuardrailConfig;
  state?: GenerationState;
  audit?: AuditEntry[];
  /** Ids of audit entries that can be undone right now by the signed-in role. */
  undoable?: string[];
  usedToday?: number;
  error?: string;
};

async function loadControls(role: Role): Promise<ControlsData> {
  const cfg = getGuardrailConfig();
  if (!isFirebaseConfigured()) {
    return { cfg, error: "Firebase is not configured, so limits and the kill switch are unavailable." };
  }
  try {
    const flags = new FirestoreFlagStore();
    const [state, audit, usedToday, generation, experiments] = await Promise.all([
      getGenerationState(flags, cfg),
      flags.recentAudit(8),
      runsStartedToday(new FirestoreCounterStore()),
      flags.readGenerationFlag(),
      new FirestoreExperimentStore().read(),
    ]);
    const undoable = can(role, "undo")
      ? audit.flatMap((e) =>
          e.id && planUndo(e.id, audit, { generation, experiments }).ok ? [e.id] : []
        )
      : [];
    return { cfg, state, audit, undoable, usedToday };
  } catch (err) {
    return {
      cfg,
      error: err instanceof Error ? err.message : "Could not read controls.",
    };
  }
}

type AlertStatus = Awaited<ReturnType<typeof loadAlertStatus>>;

/** The banner must never take the page down: if the check itself fails, show nothing misleading. */
async function loadStatus(): Promise<AlertStatus | null> {
  try {
    return await loadAlertStatus();
  } catch {
    return null;
  }
}

/**
 * One line that answers "is anything wrong right now?" before the operator reads a table. It is
 * the same evaluation the scheduled alert check uses (docs/observability.md has the thresholds).
 * It says "all clear" only when every rule could actually be judged.
 */
function StatusBanner({ status }: { status: AlertStatus | null }) {
  if (!status) {
    return (
      <section className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900" role="status">
        <strong>Status unknown.</strong> The alert check could not run.
      </section>
    );
  }

  const { alerts, skipped, warnings, windowMinutes } = status;
  const critical = alerts.some((a) => a.severity === "critical");
  const unjudged = skipped.length > 0;

  if (alerts.length === 0 && !unjudged) {
    return (
      <section className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900" role="status">
        <strong>All clear.</strong> No alert threshold is crossed (last {windowMinutes} minutes, plus today&apos;s budget and
        health).
      </section>
    );
  }

  const tone =
    alerts.length === 0
      ? "border-amber-200 bg-amber-50 text-amber-900"
      : critical
        ? "border-red-200 bg-red-50 text-red-900"
        : "border-amber-300 bg-amber-50 text-amber-900";

  return (
    <section className={`rounded-xl border px-4 py-3 text-sm space-y-2 ${tone}`} role={alerts.length > 0 ? "alert" : "status"}>
      <p className="font-semibold">
        {alerts.length > 0
          ? `${alerts.length} alert${alerts.length === 1 ? " needs" : "s need"} attention`
          : "Can't confirm all clear"}
      </p>
      {alerts.length > 0 && (
        <ul className="space-y-1.5">
          {alerts.map((a) => (
            <li key={a.key}>
              <span
                className={`mr-2 rounded px-1.5 py-0.5 text-xs font-semibold ${
                  a.severity === "critical" ? "bg-red-200 text-red-900" : "bg-amber-200 text-amber-900"
                }`}
              >
                {a.severity}
              </span>
              <strong>{a.title}.</strong> {a.detail}
            </li>
          ))}
        </ul>
      )}
      {unjudged && (
        <p className="text-xs">
          Not judged, because the data wasn&apos;t available: {skipped.map((k) => ALERT_SUBJECTS[k]).join(", ")}.
        </p>
      )}
      {warnings.length > 0 && <p className="text-xs">{warnings.join(" ")}</p>}
    </section>
  );
}

/** Demo mode only: drive the demo live. */
function DemoTools({ role, notice }: { role: Role; notice?: string }) {
  const may = can(role, "pause");
  const messages: Record<string, string> = {
    incident: "Incident replayed: refresh the banner above, then open the runs table and look for GEOCODE_DENIED.",
    reset: "Reset to the starting data.",
  };
  return (
    <section className="rounded-xl border border-violet-300 bg-violet-50 px-4 py-3 text-sm text-violet-900 space-y-2" aria-labelledby="demo-tools">
      <h2 id="demo-tools" className="text-xs font-bold uppercase tracking-wide text-violet-700">Demo tools (demo mode only)</h2>
      {notice && messages[notice] && <p role="status" className="text-xs font-semibold">{messages[notice]}</p>}
      {may ? (
        <form action={demoToolAction} className="flex flex-wrap gap-2">
          <button type="submit" name="tool" value="incident" className="rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white">
            Replay an incident: Google rejects geocoding
          </button>
          <button type="submit" name="tool" value="reset" className="rounded-xl border border-violet-300 bg-white px-3 py-1.5 text-xs font-semibold text-violet-800">
            Reset the demo data
          </button>
        </form>
      ) : (
        <p className="text-xs">Read-only: sign in as an operator or owner to use the demo tools.</p>
      )}
    </section>
  );
}

const CONTROL_NOTICES: Record<string, string> = {
  confirm: "Tick the confirmation box to pause generation.",
  reason: "Pausing needs a reason (at least 3 characters). It is saved in the audit log for whoever reads it later.",
  duration: "That pause length isn't one of the options.",
  forbidden: "Your role isn't allowed to make that change.",
  undone: "Undone. The reversal is in the audit log.",
  undo_unavailable: "That change can't be undone:",
  nofirebase: "Firebase is not configured on the server.",
  error: "The change could not be saved. Nothing was changed.",
};

function Controls({
  data,
  notice,
  role,
  problems,
}: {
  data: ControlsData;
  notice?: string;
  role: Role;
  /** Ignored ADMIN_USERS entries; shown to owners only. */
  problems: string[];
}) {
  const { cfg, state } = data;
  const paused = state ? !state.enabled : false;
  const mayChange = can(role, paused ? "resume" : "pause");

  return (
    <section className="glass-card rounded-xl p-4 space-y-3" aria-labelledby="controls-heading">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="controls-heading" className="text-sm font-bold text-violet-900">
          Controls
        </h2>
        {state && (
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              paused ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-800"
            }`}
          >
            {paused
              ? `Generation paused (${state.source})${
                  state.source === "flag" && state.until
                    ? ` until ${state.until.slice(11, 16)} UTC, then resumes by itself`
                    : ""
                }`
              : "Generation running"}
          </span>
        )}
        {data.usedToday != null && (
          <span className="text-sm text-violet-800">
            Runs started today (UTC): <strong>{data.usedToday}</strong> / {cfg.dailyRunBudget}
          </span>
        )}
      </div>

      <p className="text-xs text-violet-700">
        Limits: {cfg.dailyRunsPerUser} runs per user per day · {cfg.hourlyRunsPerIp} per IP per hour ·{" "}
        {cfg.dailyRunBudget} per day overall · results cached {cfg.cacheTtlHours} h. Set via environment variables.
      </p>

      {notice && (
        <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900" role="alert">
          {notice}
        </p>
      )}
      {data.error && (
        <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900" role="alert">
          {data.error}
        </p>
      )}

      {state && state.source === "env" && (
        <p className="text-sm text-violet-800">
          Paused by the <code>GENERATION_ENABLED</code> environment variable. Change it in the host
          settings; this console cannot override it.
        </p>
      )}

      {state && !paused && state.autoResumedAt && (
        <p className="text-xs text-violet-700">
          A timed pause ended by itself at {state.autoResumedAt.slice(11, 16)} UTC.
        </p>
      )}

      {state && state.source !== "env" && mayChange && (
        <form action={setGenerationAction} className="space-y-2">
          <input type="hidden" name="enable" value={paused ? "true" : "false"} />
          {!paused && (
            <>
              <label className="flex items-start gap-2 text-sm text-violet-900">
                <input type="checkbox" name="confirm" className="mt-1" />
                <span>I understand this stops all new generations for everyone.</span>
              </label>
              <label className="block text-sm font-semibold text-violet-800">
                Pause for
                <select
                  name="duration"
                  defaultValue="manual"
                  className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1 font-normal"
                >
                  {PAUSE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <span className="block text-xs font-normal text-violet-600">
                  A timed pause resumes by itself, so a forgotten pause can&apos;t become permanent.
                </span>
              </label>
            </>
          )}
          <input
            name="note"
            maxLength={200}
            required={!paused}
            placeholder={paused ? "Reason (optional, saved in the audit log)" : "Reason (required, saved in the audit log)"}
            className="w-full rounded-lg border border-violet-200 bg-white px-3 py-1.5 text-sm"
          />
          <button
            type="submit"
            className={`rounded-xl px-4 py-2 text-sm font-semibold text-white ${
              paused ? "bg-emerald-600" : "bg-red-600"
            }`}
          >
            {paused ? "Resume generation" : "Pause generation"}
          </button>
        </form>
      )}

      {state && state.source !== "env" && !mayChange && (
        <p className="rounded-lg bg-violet-50 border border-violet-200 px-3 py-2 text-sm text-violet-900">
          Read-only: your role ({role}) can&apos;t {paused ? "resume" : "pause"} generation.
        </p>
      )}

      {data.audit && data.audit.length > 0 && (
        <AuditList
          entries={data.audit}
          undoable={new Set(data.undoable ?? [])}
          returnTo="/admin/runs"
        />
      )}

      {role === "owner" && problems.length > 0 && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900" role="alert">
          <p className="font-semibold">ADMIN_USERS has entries that were ignored:</p>
          <ul className="list-disc pl-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function LoginForm({
  failed,
  locked,
  lockMinutes,
  demoUsers,
}: {
  failed: boolean;
  locked: boolean;
  lockMinutes: number;
  /** Demo mode only: the published demo accounts. */
  demoUsers?: ReadonlyArray<{ name: string; role: string; token: string }>;
}) {
  return (
    <main className="flex-1 flex items-center justify-center px-4 py-16">
      <form
        action={loginAction}
        className="glass-card-strong rounded-2xl p-6 w-full max-w-sm space-y-4"
      >
        <h1 className="text-xl font-bold text-violet-950">PortalGo admin</h1>
        <label className="block text-sm font-semibold text-violet-800">
          Admin token
          <input
            type="password"
            name="token"
            autoComplete="off"
            required
            className="mt-1 w-full rounded-xl border border-violet-200 bg-white/80 px-3 py-2"
          />
        </label>
        {failed && (
          <p className="text-sm text-red-700" role="alert">
            That token didn&apos;t match.
          </p>
        )}
        {locked && (
          <p className="text-sm text-red-700" role="alert">
            Too many failed attempts from this network. Try again in up to {lockMinutes} minutes.
          </p>
        )}
        <button type="submit" className="btn-primary rounded-xl px-4 py-2 w-full">
          Sign in
        </button>
        {demoUsers && (
          <div className="rounded-xl bg-violet-50 border border-violet-200 p-3 text-xs text-violet-900 space-y-1">
            <p className="font-semibold">Demo accounts (public on purpose: this is sample data)</p>
            <ul className="space-y-0.5">
              {demoUsers.map((u) => (
                <li key={u.name}>
                  <strong>{u.role}</strong> ({u.name}): <code className="font-mono">{u.token}</code>
                </li>
              ))}
            </ul>
            <p>Sign in as the owner to see everything, then as the viewer to see what read-only looks like.</p>
          </div>
        )}
      </form>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass-card rounded-xl p-4">
      <p className="text-xs font-semibold text-violet-600 uppercase tracking-wide">
        {label}
      </p>
      <p className="mt-1 text-2xl font-bold text-violet-950">{value}</p>
    </div>
  );
}

function CountList({
  title,
  rows,
}: {
  title: string;
  rows: { key: string; count: number }[];
}) {
  return (
    <div className="glass-card rounded-xl p-4">
      <h2 className="text-sm font-bold text-violet-900 mb-2">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-violet-600">None in this window.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {rows.map((r) => (
            <li key={r.key} className="flex justify-between gap-3">
              <span className="font-mono text-violet-900 truncate">{r.key}</span>
              <span className="font-semibold text-violet-700">{r.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default async function AdminRunsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  // Reading request-time data first makes this route dynamic. Without it the page would be
  // prerendered at build time, baking in whatever ADMIN_TOKEN state the build had.
  const params = await searchParams;

  // Secure by default: with no ADMIN_TOKEN the console does not exist.
  if (!isAdminConfigured()) notFound();

  const session = await getAdminSession();
  if (!session) {
    const loginError = first(params.error);
    return (
      <LoginForm
        failed={loginError === "1"}
        locked={loginError === "locked"}
        lockMinutes={getLoginLimitConfig().windowMinutes}
        demoUsers={isDemoMode() ? DEMO_USERS : undefined}
      />
    );
  }

  const status = pick(first(params.status), STATUSES);
  const stage = pick(first(params.stage), STAGES);
  const platform = pick(first(params.platform), PLATFORMS);
  const includeMock = first(params.mode) === "all";
  // A pasted reference ("Ref: 1a2b3c4d") finds one run and overrides the other filters.
  const rawRef = first(params.ref)?.trim() ?? "";
  const ref = rawRef ? parseRunReference(rawRef) : null;
  const badRef = rawRef !== "" && ref === null;
  const days = ref
    ? Math.max(...WINDOWS)
    : (WINDOWS.find((d) => String(d) === first(params.days)) ?? 7);

  const query: RunQuery = {
    sinceDays: days,
    status,
    stage,
    platform,
    mode: includeMock ? undefined : "live",
    ...(ref ? { ref } : {}),
  };
  const [{ rows, error }, controls, alertStatus] = await Promise.all([
    listRuns(query),
    loadControls(session.role),
    loadStatus(),
  ]);
  const summary = summarizeRuns(rows);
  const controlsCode = first(params.controls) ?? "";
  const controlsNotice = CONTROL_NOTICES[controlsCode]
    ? `${CONTROL_NOTICES[controlsCode]}${controlsCode === "undo_unavailable" ? ` ${first(params.msg) ?? ""}` : ""}`.trim()
    : undefined;

  return (
    <main className="flex-1 pb-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-8 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-violet-950">Generation runs</h1>
            <p className="text-sm text-violet-600">
              Latest {rows.length} run{rows.length === 1 ? "" : "s"} in the last {days} day
              {days === 1 ? "" : "s"}. Email hashes are never shown.
            </p>
          </div>
          <form action={logoutAction}>
            <button type="submit" className="btn-secondary rounded-xl px-4 py-2 text-sm font-semibold">
              Sign out
            </button>
          </form>
        </div>

        <StatusBanner status={alertStatus} />

        {isDemoMode() && <DemoTools role={session.role} notice={first(params.demo)} />}

        <Controls
          data={controls}
          notice={controlsNotice}
          role={session.role}
          problems={adminUserProblems()}
        />

        <form method="get" className="glass-card rounded-xl p-4 flex flex-wrap items-end gap-3 text-sm">
          <label className="font-semibold text-violet-800">
            Find by reference
            <input
              type="text"
              name="ref"
              defaultValue={rawRef}
              placeholder="1a2b3c4d"
              autoComplete="off"
              spellCheck={false}
              className="mt-1 block w-32 rounded-lg border border-violet-200 bg-white px-2 py-1 font-mono"
            />
          </label>
          <label className="font-semibold text-violet-800">
            Window
            <select name="days" defaultValue={String(days)} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              {WINDOWS.map((d) => (
                <option key={d} value={d}>{d} day{d === 1 ? "" : "s"}</option>
              ))}
            </select>
          </label>
          <label className="font-semibold text-violet-800">
            Status
            <select name="status" defaultValue={status ?? ""} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              <option value="">All</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="font-semibold text-violet-800">
            Failed stage
            <select name="stage" defaultValue={stage ?? ""} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              <option value="">Any</option>
              {STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="font-semibold text-violet-800">
            Platform
            <select name="platform" defaultValue={platform ?? ""} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              <option value="">All</option>
              {PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="font-semibold text-violet-800">
            Mode
            <select name="mode" defaultValue={includeMock ? "all" : "live"} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              <option value="live">Live only</option>
              <option value="all">Live + demo</option>
            </select>
          </label>
          <button type="submit" className="btn-primary rounded-xl px-4 py-2 font-semibold">
            Apply
          </button>
        </form>

        {badRef && (
          <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900" role="alert">
            A reference is 8 characters, 0-9 and a-f (for example <code>1a2b3c4d</code>). Showing the usual list instead.
          </p>
        )}
        {ref && (
          <p className="rounded-xl bg-violet-50 border border-violet-200 p-4 text-sm text-violet-900">
            Showing runs with reference <code className="font-mono">{ref}</code> from the last {days} days, ignoring the
            other filters. {rows.length === 0 ? "No run has that reference." : ""}
          </p>
        )}

        {error && (
          <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900" role="alert">
            Could not load runs: {error} Set <code>SUPABASE_SERVICE_ROLE_KEY</code> and run
            the migration in <code>supabase/migrations</code>.
          </p>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Attempted runs" value={String(summary.attempted)} />
          <Stat
            label="Completed"
            value={summary.completionPct == null ? "—" : `${summary.completionPct}%`}
          />
          <Stat
            label="Clean success"
            value={summary.cleanPct == null ? "—" : `${summary.cleanPct}%`}
          />
          <Stat label="p50 latency" value={seconds(summary.p50Ms)} />
          <Stat label="p95 latency" value={seconds(summary.p95Ms)} />
          <Stat
            label="Cache hits"
            value={summary.cacheHitPct == null ? "—" : `${summary.cacheHitPct}%`}
          />
          <Stat label="Refused" value={String(summary.rejected)} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <CountList title="Top failures (stage · code)" rows={summary.topFailures} />
          <CountList title="Refused by guardrails" rows={summary.topRejections} />
          <CountList title="Fallbacks used (runs affected)" rows={summary.topIssues} />
          <div className="glass-card rounded-xl p-4">
            <h2 className="text-sm font-bold text-violet-900 mb-2">Stage latency (p50 / p95)</h2>
            {summary.stageLatency.length === 0 ? (
              <p className="text-sm text-violet-600">No data.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {summary.stageLatency.map((s) => (
                  <li key={s.stage} className="flex justify-between gap-3">
                    <span className="font-mono text-violet-900">{s.stage}</span>
                    <span className="text-violet-700">
                      {seconds(s.p50Ms)} / {seconds(s.p95Ms)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="glass-card-strong rounded-2xl overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-xs uppercase tracking-wide text-violet-600">
              <tr>
                <th className="px-3 py-2">Time (UTC)</th>
                <th className="px-3 py-2">Ref</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Platform</th>
                <th className="px-3 py-2">Failure / fallbacks</th>
                <th className="px-3 py-2">Total</th>
                <th className="px-3 py-2">Places</th>
                <th className="px-3 py-2">Vision</th>
                <th className="px-3 py-2">Video</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-violet-100">
              {rows.map((r) => (
                <tr key={r.id} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap font-mono text-xs">
                    {formatTime(r.created_at)}
                    {r.mode === "mock" && (
                      <span className="ml-2 rounded bg-violet-100 px-1.5 py-0.5 text-violet-700">demo</span>
                    )}
                    {r.cache_hit && (
                      <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-sky-800">cache</span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-violet-700">{runReference(r.id) || "—"}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[r.status]}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">{r.platform}</td>
                  <td className="px-3 py-2 font-mono text-xs space-y-0.5">
                    {r.error_code && (
                      <div className={r.status === "rejected" ? "text-violet-800 font-semibold" : "text-red-800 font-semibold"}>
                        {r.failure_stage ? `${r.failure_stage} · ` : ""}
                        {r.error_code}
                      </div>
                    )}
                    {r.issues.map((i) => (
                      <div key={`${i.stage}:${i.code}`} className="text-violet-800" title={i.message}>
                        {i.stage} · {i.code}
                        {i.count > 1 ? ` ×${i.count}` : ""}
                      </div>
                    ))}
                    {!r.error_code && r.issues.length === 0 && <span className="text-violet-400">—</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{seconds(r.total_ms)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.places_geocoded ?? "—"} / {r.places_extracted ?? "—"}
                  </td>
                  <td className="px-3 py-2">{r.used_vision ? "yes" : "no"}</td>
                  <td className="px-3 py-2 max-w-[16rem] truncate text-xs text-violet-700" title={r.video_url ?? ""}>
                    {r.video_url ?? "—"}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && !error && (
                <tr>
                  <td colSpan={9} className="px-3 py-6 text-center text-violet-600">
                    No runs match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
