import type { Metadata } from "next";
import { requireAdminPage } from "@/lib/admin-page";
import { can, experimentPermission, type Role } from "@/lib/admin-users";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import {
  EXPERIMENTS,
  EXPERIMENT_KEYS,
  isExperimentKey,
  type ExperimentKey,
} from "@/lib/experiments/definitions";
import {
  experimentsDisabledByEnv,
  isRunning,
  validateSetting,
  type ExperimentConfig,
} from "@/lib/experiments/config";
import { reviewExperimentChange, type ChangeReview } from "@/lib/experiments/review";
import { planUndo } from "@/lib/guardrails/undo";
import { AuditList } from "../_components/AuditList";
import {
  analyzeExperiment,
  type ArmStats,
  type ExperimentResult,
} from "@/lib/experiments/analysis";
import {
  FirestoreExperimentStore,
  FirestoreFlagStore,
} from "@/lib/guardrails/firestore-stores";
import type { AuditEntry } from "@/lib/guardrails/flags";
import { listQualitySignals } from "@/lib/feedback/store";
import { listRuns } from "@/lib/observability/run-store";
import { reviewExperimentAction, updateExperimentAction } from "../actions";

export const metadata: Metadata = {
  title: "Experiments · PortalGo admin",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const WINDOW_DAYS = 14;

const NOTICES: Record<string, string> = {
  saved: "Saved. The change is audited and takes effect within about 10 seconds.",
  confirm: "Type the experiment's name in full to send more than 50% of users to the treatment.",
  reason: "A reason is required to start or change an experiment (at least 3 characters). It is saved in the audit log.",
  forbidden: "Your role isn't allowed to make that change. Operators can set up to 50%; above that needs an owner.",
  undone: "Undone. The reversal is in the audit log.",
  undo_unavailable: "That change can't be undone:",
  nofirebase: "Firebase is not configured on the server, so allocations can't be saved.",
  unknown: "Unknown experiment.",
  invalid: "That change wasn't saved.",
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function seconds(ms: number | null): string {
  return ms == null ? "—" : `${(ms / 1000).toFixed(1)}s`;
}

function pctText(v: number | null): string {
  return v == null ? "—" : `${v}%`;
}

function ArmRow({ label, a }: { label: string; a: ArmStats }) {
  return (
    <tr>
      <th scope="row" className="px-3 py-2 text-left font-semibold">{label}</th>
      <td className="px-3 py-2">{a.n}</td>
      <td className="px-3 py-2">{pctText(a.completionPct)}</td>
      <td className="px-3 py-2">{pctText(a.cleanPct)}</td>
      <td className="px-3 py-2">{seconds(a.p50Ms)} / {seconds(a.p95Ms)}</td>
      <td className="px-3 py-2">{a.avgPlaces ?? "—"}</td>
      <td className="px-3 py-2">
        {pctText(a.thumbsUpPct)}
        <span className="text-violet-500"> ({a.thumbsUp + a.thumbsDown})</span>
      </td>
      <td className="px-3 py-2">
        {pctText(a.keptPct)}
        <span className="text-violet-500"> ({a.keptSamples})</span>
      </td>
    </tr>
  );
}

function ResultsTable({ result }: { result: ExperimentResult }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs uppercase tracking-wide text-violet-600">
          <tr>
            <th className="px-3 py-2 text-left">Arm</th>
            <th className="px-3 py-2 text-left">Runs</th>
            <th className="px-3 py-2 text-left">Completed</th>
            <th className="px-3 py-2 text-left">Clean</th>
            <th className="px-3 py-2 text-left">p50 / p95</th>
            <th className="px-3 py-2 text-left">Avg places</th>
            <th className="px-3 py-2 text-left">👍 rate (n)</th>
            <th className="px-3 py-2 text-left">Places kept (n)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-violet-100">
          <ArmRow label="Control" a={result.control} />
          <ArmRow label="Treatment" a={result.treatment} />
        </tbody>
      </table>
    </div>
  );
}

function ExperimentCard({
  expKey,
  config,
  result,
  audit,
  undoable,
  role,
}: {
  expKey: ExperimentKey;
  config: ExperimentConfig;
  result: ExperimentResult;
  audit: AuditEntry[];
  undoable: ReadonlySet<string>;
  role: Role;
}) {
  const def = EXPERIMENTS[expKey];
  const setting = config[expKey];
  const running = isRunning(setting);
  const percent = setting?.treatmentPercent ?? 0;

  return (
    <section className="glass-card-strong rounded-2xl p-5 space-y-4" aria-labelledby={`exp-${expKey}`}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={`exp-${expKey}`} className="text-lg font-bold text-violet-950">{def.title}</h2>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
            running ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-700"
          }`}
        >
          {running ? `Running · ${percent}% treatment` : "Off"}
        </span>
        <span className="text-xs text-violet-600">
          {def.consumer === "client" ? "browser-side" : "pipeline-side"}
          {setting?.updatedAt ? ` · changed ${setting.updatedAt.replace("T", " ").slice(0, 16)}Z` : ""}
        </span>
      </div>

      <div className="text-sm text-violet-900 space-y-1">
        <p><strong>Hypothesis:</strong> {def.hypothesis}</p>
        <p><strong>Control:</strong> {def.controlDescription}.</p>
        <p><strong>Primary metric:</strong> {def.primaryMetric}.</p>
        <p><strong>Guardrails:</strong> {def.guardrails.join(" · ")}.</p>
      </div>

      {def.consumer === "client" ? (
        <p className="rounded-lg bg-sky-50 border border-sky-200 px-3 py-2 text-sm text-sky-900">
          Activation and email capture are measured in GA4 (segment by <code>exp_email_gate</code>);
          see docs/experiments.md. The table below shows pipeline outcomes by arm, which is only a
          sanity check for this experiment.
        </p>
      ) : null}

      <ResultsTable result={result} />

      <ul className="space-y-1 text-sm text-violet-800 list-disc pl-5">
        {result.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
      {result.warnings.map((w) => (
        <p key={w} role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-900">
          {w}
        </p>
      ))}

      {can(role, "experiment") ? (
        <>
          <form action={reviewExperimentAction} className="space-y-3 rounded-xl bg-white/60 p-4">
            <input type="hidden" name="key" value={expKey} />
            <div className="flex flex-wrap gap-4 items-end">
              <label className="text-sm font-semibold text-violet-800">
                Treatment share (%)
                <input
                  type="number"
                  name="treatmentPercent"
                  min={0}
                  max={100}
                  step={0.5}
                  defaultValue={percent}
                  className="mt-1 block w-28 rounded-lg border border-violet-200 bg-white px-2 py-1"
                />
              </label>
              {def.params.map((spec) => (
                <label key={spec.name} className="text-sm font-semibold text-violet-800">
                  {spec.label}
                  <input
                    name={`param_${spec.name}`}
                    type={spec.kind === "int" ? "number" : "text"}
                    {...(spec.kind === "int" ? { min: spec.min, max: spec.max, step: 1 } : {})}
                    defaultValue={String(setting?.params[spec.name] ?? spec.suggested ?? "")}
                    className="mt-1 block w-52 rounded-lg border border-violet-200 bg-white px-2 py-1"
                  />
                  {spec.kind === "string" && <span className="block text-xs font-normal text-violet-600">{spec.hint}</span>}
                </label>
              ))}
              <label className="text-sm font-semibold text-violet-800 grow min-w-[12rem]">
                Reason (required; saved in the audit log)
                <input
                  name="note"
                  maxLength={200}
                  placeholder="Why this change?"
                  className="mt-1 block w-full rounded-lg border border-violet-200 bg-white px-2 py-1"
                />
              </label>
            </div>
            <p className="text-xs text-violet-600">
              Suggested ramp: 0 → 10 → 25 → 50 → 100. Hold each step long enough to cover your slow and busy days, and
              check guardrails before moving up. Raising the share only ever <em>adds</em> users to treatment. You will see
              what the change does before it is applied; above 50% an owner must apply it and type the experiment&apos;s name.
            </p>
            <button type="submit" className="btn-primary rounded-xl px-4 py-2 text-sm font-semibold">
              Review change
            </button>
          </form>

          {running && (
            <form action={updateExperimentAction}>
              <input type="hidden" name="key" value={expKey} />
              <input type="hidden" name="treatmentPercent" value="0" />
              {def.params.map((spec) => (
                <input key={spec.name} type="hidden" name={`param_${spec.name}`} value={String(setting?.params[spec.name] ?? "")} />
              ))}
              <input type="hidden" name="note" value="Stopped from the console" />
              <button type="submit" className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white">
                Stop experiment (everyone back to control)
              </button>
            </form>
          )}
        </>
      ) : (
        <p className="rounded-lg bg-violet-50 border border-violet-200 px-3 py-2 text-sm text-violet-900">
          Read-only: your role ({role}) can&apos;t change experiments.
        </p>
      )}

      <AuditList entries={audit} undoable={undoable} returnTo="/admin/experiments" />
    </section>
  );
}

/**
 * Step 2 of a change: what it will do, before it is applied. Everything shown here is re-checked
 * by the server action when "Apply" is pressed; this panel is a courtesy, not a gate.
 */
function ReviewPanel({
  expKey,
  review,
  percent,
  params,
  note,
  role,
}: {
  expKey: ExperimentKey;
  review: ChangeReview;
  percent: number;
  params: Record<string, string>;
  note?: string;
  role: Role;
}) {
  // The same rule the server applies, so the screen never offers a button the server would refuse.
  const blocked = !can(role, experimentPermission(percent));

  return (
    <section
      className="rounded-2xl border-2 border-violet-400 bg-white p-5 space-y-3"
      aria-labelledby="review-heading"
    >
      <p className="text-xs font-bold uppercase tracking-wide text-violet-700">Review before applying</p>
      <h2 id="review-heading" className="text-lg font-bold text-violet-950">{review.headline}</h2>
      {review.lines.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-violet-900 space-y-1">
          {review.lines.map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
      {review.warnings.map((w) => (
        <p key={w} role="alert" className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900">{w}</p>
      ))}
      {note && <p className="text-sm text-violet-900"><strong>Reason:</strong> {note}</p>}

      {blocked ? (
        <p role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-900">
          {review.needsOwner
            ? `Your role (${role}) can't apply a share above 50%. Ask an owner to apply this change.`
            : `Your role (${role}) can't change experiments.`}
        </p>
      ) : review.kind === "none" ? null : (
        <form action={updateExperimentAction} className="space-y-3">
          <input type="hidden" name="key" value={expKey} />
          <input type="hidden" name="treatmentPercent" value={String(percent)} />
          {Object.entries(params).map(([name, value]) => (
            <input key={name} type="hidden" name={`param_${name}`} value={value} />
          ))}
          {note && <input type="hidden" name="note" value={note} />}
          {review.needsTypedConfirm && (
            <label className="block text-sm font-semibold text-violet-900">
              Type <code className="rounded bg-violet-100 px-1">{expKey}</code> to confirm
              <input
                name="confirmText"
                autoComplete="off"
                spellCheck={false}
                required
                className="mt-1 block w-64 rounded-lg border border-violet-300 bg-white px-2 py-1 font-mono font-normal"
              />
            </label>
          )}
          <button type="submit" className="btn-primary rounded-xl px-4 py-2 text-sm font-semibold">
            Apply change
          </button>
        </form>
      )}
      <a href="/admin/experiments" className="inline-block text-sm font-semibold text-violet-700 underline">
        Cancel
      </a>
    </section>
  );
}

