"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  adminSessionValue,
  hasAdminSession,
  verifyAdminToken,
} from "@/lib/admin-auth";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { setGenerationEnabled } from "@/lib/guardrails/flags";
import { clientIpFromHeaders } from "@/lib/guardrails/client-ip";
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
import { hashIp } from "@/lib/observability/run-tracker";
import { EXPERIMENTS, isExperimentKey } from "@/lib/experiments/definitions";
import { updateExperiment } from "@/lib/experiments/store";
import { parseBacklogInput } from "@/lib/feedback/rice";
import {
  TRIAGE_STATUSES,
  saveBacklogItem,
  updateTriage,
  type TriageStatus,
} from "@/lib/feedback/store";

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
  const session = adminSessionValue();

  // No ADMIN_TOKEN: the console doesn't exist, so don't spend a database write on this.
  if (!session) redirect("/admin/runs?error=1");

  const limiter = await loginLimiter();

  // Locked out: refuse without even looking at the token, so guesses learn nothing.
  if (limiter && !(await limiter.allowed())) {
    redirect("/admin/runs?error=locked");
  }

  if (!verifyAdminToken(submitted)) {
    await limiter?.recordFailure();
    redirect("/admin/runs?error=1");
  }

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
 * Pause or resume generation for everyone (the kill switch). Every change is written to the
 * audit log by the flag store.
 */
export async function setGenerationAction(formData: FormData): Promise<void> {
  // Server actions are public POST endpoints: authenticate here, not only in the page.
  if (!(await hasAdminSession())) redirect("/admin/runs");

  const enable = formData.get("enable") === "true";
  const confirmed = formData.get("confirm") === "on";
  const note = String(formData.get("note") ?? "").trim().slice(0, 200);

  // Pausing takes the product offline for everyone, so it needs an explicit confirmation.
  if (!enable && !confirmed) redirect("/admin/runs?controls=confirm");
  if (!isFirebaseConfigured()) redirect("/admin/runs?controls=nofirebase");

  let failed = false;
  try {
    await setGenerationEnabled(new FirestoreFlagStore(), enable, note);
  } catch {
    failed = true;
  }
  // redirect() works by throwing, so it must stay outside the try block.
  redirect(failed ? "/admin/runs?controls=error" : "/admin/runs");
}

/**
 * Change an experiment's treatment share and parameters. Audited. Raising the share above 50 %
 * needs an explicit confirmation, because it sends most users to an arm that isn't proven yet.
 */
export async function updateExperimentAction(formData: FormData): Promise<void> {
  if (!(await hasAdminSession())) redirect("/admin/runs");

  const key = String(formData.get("key") ?? "");
  if (!isExperimentKey(key)) redirect("/admin/experiments?notice=unknown");

  const percent = String(formData.get("treatmentPercent") ?? "");
  const params: Record<string, string> = {};
  for (const spec of EXPERIMENTS[key].params) {
    params[spec.name] = String(formData.get(`param_${spec.name}`) ?? "");
  }

  if (Number(percent) > 50 && formData.get("confirm") !== "on") {
    redirect("/admin/experiments?notice=confirm");
  }
  if (!isFirebaseConfigured()) redirect("/admin/experiments?notice=nofirebase");

  let outcome: { ok: true } | { ok: false; error: string };
  try {
    outcome = await updateExperiment(new FirestoreExperimentStore(), key, {
      treatmentPercent: percent,
      params,
      note: formData.get("note"),
    });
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

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Set a feedback item's triage status, theme and linked backlog item. */
export async function triageFeedbackAction(formData: FormData): Promise<void> {
  if (!(await hasAdminSession())) redirect("/admin/runs");

  // Only ever send the user back into the feedback page.
  const back = String(formData.get("returnTo") ?? "");
  const returnTo = back.startsWith("/admin/feedback") ? back : "/admin/feedback";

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
  redirect(result.error ? `${returnTo}${returnTo.includes("?") ? "&" : "?"}notice=error` : returnTo);
}

/** Create or update a backlog item; RICE is computed by the database from the inputs. */
export async function saveBacklogItemAction(formData: FormData): Promise<void> {
  if (!(await hasAdminSession())) redirect("/admin/runs");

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
