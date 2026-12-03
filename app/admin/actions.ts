"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  adminSessionValue,
  authenticateToken,
  getAdminSession,
  isAdminConfigured,
} from "@/lib/admin-auth";
import { checkReason, typedConfirmationMatches } from "@/lib/admin-changes";
import { can, experimentPermission, type AdminUser } from "@/lib/admin-users";
import { isDemoMode } from "@/lib/demo/mode";
import { injectDemoIncident, resetDemoData } from "@/lib/demo/store";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { clientIpFromHeaders } from "@/lib/guardrails/client-ip";
import { setGeneration, pauseUntil, type GenerationSnapshot } from "@/lib/guardrails/flags";
import {
  FirestoreCounterStore,
  FirestoreExperimentStore,
  FirestoreFlagStore,
} from "@/lib/guardrails/firestore-stores";
import {
  checkLoginAllowed,
  getLoginLimitConfig,
  recordLoginFailure,
} from "@/lib/guardrails/login-limit";
import { planUndo } from "@/lib/guardrails/undo";
import { validateSetting, type ExperimentSetting } from "@/lib/experiments/config";
import { EXPERIMENTS, isExperimentKey, type ExperimentKey } from "@/lib/experiments/definitions";
import { updateExperiment } from "@/lib/experiments/store";
import { parseBacklogInput } from "@/lib/feedback/rice";
import {
  TRIAGE_STATUSES,
  saveBacklogItem,
  updateTriage,
  type TriageStatus,
} from "@/lib/feedback/store";
import { hashIp } from "@/lib/observability/run-tracker";

/**
 * Brake on repeated wrong tokens from one network (see lib/guardrails/login-limit.ts).
 * Null when there is no Firestore (local development). If the counter store is down the attempt
 * is let through and logged: failing closed would lock the operator out of the console during
 * the very outage they are trying to look at, and the token still protects it.
 */
async function loginLimiter() {
  if (!isFirebaseConfigured()) return null;

  const ip = clientIpFromHeaders(await headers());
  const ipHash = ip ? hashIp(ip) : null;
  const cfg = getLoginLimitConfig();
  const store = new FirestoreCounterStore();
  const unavailable = (err: unknown) =>
    console.warn(
      JSON.stringify({
        event: "admin_login_limit_unavailable",
        message: err instanceof Error ? err.message : String(err),
      })
    );

  return {
    async allowed(): Promise<boolean> {
      try {
        const decision = await checkLoginAllowed(store, ipHash, cfg);
        if (!decision.allowed) {
          console.warn(JSON.stringify({ event: "admin_login_locked", ip_hash: ipHash }));
        }
        return decision.allowed;
      } catch (err) {
        unavailable(err);
        return true;
      }
    },
    async recordFailure(): Promise<void> {
      console.warn(JSON.stringify({ event: "admin_login_failed", ip_hash: ipHash }));
      try {
        await recordLoginFailure(store, ipHash, cfg);
      } catch (err) {
        unavailable(err);
      }
    },
  };
}

export async function loginAction(formData: FormData): Promise<void> {
  const submitted = String(formData.get("token") ?? "");

  // No admin user configured: the console doesn't exist, so don't spend a database write on this.
  if (!isAdminConfigured()) redirect("/admin/runs?error=1");

  const limiter = await loginLimiter();

  // Locked out: refuse without even looking at the token, so guesses learn nothing.
  if (limiter && !(await limiter.allowed())) {
    redirect("/admin/runs?error=locked");
  }

  const user = authenticateToken(submitted);
  const session = user ? adminSessionValue(user.name) : null;
  if (!user || !session) {
    await limiter?.recordFailure();
    redirect("/admin/runs?error=1");
  }

  // Who signed in is a fact worth keeping in the log (the token is never logged).
  console.log(JSON.stringify({ event: "admin_login", actor: user.name, role: user.role }));

  const store = await cookies();
  store.set(ADMIN_COOKIE, session, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/admin",
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
  });
  redirect("/admin/runs");
}

/**
 * Server actions are public POST endpoints: every one authenticates here, not only in the page,
 * and then checks the signed-in person's ROLE. The role comes from configuration on every call.
 */
async function requireSession(): Promise<AdminUser> {
  const session = await getAdminSession();
  if (!session) redirect("/admin/runs");
  return session;
}

/**
 * Pause or resume generation for everyone (the kill switch). Every change is audited with who
 * made it, why, and the state before and after.
 *
 *  - pausing needs the operator role, an explicit confirmation and a reason; it may be timed
 *  - resuming needs the operator role only: the safe direction should be easy
 */
