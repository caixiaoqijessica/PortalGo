import { SIGNED_IN_HINT_COOKIE, accountsEnabled } from "@/lib/auth/config";
import { jsonResponse } from "@/lib/auth/guard";
import { getSession } from "@/lib/auth/session";
import { cookies } from "next/headers";

/**
 * GET /api/auth/me: who is signed in, for the browser's UI (the account menu, hiding the email
 * field). Optimistic on purpose: it does not ask the provider whether the session was revoked,
 * because it only decides what to SHOW. Routes that reveal or change account data check properly.
 */
export async function GET() {
  if (!accountsEnabled()) return jsonResponse({ enabled: false, signedIn: false });

  const session = await getSession();
  if (!session) {
    // The hint cookie said someone was signed in but the session is gone (expired, revoked):
    // drop the hint so the browser stops asking.
    try {
      (await cookies()).delete(SIGNED_IN_HINT_COOKIE);
    } catch {
      // Cookies can't be changed in this context; the next sign-out or sign-in fixes it.
    }
    return jsonResponse({ enabled: true, signedIn: false });
  }

  return jsonResponse({
    enabled: true,
    signedIn: true,
    user: {
      email: session.email,
      emailVerified: session.emailVerified,
      provider: session.provider,
    },
  });
}
