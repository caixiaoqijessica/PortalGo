"use server";

import { cookies } from "next/headers";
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
import { FirestoreFlagStore } from "@/lib/guardrails/firestore-stores";

export async function loginAction(formData: FormData): Promise<void> {
  const submitted = String(formData.get("token") ?? "");
  const session = adminSessionValue();

  if (!session || !verifyAdminToken(submitted)) {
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

export async function logoutAction(): Promise<void> {
  const store = await cookies();
  store.delete({ name: ADMIN_COOKIE, path: "/admin" });
  redirect("/admin/runs");
}
