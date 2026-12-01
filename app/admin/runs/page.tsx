import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isAdminConfigured, hasAdminSession } from "@/lib/admin-auth";
import { listRuns, type RunQuery, type RunRow } from "@/lib/observability/run-store";
import { summarizeRuns } from "@/lib/observability/stats";
import { loginAction, logoutAction } from "../actions";

export const metadata: Metadata = {
  title: "Runs · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const STATUSES = ["success", "degraded", "failed"] as const;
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
};

function LoginForm({ failed }: { failed: boolean }) {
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
        <button type="submit" className="btn-primary rounded-xl px-4 py-2 w-full">
          Sign in
        </button>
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

  if (!(await hasAdminSession())) {
    return <LoginForm failed={first(params.error) === "1"} />;
  }

  const status = pick(first(params.status), STATUSES);
  const stage = pick(first(params.stage), STAGES);
  const platform = pick(first(params.platform), PLATFORMS);
  const includeMock = first(params.mode) === "all";
  const days =
    WINDOWS.find((d) => String(d) === first(params.days)) ?? 7;

  const query: RunQuery = {
    sinceDays: days,
    status,
    stage,
    platform,
    mode: includeMock ? undefined : "live",
  };
  const { rows, error } = await listRuns(query);
  const summary = summarizeRuns(rows);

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

        <form method="get" className="glass-card rounded-xl p-4 flex flex-wrap items-end gap-3 text-sm">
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

        {error && (
          <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900" role="alert">
            Could not load runs: {error} Set <code>SUPABASE_SERVICE_ROLE_KEY</code> and run
            the migration in <code>supabase/migrations</code>.
          </p>
        )}

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Stat label="Runs" value={String(summary.total)} />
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
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <CountList title="Top failures (stage · code)" rows={summary.topFailures} />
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
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[r.status]}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="px-3 py-2">{r.platform}</td>
                  <td className="px-3 py-2 font-mono text-xs space-y-0.5">
                    {r.error_code && (
                      <div className="text-red-800 font-semibold">
                        {r.failure_stage} · {r.error_code}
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
                  <td colSpan={8} className="px-3 py-6 text-center text-violet-600">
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
