"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  adminSessionValue,
  verifyAdminToken,
} from "@/lib/admin-auth";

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

export async function logoutAction(): Promise<void> {
  const store = await cookies();
  store.delete({ name: ADMIN_COOKIE, path: "/admin" });
  redirect("/admin/runs");
}
