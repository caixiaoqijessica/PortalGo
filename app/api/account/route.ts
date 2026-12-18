import { after } from "next/server";
import { DELETE_CONFIRMATION } from "@/lib/accounts/limits";
import { deleteAccountData, getUserLists } from "@/lib/accounts/store";
import { getAuthBackend } from "@/lib/auth/server";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";
import { clearSessionCookies } from "@/lib/auth/session";
import { bumpMetric } from "@/lib/metrics/counters";

/** GET /api/account: a short summary of the signed-in account. */
export async function GET(request: Request) {
  const guard = await guardAccount(request);
  if (!guard.ok) return guard.response;
  const { session } = guard;

  // Unverified accounts have no stored data yet, so there is nothing to look up.
  const lists = session.emailVerified ? await getUserLists(session.uid).catch(() => null) : [];
  return jsonResponse({
    email: session.email,
    emailVerified: session.emailVerified,
    provider: session.provider,
    listCount: lists ? lists.length : null,
  });
}

/**
 * DELETE /api/account { confirm: "DELETE" }
 *
 * Removes everything: saved lists, the account record, the email lead, then the sign-in identity
 * itself. In that order on purpose: if the last step fails the person is still signed in and can
 * simply try again, and nothing is left behind that they could no longer ask us to delete.
 * Deleting the identity also ends every session on every device.
 */
export async function DELETE(request: Request) {
  const guard = await guardAccount(request, { mutating: true });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const body = await request.json().catch(() => null);
  if (body?.confirm !== DELETE_CONFIRMATION) {
    return jsonResponse(
      { error: `Type ${DELETE_CONFIRMATION} to confirm deleting your account.`, code: "CONFIRMATION_REQUIRED" },
      400
    );
  }

  try {
    // An unverified address is not provably theirs, so its email lead (which belongs to whoever
    // really owns the address) is only touched for verified accounts.
    await deleteAccountData({ uid: session.uid, email: session.emailVerified ? session.email : null });
    await getAuthBackend().deleteUser(session.uid);
  } catch {
    return jsonResponse(
      {
        error: "We couldn't finish deleting your account. Nothing more has changed; please try again in a moment.",
        code: "DELETE_FAILED",
      },
      502
    );
  }

  await clearSessionCookies();
  // After the response, so the platform keeps the function alive until it is written; never affects the answer.
  after(() => bumpMetric("account_deleted").catch(() => undefined));
  return jsonResponse({ ok: true });
}
