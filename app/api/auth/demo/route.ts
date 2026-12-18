import { accountsEnabled } from "@/lib/auth/config";
import { establishSession } from "@/lib/auth/establish";
import { jsonResponse } from "@/lib/auth/guard";
import { issueDemoIdToken, reviveDemoUser } from "@/lib/auth/memory-auth";
import { isSameOrigin } from "@/lib/auth/same-origin";
import { setSessionCookies } from "@/lib/auth/session";
import { isDemoMode } from "@/lib/demo/mode";

const DEMO_UID = "demo-traveller";

/**
 * POST /api/auth/demo: sign in as the demo traveller. Exists ONLY in demo mode (which refuses to
 * run next to real credentials, so this can never be reachable on a real deployment) and goes
 * through exactly the same session-establishing path as a real sign-in.
 */
export async function POST(request: Request) {
  if (!isDemoMode() || !accountsEnabled()) return new Response("Not found", { status: 404 });
  if (!isSameOrigin(request)) {
    return jsonResponse({ error: "This request was not made from PortalGo.", code: "FORBIDDEN_ORIGIN" }, 403);
  }

  reviveDemoUser(DEMO_UID); // signing in again after deleting the demo account is allowed
  const idToken = issueDemoIdToken({
    uid: DEMO_UID,
    email: "demo.traveller@example.com",
    emailVerified: true,
    provider: "demo",
    authTimeSec: Math.floor(Date.now() / 1000),
  });

  const result = await establishSession(idToken);
  if (!result.ok) return jsonResponse({ error: result.message, code: result.code }, result.status);

  await setSessionCookies(result.sessionCookie, result.maxAgeMs);
  return jsonResponse({
    ok: true,
    user: { email: result.identity.email, emailVerified: result.identity.emailVerified },
  });
}