export async function setGenerationAction(formData: FormData): Promise<void> {
  const session = await requireSession();

  const enable = formData.get("enable") === "true";
  if (!can(session.role, enable ? "resume" : "pause")) redirect("/admin/runs?controls=forbidden");

  // Pausing takes the product offline for everyone, so it needs an explicit confirmation.
  if (!enable && formData.get("confirm") !== "on") redirect("/admin/runs?controls=confirm");

  const reason = checkReason(formData.get("note"), !enable);
  if (!reason.ok) redirect("/admin/runs?controls=reason");

  const now = new Date();
  const until: { ok: true; until?: string } | { ok: false } = enable
    ? { ok: true }
    : pauseUntil(formData.get("duration"), now);
  if (!until.ok) redirect("/admin/runs?controls=duration");

  if (!isFirebaseConfigured()) redirect("/admin/runs?controls=nofirebase");

  let failed = false;
  try {
    await setGeneration(
      new FirestoreFlagStore(),
      { enabled: enable, note: reason.reason, until: until.until, actor: session.name },
      now
    );
  } catch {
    failed = true;
  }
  // redirect() works by throwing, so it must stay outside the try block.
  redirect(failed ? "/admin/runs?controls=error" : "/admin/runs");
}

type ExperimentForm = {
  key: ExperimentKey;
  percent: string;
  params: Record<string, string>;
  note: unknown;
};

/** Read and shape the allocation form; unknown experiment keys are refused. */
function readExperimentForm(formData: FormData): ExperimentForm {
  const key = String(formData.get("key") ?? "");
  if (!isExperimentKey(key)) redirect("/admin/experiments?notice=unknown");

  const params: Record<string, string> = {};
  for (const spec of EXPERIMENTS[key].params) {
    params[spec.name] = String(formData.get(`param_${spec.name}`) ?? "");
  }
  return {
    key,
    percent: String(formData.get("treatmentPercent") ?? ""),
    params,
    note: formData.get("note"),
  };
}

/** Validate the form, check the role for THIS share, and require a reason unless it is a stop. */
function checkExperimentChange(session: AdminUser, form: ExperimentForm) {
  const checked = validateSetting(form.key, {
    treatmentPercent: form.percent,
    params: form.params,
    note: form.note,
  });
  if (!checked.ok) {
    redirect(`/admin/experiments?notice=invalid&msg=${encodeURIComponent(checked.error.slice(0, 200))}`);
  }
  const percent = checked.value.treatmentPercent;

  if (!can(session.role, experimentPermission(percent))) redirect("/admin/experiments?notice=forbidden");

  // Starting or moving an experiment needs a reason; stopping it (the safe direction) doesn't.
  const reason = checkReason(form.note, percent > 0);
  if (!reason.ok) redirect("/admin/experiments?notice=reason");

  return { percent, reason: reason.reason };
}

/**
 * Step 1 of changing an experiment: validate, check the role, and show the person what the change
 * will do (/admin/experiments?review=…). Nothing is saved here.
 */
export async function reviewExperimentAction(formData: FormData): Promise<void> {
  const session = await requireSession();
  const form = readExperimentForm(formData);
  const { percent, reason } = checkExperimentChange(session, form);

  const query = new URLSearchParams({ review: form.key, percent: String(percent) });
  if (reason) query.set("note", reason);
  for (const [name, value] of Object.entries(form.params)) {
    if (value !== "") query.set(`p_${name}`, value);
  }
  redirect(`/admin/experiments?${query.toString()}`);
}

/**
 * Step 2: apply the change. Audited with who, why, before and after. Above 50 % it needs the owner
 * role and the experiment's key typed in full, because it sends most users to an unproven arm.
 * Everything is re-checked here: the review page is a courtesy, not a gate.
 */
export async function updateExperimentAction(formData: FormData): Promise<void> {
  const session = await requireSession();
  const form = readExperimentForm(formData);
  const { percent } = checkExperimentChange(session, form);

  if (percent > 50 && !typedConfirmationMatches(formData.get("confirmText"), form.key)) {
    redirect("/admin/experiments?notice=confirm");
  }
  if (!isFirebaseConfigured()) redirect("/admin/experiments?notice=nofirebase");

  let outcome: { ok: true } | { ok: false; error: string };
  try {
    outcome = await updateExperiment(
      new FirestoreExperimentStore(),
      form.key,
      { treatmentPercent: form.percent, params: form.params, note: form.note },
      { actor: session.name }
    );
  } catch {
    outcome = { ok: false, error: "The change could not be saved. Nothing was changed." };
  }

  // redirect() works by throwing, so it must stay outside the try block.
  if (!outcome.ok) {
    redirect(
      `/admin/experiments?notice=invalid&msg=${encodeURIComponent(outcome.error.slice(0, 200))}`
    );
  }
  redirect("/admin/experiments?notice=saved");
}

/**
 * Reverse the latest change to the kill switch or to one experiment (see lib/guardrails/undo.ts
 * for what may be undone). The undo is itself an audited change by whoever clicked, and needs the
 * same role as making that change by hand.
 */
