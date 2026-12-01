import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin-page";
import { isFirebaseConfigured, countProWaitlist } from "@/lib/firebase-admin";
import {
  accountsDemandGate,
  economicsGate,
  pmfGate,
  priceGate,
  priceInterestTable,
  remoteOpensGate,
  repeatUseGate,
  summarizeGates,
  THRESHOLDS,
  waitlistGate,
  type DecisionVerdict,
  type Gate,
} from "@/lib/decisions/gates";
import {
  activityStats,
  baseInputFrom,
  computeEconomics,
  measureCosts,
  type RunForCost,
} from "@/lib/economics/unit-economics";
import { countFeedbackByTheme, listSurveyRows } from "@/lib/feedback/store";
import { readMetricTotal } from "@/lib/metrics/counters";
import { ACTIVITY_ROW_LIMIT, listActivityRows, listCostRates } from "@/lib/observability/run-store";
import { parsePricePoints, surveyEnabled } from "@/lib/survey/price";

export const metadata: Metadata = {
  title: "Decision gates · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Run a data source; a failure becomes "unavailable" so the page still renders. */
async function settle<T>(work: () => Promise<T>): Promise<{ value: T | null; error?: string }> {
  try {
    return { value: await work() };
  } catch (err) {
    return { value: null, error: err instanceof Error ? err.message : "unavailable" };
  }
}

const STATUS: Record<Gate["status"], { label: string; cls: string }> = {
  met: { label: "Met", cls: "bg-emerald-100 text-emerald-800" },
  not_met: { label: "Not met", cls: "bg-red-100 text-red-800" },
  insufficient_data: { label: "Collecting data", cls: "bg-amber-100 text-amber-800" },
};

const VERDICT: Record<DecisionVerdict, { text: string; cls: string }> = {
  collecting_evidence: {
    text: "Collecting evidence: at least one gate doesn't have enough data to judge yet.",
    cls: "bg-amber-50 border-amber-200 text-amber-900",
  },
  not_yet: {
    text: "Not yet: there is enough data and at least one gate isn't met. Don't build.",
    cls: "bg-red-50 border-red-200 text-red-900",
  },
  gate_passed: {
    text: "All gates met: time for a deliberate decision using the decision record. This is permission to look seriously, not an automatic go.",
    cls: "bg-emerald-50 border-emerald-200 text-emerald-900",
  },
};

function GateSection({ title, doc, gates }: { title: string; doc: string; gates: Gate[] }) {
  const summary = summarizeGates(gates);
  const verdict = VERDICT[summary.verdict];
  return (
    <section className="glass-card-strong rounded-2xl p-5 space-y-3" aria-labelledby={`gate-${doc}`}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 id={`gate-${doc}`} className="text-lg font-bold text-violet-950">{title}</h2>
        <span className="text-sm font-semibold text-violet-700">{summary.met} of {summary.total} gates met</span>
        <span className="text-xs text-violet-600">Decision record: docs/decisions/{doc}.md</span>
      </div>
      <p role="status" className={`rounded-lg border px-3 py-2 text-sm ${verdict.cls}`}>{verdict.text}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="text-xs uppercase tracking-wide text-violet-600">
            <tr>
              <th className="px-3 py-2">Gate</th>
              <th className="px-3 py-2">Now</th>
              <th className="px-3 py-2">Needs</th>
              <th className="px-3 py-2">Sample</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-violet-100">
            {gates.map((g) => (
              <tr key={g.id} className="align-top">
                <td className="px-3 py-2">
                  <div className="font-semibold text-violet-950">{g.label}</div>
                  <div className="text-xs text-violet-700">{g.metric}</div>
                  {g.note && <div className="text-xs text-violet-500 mt-0.5">{g.note}</div>}
                </td>
                <td className="px-3 py-2 font-mono text-xs">{g.value}</td>
                <td className="px-3 py-2 font-mono text-xs">{g.threshold}</td>
                <td className="px-3 py-2 text-xs">{g.minN > 0 ? `${g.n} (need ${g.minN})` : g.n}</td>
                <td className="px-3 py-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[g.status].cls}`}>
                    {STATUS[g.status].label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default async function DecisionsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  await requireAdminPage();

  const firebase = isFirebaseConfigured();
  const [activity, costRates, survey, remote, themed, waitlist] = await Promise.all([
    listActivityRows(28),
    listCostRates(),
    listSurveyRows(90),
    settle(() => (firebase ? readMetricTotal("list_remote_open", 28) : Promise.resolve<number | null>(null))),
    countFeedbackByTheme("accounts", 90),
    settle(() => (firebase ? countProWaitlist() : Promise.resolve<number | null>(null))),
  ]);

  const stats = activityStats(activity.rows);
  const measured = measureCosts(activity.rows as RunForCost[], costRates.rates);
  const completedLists = activity.rows.filter(
    (r) => r.mode === "live" && (r.status === "success" || r.status === "degraded")
  ).length;

  // Price table and the target price the payments gates are judged at.
  const points = parsePricePoints(process.env.PRICE_TEST_POINTS_USD);
  const table = priceInterestTable(survey.rows);
  const options = [...new Set([...points, ...table.map((r) => r.priceUsd)])].sort((a, b) => a - b);
  const requested = Number(first(params.price));
  const target = options.includes(requested)
    ? requested
    : points.length > 0
      ? points[Math.floor(points.length / 2)]
      : (table[0]?.priceUsd ?? null);
  const targetRow = table.find((r) => r.priceUsd === target);

  const economics =
    measured.ratesConfigured && target != null
      ? computeEconomics({ ...baseInputFrom(measured, stats), priceUsd: target })
      : null;

  const accounts: Gate[] = [
    repeatUseGate(activity.rows),
    remoteOpensGate(remote.value, completedLists),
    accountsDemandGate(themed.count),
  ];
  const payments: Gate[] = [
    pmfGate(survey.rows),
    priceGate(table, target),
    waitlistGate(waitlist.value),
    economicsGate(economics, targetRow?.yesPct ?? null),
  ];

  const errors = [activity.error, costRates.error, survey.error, remote.error, themed.error, waitlist.error].filter(Boolean);

  return (
    <main className="flex-1 pb-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-6 space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-violet-950">Decision gates</h1>
          <p className="text-sm text-violet-600">
            The evidence required before building user accounts or payments. Each gate needs its threshold AND enough
            data. Thresholds are proposals, agreed before looking at results (<code>THRESHOLDS</code> in
            lib/decisions/gates.ts). Nothing here builds anything.
          </p>
        </div>

        {!surveyEnabled() && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            The research survey is off, so the payment gates can&apos;t collect data. Set <code>SURVEY_ENABLED=true</code>{" "}
            (and <code>PRICE_TEST_POINTS_USD</code>, e.g. <code>3,5,8</code>, to ask the price question).
          </p>
        )}
        {errors.length > 0 && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            Some data sources are unavailable ({errors.join("; ")}). Gates that depend on them show as collecting data.
            Apply the latest migration and set <code>SUPABASE_SERVICE_ROLE_KEY</code> / Firebase variables.
          </p>
        )}
        {activity.rows.length >= ACTIVITY_ROW_LIMIT && (
          <p className="text-xs text-violet-700">
            Run-based gates are capped at the newest {ACTIVITY_ROW_LIMIT.toLocaleString()} runs in the window.
          </p>
        )}

        <GateSection title="Build user accounts?" doc="0001-user-accounts" gates={accounts} />
        <GateSection title="Build payments?" doc="0002-payments-and-pricing" gates={payments} />

        <section className="glass-card rounded-xl p-4 space-y-3" aria-labelledby="price-table">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="price-table" className="text-sm font-bold text-violet-900">Price interest by price point (90 days)</h2>
            {options.length > 0 && (
              <form method="get" className="flex items-end gap-2 text-sm">
                <label className="font-semibold text-violet-800">
                  Target price
                  <select name="price" defaultValue={target ?? ""} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
                    {options.map((p) => <option key={p} value={p}>${p}/month</option>)}
                  </select>
                </label>
                <button type="submit" className="btn-secondary rounded-lg px-3 py-1.5 font-semibold">Judge at this price</button>
              </form>
            )}
          </div>
          {table.length === 0 ? (
            <p className="text-sm text-violet-600">No price answers yet.</p>
          ) : (
            <table className="w-full text-sm text-left">
              <thead className="text-xs uppercase tracking-wide text-violet-600">
                <tr><th className="px-3 py-2">Price</th><th className="px-3 py-2">Answers</th><th className="px-3 py-2">Yes</th><th className="px-3 py-2">Maybe</th><th className="px-3 py-2">No</th><th className="px-3 py-2">Yes rate</th></tr>
              </thead>
              <tbody className="divide-y divide-violet-100">
                {table.map((r) => (
                  <tr key={r.priceUsd} className={r.priceUsd === target ? "bg-violet-50/70" : ""}>
                    <td className="px-3 py-2 font-semibold">${r.priceUsd}</td>
                    <td className="px-3 py-2">{r.n}</td>
                    <td className="px-3 py-2">{r.yes}</td>
                    <td className="px-3 py-2">{r.maybe}</td>
                    <td className="px-3 py-2">{r.no}</td>
                    <td className="px-3 py-2">{r.yesPct == null ? "—" : `${Math.round(r.yesPct * 10) / 10}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="text-xs text-violet-600">
            Each visitor is asked about one price only, so rows are independent samples. Stated willingness to pay
            overstates real purchases: the economics gate assumes only {THRESHOLDS.statedToActualFactor * 100}% of stated
            &quot;yes&quot; would really pay.
          </p>
        </section>
      </div>
    </main>
  );
}
