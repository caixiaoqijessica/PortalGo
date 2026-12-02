import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin-page";
import { can } from "@/lib/admin-users";
import {
  RATING_REASON_LABELS,
  WRONG_PLACE_REASON_LABELS,
  type RatingReason,
  type WrongPlaceReason,
} from "@/lib/feedback/types";
import {
  TRIAGE_STATUSES,
  listFeedback,
  type FeedbackRow,
  type TriageStatus,
} from "@/lib/feedback/store";
import { listBacklog } from "@/lib/feedback/store";
import { summarizeFeedback } from "@/lib/feedback/summary";
import { triageFeedbackAction } from "../actions";

export const metadata: Metadata = {
  title: "Feedback · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const TYPES = [
  "rating",
  "wrong_place",
  "suggestion",
  "export_outcome",
  "pmf",
  "price_interest",
] as const;
const WINDOWS = [7, 14, 30, 90];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function label(reason: string): string {
  return (
    (RATING_REASON_LABELS as Record<string, string>)[reason as RatingReason] ??
    (WRONG_PLACE_REASON_LABELS as Record<string, string>)[reason as WrongPlaceReason] ??
    reason
  );
}

function detail(r: FeedbackRow): string {
  if (r.type === "rating") {
    return `${r.rating === "up" ? "👍" : "👎"}${
      r.reasons?.length ? ` — ${r.reasons.map(label).join(", ")}` : ""
    }`;
  }
  if (r.type === "wrong_place") return `${r.place_name ?? "?"} — ${label(r.reason ?? "")}`;
  if (r.type === "pmf") return `Would miss it: ${r.answer ?? "?"} (${r.experience ?? "?"})`;
  return "";
}