export default async function ExperimentsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  // Read request data first so this page is rendered per request, then gate.
  const params = await searchParams;
  const session = await requireAdminPage();

  let config: ExperimentConfig = {};
  let audit: AuditEntry[] = [];
  let generation: Awaited<ReturnType<FirestoreFlagStore["readGenerationFlag"]>> = null;
  let loadError: string | null = null;
  if (isFirebaseConfigured()) {
    try {
      const flags = new FirestoreFlagStore();
      [config, audit, generation] = await Promise.all([
        new FirestoreExperimentStore().read(),
        flags.recentAudit(50),
        flags.readGenerationFlag(),
      ]);
    } catch (err) {
      loadError = err instanceof Error ? err.message : "Could not read experiment settings.";
    }
  } else {
    loadError = "Firebase is not configured, so experiment settings are unavailable.";
  }

  const [runs, signals] = await Promise.all([
    listRuns({ sinceDays: WINDOW_DAYS, mode: "live", limit: 2000 }),
    listQualitySignals(WINDOW_DAYS),
  ]);

  const results = Object.fromEntries(
    EXPERIMENT_KEYS.map((key) => {
      const setting = config[key];
      const running = isRunning(setting);
      return [
        key,
        analyzeExperiment(runs.rows, signals.rows, {
          key,
          treatmentPercent: setting?.treatmentPercent ?? 0,
          // While running, only count runs since the last allocation change: it resets the
          // comparison. Once stopped, show the whole window.
          since: running ? setting?.updatedAt : undefined,
        }),
      ];
    })
  ) as Record<ExperimentKey, ExperimentResult>;

  const noticeCode = first(params.notice) ?? "";
  const notice = NOTICES[noticeCode];
  const noticeMsg = first(params.msg);

  // Which audit entries may be undone right now by this person.
  const undoable = new Set<string>(
    can(session.role, "undo")
      ? audit.flatMap((e) =>
          e.id && planUndo(e.id, audit, { generation, experiments: config }).ok ? [e.id] : []
        )
      : []
  );

  // Step 2 of a change: the review panel, built from the query the first step redirected with.
  let reviewPanel: React.ReactNode = null;
  const reviewKey = first(params.review);
  if (reviewKey && isExperimentKey(reviewKey)) {
    const reviewParams: Record<string, string> = {};
    for (const spec of EXPERIMENTS[reviewKey].params) {
      reviewParams[spec.name] = first(params[`p_${spec.name}`]) ?? "";
    }
    const checked = validateSetting(reviewKey, {
      treatmentPercent: first(params.percent) ?? "",
      params: reviewParams,
      note: first(params.note),
    });
    if (checked.ok) {
      reviewPanel = (
        <ReviewPanel
          expKey={reviewKey}
          review={reviewExperimentChange(reviewKey, config[reviewKey], checked.value)}
          percent={checked.value.treatmentPercent}
          params={reviewParams}
          note={checked.value.note}
          role={session.role}
        />
      );
    }
  }

  return (
    <main className="flex-1 pb-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-6 space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-violet-950">Experiments</h1>
          <p className="text-sm text-violet-600">
            Canary and A/B tests. Everything defaults to off. Assignment is sticky per user (or per browser before an
            email is known) and deterministic: nobody flips between arms. Results cover the last {WINDOW_DAYS} days.
          </p>
        </div>

        {experimentsDisabledByEnv() && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            <code>EXPERIMENTS_DISABLED</code> is set: every user is in control no matter what is saved here.
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-xl bg-violet-50 border border-violet-200 p-3 text-sm text-violet-900">
            {notice} {(noticeCode === "invalid" || noticeCode === "undo_unavailable") && noticeMsg ? noticeMsg : ""}
          </p>
        )}
        {loadError && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            {loadError}
          </p>
        )}
        {runs.error && (
          <p role="alert" className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-900">
            Could not load runs: {runs.error} Results below are empty until the run log is available.
          </p>
        )}

        <p className="text-xs text-violet-700">
          Low traffic caveat: with prototype-scale usage most experiments will not reach significance. Use them as a
          canary (watch the guardrails while you ramp) rather than as proof, and look at the confidence interval, not
          just the point estimate.
        </p>

        {reviewPanel}

        {EXPERIMENT_KEYS.map((key) => (
          <ExperimentCard
            key={key}
            expKey={key}
            config={config}
            result={results[key]}
            role={session.role}
            undoable={undoable}
            audit={audit.filter(
              (a) =>
                a.target === key ||
                (!a.target && a.action === "experiment_update" && a.detail?.startsWith(`${key}:`))
            )}
          />
        ))}
      </div>
    </main>
  );
}