export async function undoChangeAction(formData: FormData): Promise<void> {
  const session = await requireSession();

  const onExperiments = String(formData.get("returnTo") ?? "").startsWith("/admin/experiments");
  const back = onExperiments ? "/admin/experiments" : "/admin/runs";
  const param = onExperiments ? "notice" : "controls";
  function go(code: string, message?: string): never {
    return redirect(
      `${back}?${param}=${code}${message ? `&msg=${encodeURIComponent(message.slice(0, 200))}` : ""}`
    );
  }

  if (!can(session.role, "undo")) go("forbidden");
  if (!isFirebaseConfigured()) go("nofirebase");

  const flags = new FirestoreFlagStore();
  const experiments = new FirestoreExperimentStore();
  const now = new Date();

  let plan: ReturnType<typeof planUndo> | null = null;
  try {
    const [audit, generation, config] = await Promise.all([
      flags.recentAudit(50),
      flags.readGenerationFlag(),
      experiments.read(),
    ]);
    plan = planUndo(String(formData.get("id") ?? ""), audit, { generation, experiments: config });
  } catch {
    plan = null;
  }
  if (!plan) go("error");
  if (!plan.ok) go("undo_unavailable", plan.reason);

  const note = `Undo of: ${plan.entry.detail ?? plan.entry.action}`.slice(0, 200);
  let failed = false;
  let forbidden = false;

  try {
    if (plan.target === "generation") {
      const restore = plan.restore as GenerationSnapshot | null;
      const enabled = restore ? restore.enabled : true;
      if (!can(session.role, enabled ? "resume" : "pause")) {
        forbidden = true;
      } else {
        await setGeneration(
          flags,
          {
            enabled,
            note,
            ...(!enabled && restore?.until ? { until: restore.until } : {}),
            actor: session.name,
            undoes: plan.entry.id,
          },
          now
        );
      }
    } else {
      const restore = plan.restore as ExperimentSetting | null;
      const percent = restore?.treatmentPercent ?? 0;
      if (!can(session.role, experimentPermission(percent))) {
        forbidden = true;
      } else {
        const outcome = await updateExperiment(
          experiments,
          plan.target,
          { treatmentPercent: percent, params: restore?.params ?? {}, note },
          { actor: session.name, undoes: plan.entry.id },
          now
        );
        failed = !outcome.ok;
      }
    }
  } catch {
    failed = true;
  }

  // redirect() works by throwing, so it must stay outside the try block.
  if (forbidden) go("forbidden");
  go(failed ? "error" : "undone");
}

/**
 * Demo tools (demo mode only): replay an incident, or reset to the starting data. They exist so a
 * demo can be driven live. Outside demo mode they do nothing at all, whoever asks.
 */
export async function demoToolAction(formData: FormData): Promise<void> {
  const session = await requireSession();
  if (!isDemoMode() || !can(session.role, "pause")) redirect("/admin/runs");

  const tool = String(formData.get("tool") ?? "");
  if (tool === "incident") injectDemoIncident();
  else if (tool === "reset") resetDemoData();
  redirect(`/admin/runs?demo=${tool === "incident" ? "incident" : tool === "reset" ? "reset" : "none"}`);
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Set a feedback item's triage status, theme and linked backlog item. Operators and owners. */
export async function triageFeedbackAction(formData: FormData): Promise<void> {
  const session = await requireSession();

  // Only ever send the user back into the feedback page.
  const back = String(formData.get("returnTo") ?? "");
  const returnTo = back.startsWith("/admin/feedback") ? back : "/admin/feedback";
  const joiner = returnTo.includes("?") ? "&" : "?";

  if (!can(session.role, "triage")) redirect(`${returnTo}${joiner}notice=forbidden`);

  const id = String(formData.get("id") ?? "");
  const status = TRIAGE_STATUSES.find((s) => s === formData.get("status")) as
    | TriageStatus
    | undefined;
  if (!UUID_RE.test(id) || !status) redirect(returnTo);

  const theme =
    String(formData.get("theme") ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .slice(0, 40) || null;
  const backlogRaw = String(formData.get("backlogId") ?? "");
  const backlogId = UUID_RE.test(backlogRaw) ? backlogRaw : null;

  const result = await updateTriage(id, { status, theme, backlogId });
  redirect(result.error ? `${returnTo}${joiner}notice=error` : returnTo);
}

/** Create or update a backlog item; RICE is computed by the database from the inputs. Operators and owners. */
export async function saveBacklogItemAction(formData: FormData): Promise<void> {
  const session = await requireSession();
  if (!can(session.role, "triage")) redirect("/admin/backlog?notice=forbidden");

  const parsed = parseBacklogInput(Object.fromEntries(formData.entries()));
  if (!parsed.ok) {
    redirect(`/admin/backlog?notice=invalid&msg=${encodeURIComponent(parsed.error)}`);
  }

  const result = await saveBacklogItem(parsed.value);
  redirect(result.error ? "/admin/backlog?notice=error" : "/admin/backlog?notice=saved");
}

export async function logoutAction(): Promise<void> {
  const store = await cookies();
  store.delete({ name: ADMIN_COOKIE, path: "/admin" });
  redirect("/admin/runs");
}