export default async function FeedbackPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const session = await requireAdminPage();
  const canTriage = can(session.role, "triage");

  const days = WINDOWS.find((d) => String(d) === first(params.days)) ?? 30;
  const type = TYPES.find((t) => t === first(params.type));
  const status = TRIAGE_STATUSES.find((s) => s === first(params.status)) as
    | TriageStatus
    | undefined;

  const [{ rows, error }, { items: backlog }] = await Promise.all([
    listFeedback({ sinceDays: days, type, status, limit: 300 }),
    listBacklog(),
  ]);
  const summary = summarizeFeedback(rows);
  // Export outcomes and price answers are telemetry, not messages: they feed the "kept" number and
  // /admin/decisions, not the queue. Product-fit answers stay because their free text is worth reading.
  const queue = rows.filter(
    (r) => r.type !== "export_outcome" && r.type !== "price_interest"
  );

  const query = new URLSearchParams();
  query.set("days", String(days));
  if (type) query.set("type", type);
  if (status) query.set("status", status);
  const returnTo = `/admin/feedback?${query.toString()}`;

  return (
    <main className="flex-1 pb-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-6 space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-violet-950">User feedback</h1>
          <p className="text-sm text-violet-600">
            Triage queue: tag each item with a theme, link it to a backlog item and set its status. Visitors are
            anonymous. Free text is shown only here and can contain personal data: clear it after 90 days (see the
            retention statement in supabase/queries/experiments.sql).
          </p>
        </div>

        {first(params.notice) === "forbidden" && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
            Your role can&apos;t triage feedback (operators and owners can).
          </p>
        )}
        {!canTriage && (
          <p className="rounded-xl bg-violet-50 border border-violet-200 p-3 text-sm text-violet-900">
            Read-only: your role ({session.role}) can read feedback but not triage it.
          </p>
        )}
        {first(params.notice) === "error" && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
            That change could not be saved.
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            Could not load feedback: {error} Apply the latest migration in <code>supabase/migrations</code> and set{" "}
            <code>SUPABASE_SERVICE_ROLE_KEY</code>.
          </p>
        )}

        <form method="get" className="glass-card rounded-xl p-4 flex flex-wrap items-end gap-3 text-sm">
          <label className="font-semibold text-violet-800">
            Window
            <select name="days" defaultValue={String(days)} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              {WINDOWS.map((d) => <option key={d} value={d}>{d} days</option>)}
            </select>
          </label>
          <label className="font-semibold text-violet-800">
            Type
            <select name="type" defaultValue={type ?? ""} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              <option value="">All</option>
              {TYPES.map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}
            </select>
          </label>
          <label className="font-semibold text-violet-800">
            Status
            <select name="status" defaultValue={status ?? ""} className="mt-1 block rounded-lg border border-violet-200 bg-white px-2 py-1">
              <option value="">Any</option>
              {TRIAGE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <button type="submit" className="btn-primary rounded-xl px-4 py-2 font-semibold">Apply</button>
        </form>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="glass-card rounded-xl p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">Items</p>
            <p className="mt-1 text-2xl font-bold text-violet-950">{summary.total}</p>
            <p className="text-xs text-violet-600">{summary.newCount} new</p>
          </div>
          <div className="glass-card rounded-xl p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">Thumbs up</p>
            <p className="mt-1 text-2xl font-bold text-violet-950">{summary.thumbsUpPct == null ? "—" : `${summary.thumbsUpPct}%`}</p>
            <p className="text-xs text-violet-600">{summary.thumbsUp} up · {summary.thumbsDown} down</p>
          </div>
          <div className="glass-card rounded-xl p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">Places kept at export</p>
            <p className="mt-1 text-2xl font-bold text-violet-950">{summary.keptPct == null ? "—" : `${summary.keptPct}%`}</p>
            <p className="text-xs text-violet-600">{summary.keptSamples} exports</p>
          </div>
          <div className="glass-card rounded-xl p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">By type</p>
            <ul className="mt-1 text-sm text-violet-900">
              {Object.entries(summary.byType).map(([k, v]) => <li key={k}>{k.replace("_", " ")}: {v}</li>)}
              {summary.total === 0 && <li>—</li>}
            </ul>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[
            { title: "Why lists were rated down", rows: summary.topRatingReasons },
            { title: "Why places were reported", rows: summary.topWrongPlaceReasons },
          ].map((card) => (
            <div key={card.title} className="glass-card rounded-xl p-4">
              <h2 className="text-sm font-bold text-violet-900 mb-2">{card.title}</h2>
              {card.rows.length === 0 ? (
                <p className="text-sm text-violet-600">None in this window.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {card.rows.map((r) => (
                    <li key={r.key} className="flex justify-between gap-3">
                      <span className="text-violet-900">{label(r.key)}</span>
                      <span className="font-semibold text-violet-700">{r.count}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>

        <div className="glass-card-strong rounded-2xl overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-xs uppercase tracking-wide text-violet-600">
              <tr>
                <th className="px-3 py-2">When (UTC)</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">What</th>
                <th className="px-3 py-2">Comment</th>
                <th className="px-3 py-2">Triage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-violet-100">
              {queue.map((r) => (
                <tr key={r.id} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap font-mono text-xs">
                    {r.created_at.replace("T", " ").slice(0, 16)}
                    {r.itinerary_id && <div className="text-violet-500" title={r.itinerary_id}>list {r.itinerary_id.slice(0, 8)}</div>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{r.type.replace("_", " ")}</td>
                  <td className="px-3 py-2">{detail(r)}</td>
                  <td className="px-3 py-2 max-w-[24rem] whitespace-pre-wrap break-words">{r.comment ?? ""}</td>
                  <td className="px-3 py-2">
                    {canTriage ? (
                    <form action={triageFeedbackAction} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="id" value={r.id} />
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <select name="status" defaultValue={r.status} aria-label="Status" className="rounded-lg border border-violet-200 bg-white px-2 py-1">
                        {TRIAGE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                      <input name="theme" defaultValue={r.theme ?? ""} placeholder="theme" aria-label="Theme" maxLength={40} className="w-28 rounded-lg border border-violet-200 bg-white px-2 py-1" />
                      <select name="backlogId" defaultValue={r.backlog_id ?? ""} aria-label="Backlog item" className="max-w-[12rem] rounded-lg border border-violet-200 bg-white px-2 py-1">
                        <option value="">No backlog item</option>
                        {backlog.map((b) => <option key={b.id} value={b.id}>{b.title.slice(0, 40)}</option>)}
                      </select>
                      <button type="submit" className="btn-secondary rounded-lg px-3 py-1 text-xs font-semibold">Save</button>
                    </form>
                    ) : (
                      <span className="text-xs text-violet-700">{r.status}{r.theme ? ` · ${r.theme}` : ""}</span>
                    )}
                  </td>
                </tr>
              ))}
              {queue.length === 0 && !error && (
                <tr><td colSpan={5} className="px-3 py-6 text-center text-violet-600">Nothing to triage with these filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
