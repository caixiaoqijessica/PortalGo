import { after } from "next/server";
import { profilePath } from "@/lib/accounts/profile-rules";
import { updateProfile, type ProfileErrorCode } from "@/lib/accounts/profiles";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";
import { bumpMetric } from "@/lib/metrics/counters";

const STATUS: Record<ProfileErrorCode, number> = {
  BAD_REQUEST: 400,
  INVALID_NAME: 400,
  INVALID_HANDLE: 400,
  INVALID_BIO: 400,
  NEEDS_HANDLE: 400,
  HANDLE_TAKEN: 409,
};

/**
 * PATCH /api/account/profile { displayName?, handle?, bio?, public? }
 *
 * Change the signed-in person's public profile: any of the fields, in one step. Every field is checked
 * here (the browser's check is only a courtesy). `null` clears a field; clearing the handle turns the
 * profile off. Answers with the settings as saved, and the profile's path while it has a handle.
 */
export async function PATCH(request: Request) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Send the profile fields to change.", code: "BAD_REQUEST" }, 400);
  }

  try {
    const outcome = await updateProfile(guard.session.uid, body);
    if (!outcome.ok) return jsonResponse({ error: outcome.message, code: outcome.code }, STATUS[outcome.code]);
    if (outcome.published) after(() => bumpMetric("profile_published").catch(() => undefined));
    const { profile, displayName } = outcome;
    return jsonResponse({ ...profile, displayName, path: profile.handle ? profilePath(profile.handle) : null });
  } catch {
    return jsonResponse({ error: "We couldn't save your profile right now. Please try again.", code: "SAVE_FAILED" }, 503);
  }
}
