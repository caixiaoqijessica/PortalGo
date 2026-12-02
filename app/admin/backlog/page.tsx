import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin-page";
import { can } from "@/lib/admin-users";
import {
  BACKLOG_STATUSES,
  CONFIDENCE_SCALE,
  IMPACT_SCALE,
  type BacklogItem,
} from "@/lib/feedback/rice";
import { listBacklog, listFeedback } from "@/lib/feedback/store";
import { saveBacklogItemAction } from "../actions";

export const metadata: Metadata = {
  title: "Backlog · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const NOTICES: Record<string, string> = {
  saved: "Saved.",
  error: "That change could not be saved.",
  invalid: "That change wasn't saved.",
  forbidden: "Your role can't edit the backlog (operators and owners can).",
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function ItemForm({ item }: { item?: BacklogItem }) {
  const field = "rounded-lg border border-violet-200 bg-white px-2 py-1 text-sm";
  return (
    <form action={saveBacklogItemAction} className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
      {item && <input type="hidden" name="id" value={item.id} />}
      <label className="col-span-2 md:col-span-3 text-xs font-semibold text-violet-800">
        Title
        <input name="title" required minLength={3} maxLength={120} defaultValue={item?.title ?? ""} className={`mt-1 block w-full ${field}`} />
      </label>
      <label className="text-xs font-semibold text-violet-800">
        Theme
        <input name="theme" maxLength={40} defaultValue={item?.theme ?? ""} className={`mt-1 block w-full ${field}`} />
      </label>
      <label className="text-xs font-semibold text-violet-800">
        Status
        <select name="status" defaultValue={item?.status ?? "idea"} className={`mt-1 block w-full ${field}`}>
          {BACKLOG_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
        </select>
      </label>
      <span />
      <label className="text-xs font-semibold text-violet-800">
        Reach (users/mo)
        <input name="reach" type="number" min={0} max={1000000} step={1} required defaultValue={item?.reach ?? 100} className={`mt-1 block w-full ${field}`} />
      </label>
      <label className="text-xs font-semibold text-violet-800">
        Impact
        <select name="impact" defaultValue={String(item?.impact ?? 1)} className={`mt-1 block w-full ${field}`}>
          {IMPACT_SCALE.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
        </select>
      </label>
      <label className="text-xs font-semibold text-violet-800">
        Confidence
        <select name="confidence" defaultValue={String(item?.confidence ?? 0.8)} className={`mt-1 block w-full ${field}`}>
          {CONFIDENCE_SCALE.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      </label>
      <label className="text-xs font-semibold text-violet-800">
        Effort (person-weeks)
        <input name="effort" type="number" min={0.1} max={520} step={0.1} required defaultValue={item?.effort ?? 1} className={`mt-1 block w-full ${field}`} />
      </label>
      <label className="col-span-2 text-xs font-semibold text-violet-800">
        Notes
        <input name="notes" maxLength={1000} defaultValue={item?.notes ?? ""} className={`mt-1 block w-full ${field}`} />
      </label>
      <button type="submit" className="btn-primary rounded-lg px-3 py-1.5 text-sm font-semibold">
        {item ? "Save" : "Add item"}
      </button>
    </form>
  );
}

export default async function BacklogPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const session = await requireAdminPage();
  const canEdit = can(session.role, "triage");

  const [{ items, error }, linked] = await Promise.all([
    listBacklog(),
    listFeedback({ sinceDays: 365, limit: 1000 }),
  ]);

  // How many feedback items point at each backlog item: evidence for Reach and Confidence.
  const evidence = new Map<string, number>();
  for (const row of linked.rows) {
    if (row.backlog_id) evidence.set(row.backlog_id, (evidence.get(row.backlog_id) ?? 0) + 1);
  }

  const notice = NOTICES[first(params.notice) ?? ""];

  return (
    <main className="flex-1 pb-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-6 space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-violet-950">Product backlog (RICE)</h1>
          <p className="text-sm text-violet-600">
            Score = (Reach × Impact × Confidence) ÷ Effort. Sorted highest first. Link feedback to an item from the
            Feedback page; the count here is your evidence.
          </p>
        </div>

        <div className="glass-card rounded-xl p-4 text-sm text-violet-900 space-y-1">
          <p><strong>Reach:</strong> users affected per month (use feedback counts and run volumes, not hope).</p>
          <p><strong>Impact:</strong> 3 massive · 2 high · 1 medium · 0.5 low · 0.25 minimal.</p>
          <p><strong>Confidence:</strong> 100% you have data · 80% some evidence · 50% a guess. Lower it when evidence is thin.</p>
          <p><strong>Effort:</strong> person-weeks for design, build, QA and rollout together.</p>
        </div>

        {notice && (
          <p role="status" className="rounded-xl bg-violet-50 border border-violet-200 p-3 text-sm text-violet-900">
            {notice} {first(params.notice) === "invalid" ? first(params.msg) : ""}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            Could not load the backlog: {error} Apply the latest migration in <code>supabase/migrations</code>.
          </p>
        )}

        {canEdit ? (
          <section className="glass-card-strong rounded-2xl p-4 space-y-3" aria-labelledby="add-item">
            <h2 id="add-item" className="text-sm font-bold text-violet-900">Add an item</h2>
            <ItemForm />
          </section>
        ) : (
          <p className="rounded-lg bg-violet-50 border border-violet-200 px-3 py-2 text-sm text-violet-900">
            Read-only: your role ({session.role}) can&apos;t edit the backlog.
          </p>
        )}

        <div className="space-y-3">
          {items.map((item) => (
            <details key={item.id} className="glass-card rounded-xl p-4">
              <summary className="cursor-pointer flex flex-wrap items-center gap-3">
                <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-sm font-bold text-violet-900">
                  {item.rice_score}
                </span>
                <span className="font-semibold text-violet-950">{item.title}</span>
                <span className="text-xs text-violet-600">
                  {item.status.replace("_", " ")}
                  {item.theme ? ` · ${item.theme}` : ""} · R {item.reach.toLocaleString()} · I {item.impact} · C{" "}
                  {Math.round(item.confidence * 100)}% · E {item.effort}w · {evidence.get(item.id) ?? 0} feedback
                </span>
              </summary>
              {canEdit && (
                <div className="mt-3">
                  <ItemForm item={item} />
                </div>
              )}
            </details>
          ))}
          {items.length === 0 && !error && (
            <p className="text-sm text-violet-600">No items yet. Add the first one above.</p>
          )}
        </div>
      </div>
    </main>
  );
}
