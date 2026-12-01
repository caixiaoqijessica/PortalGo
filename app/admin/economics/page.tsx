import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin-page";
import {
  activityStats,
  baseInputFrom,
  computeEconomics,
  measureCosts,
  parseEconomicsInput,
  sensitivity,
  type EconomicsInput,
  type RunForCost,
} from "@/lib/economics/unit-economics";
import {
  ACTIVITY_ROW_LIMIT,
  listActivityRows,
  listCostRates,
} from "@/lib/observability/run-store";

export const metadata: Metadata = {
  title: "Unit economics · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const usd = (n: number | null, digits = 2) =>
  n == null ? "unknown" : `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(digits)}`;
const pct = (n: number | null) => (n == null ? "unknown" : `${Math.round(n * 10) / 10}%`);

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

type FieldDef = {
  name: keyof EconomicsInput;
  label: string;
  kind: "assumption" | "measured";
  step: string;
  hint?: string;
};

const FIELDS: FieldDef[] = [
  { name: "priceUsd", label: "Price per month (USD)", kind: "assumption", step: "0.5" },
  { name: "conversionPct", label: "Active users who pay (%)", kind: "assumption", step: "0.5", hint: "Haircut stated interest heavily; stated yes ≠ purchases." },
  { name: "activeUsersPerMonth", label: "Monthly active users", kind: "assumption", step: "50", hint: "A planning scale, not today's number." },
  { name: "paymentFeePct", label: "Payment fee (%)", kind: "assumption", step: "0.1", hint: "Check your provider's current pricing." },
  { name: "paymentFixedFeeUsd", label: "Payment fixed fee per charge (USD)", kind: "assumption", step: "0.05" },
  { name: "refundRatePct", label: "Refunds (% of revenue)", kind: "assumption", step: "1" },
  { name: "fixedMonthlyCostUsd", label: "Fixed costs per month (USD)", kind: "assumption", step: "5", hint: "Hosting, databases, domain, tools." },
  { name: "paidUserRunsMultiplier", label: "Paying users run × more than free users", kind: "assumption", step: "0.5" },
  { name: "runsPerActiveUserPerMonth", label: "Completed lists per active user per month", kind: "measured", step: "0.1" },
  { name: "avgCostPerPaidRunUsd", label: "Average cost per paid run (USD)", kind: "measured", step: "0.001", hint: "Needs unit prices in api_cost_rates." },
  { name: "cacheHitShare", label: "Cache hit share (0–1)", kind: "measured", step: "0.05", hint: "0.2 = 20% of runs are free." },
];

export default async function EconomicsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  await requireAdminPage();

  const [activity, costRates] = await Promise.all([
    listActivityRows(28),
    listCostRates(),
  ]);
  const measured = measureCosts(activity.rows as RunForCost[], costRates.rates);
  const stats = activityStats(activity.rows);
  const base = baseInputFrom(measured, stats);

  const flat = Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, first(v)])
  );
  const input = parseEconomicsInput(flat, base);
  const out = computeEconomics(input);

  const prices = [0.6, 0.8, 1, 1.25, 1.5].map((m) => Math.round(input.priceUsd * m * 2) / 2);
  const conversions = [1, 2, 3, 5, 8, 10];
  const grid = sensitivity(input, [...new Set(prices)].filter((p) => p > 0), conversions);

  const capped = activity.rows.length >= ACTIVITY_ROW_LIMIT;

  return (
    <main className="flex-1 pb-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-6 space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-violet-950">Unit economics</h1>
          <p className="text-sm text-violet-600">
            What a paid plan would have to earn to cover what each user costs. Measured numbers come from the run log
            (last 28 days); everything marked <em>assumption</em> is a placeholder you must replace. See
            docs/unit-economics.md.
          </p>
        </div>

        {(activity.error || costRates.error) && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            Could not load measured data: {activity.error ?? costRates.error} Measured values fall back to placeholders.
          </p>
        )}
        {!measured.ratesConfigured && !activity.error && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            Every unit price in <code>api_cost_rates</code> is 0, so cost per run is <strong>unknown</strong> (shown as
            such, not as free). Fill in each provider&apos;s current price per call, then reload.
          </p>
        )}
        {capped && (
          <p className="text-xs text-violet-700">
            Capped at the newest {ACTIVITY_ROW_LIMIT.toLocaleString()} runs; older runs in the window are not counted.
          </p>
        )}

        <section className="glass-card rounded-xl p-4" aria-labelledby="measured">
          <h2 id="measured" className="text-sm font-bold text-violet-900 mb-2">Measured (last 28 days)</h2>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            {[
              ["Attempted runs", String(measured.attempted)],
              ["Served from cache", pct(measured.cacheHitShare == null ? null : measured.cacheHitShare * 100)],
              ["Paid runs / completed", `${measured.paidRuns} / ${measured.completedPaidRuns}`],
              ["Avg cost per paid run", usd(measured.avgCostPerPaidRunUsd, 4)],
              ["Avg cost per delivered list", usd(measured.avgCostPerCompletedRunUsd, 4)],
              ["Spend wasted on failed runs", pct(measured.wasteShare == null ? null : measured.wasteShare * 100)],
              ["Active users (email or browser)", String(stats.subjects)],
              ["Completed lists per active user", stats.runsPerSubject == null ? "unknown" : stats.runsPerSubject.toFixed(2)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-semibold uppercase tracking-wide text-violet-600">{k}</dt>
                <dd className="text-lg font-bold text-violet-950">{v}</dd>
              </div>
            ))}
          </dl>
        </section>

        <form method="get" className="glass-card-strong rounded-2xl p-4 space-y-3">
          <h2 className="text-sm font-bold text-violet-900">Inputs</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {FIELDS.map((f) => (
              <label key={f.name} className="text-sm font-semibold text-violet-800">
                {f.label}{" "}
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${f.kind === "measured" ? "bg-sky-100 text-sky-800" : "bg-amber-100 text-amber-800"}`}>
                  {f.kind}
                </span>
                <input
                  type="number"
                  name={f.name}
                  step={f.step}
                  min={0}
                  defaultValue={Number(input[f.name].toFixed(4))}
                  className="mt-1 block w-full rounded-lg border border-violet-200 bg-white px-2 py-1"
                />
                {f.hint && <span className="block text-xs font-normal text-violet-600">{f.hint}</span>}
              </label>
            ))}
          </div>
          <button type="submit" className="btn-primary rounded-xl px-4 py-2 text-sm font-semibold">Recalculate</button>
        </form>

        <section className="glass-card rounded-xl p-4" aria-labelledby="outputs">
          <h2 id="outputs" className="text-sm font-bold text-violet-900 mb-2">Result</h2>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            {[
              ["Cost to serve a free user / month", usd(out.costPerFreeUserUsd, 4)],
              ["Cost to serve a paying user / month", usd(out.costPerPayingUserUsd, 4)],
              ["Net revenue per paying user (after fees, refunds)", usd(out.netRevenuePerPayingUserUsd)],
              ["Contribution per paying user", usd(out.contributionPerPayingUserUsd)],
              ["Contribution margin", pct(out.contributionMarginPct)],
              ["Paying users", out.payingUsers.toFixed(1)],
              ["Monthly revenue", usd(out.monthlyRevenueUsd)],
              ["Monthly profit", usd(out.monthlyProfitUsd)],
              ["Break-even conversion", out.breakEvenConversionPct == null ? "never at this price" : pct(out.breakEvenConversionPct)],
              ["Break-even paying users", out.breakEvenPayingUsers == null ? "—" : out.breakEvenPayingUsers.toFixed(1)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-semibold uppercase tracking-wide text-violet-600">{k}</dt>
                <dd className="text-lg font-bold text-violet-950">{v}</dd>
              </div>
            ))}
          </dl>
          {out.breakEvenConversionPct != null && out.breakEvenConversionPct > 100 && (
            <p className="mt-2 text-sm text-red-800">
              Break-even needs more than 100% of users to pay: not achievable at these inputs.
            </p>
          )}
        </section>

        <section className="glass-card rounded-xl p-4 overflow-x-auto" aria-labelledby="sens">
          <h2 id="sens" className="text-sm font-bold text-violet-900 mb-2">
            Monthly profit by price and conversion (other inputs as above)
          </h2>
          <table className="text-sm w-full">
            <thead className="text-xs uppercase tracking-wide text-violet-600">
              <tr>
                <th className="px-3 py-2 text-left">Price \ pays</th>
                {conversions.map((c) => <th key={c} className="px-3 py-2 text-right">{c}%</th>)}
              </tr>
            </thead>
            <tbody>
              {grid.map((row) => (
                <tr key={row.price} className="border-t border-violet-100">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">${row.price}</th>
                  {row.cells.map((c) => (
                    <td key={c.conversionPct} className={`px-3 py-2 text-right font-mono ${c.profitUsd >= 0 ? "text-emerald-800" : "text-red-800"}`}>
                      {usd(c.profitUsd, 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  );
}
