import { accountsEnabled, exchangesPerIpPerHour } from "@/lib/auth/config";
import { establishSession } from "@/lib/auth/establish";
import { jsonResponse } from "@/lib/auth/guard";
import { isSameOrigin } from "@/lib/auth/same-origin";
import { getAuthBackend } from "@/lib/auth/server";
import { clearSessionCookies, getSession, setSessionCookies } from "@/lib/auth/session";
import { clientIpFromHeaders } from "@/lib/guardrails/client-ip";
import { reserveAuthExchange } from "@/lib/guardrails/auth-limit";
import { FirestoreCounterStore } from "@/lib/guardrails/firestore-stores";
import { hashIp } from "@/lib/observability/run-tracker";

/** An ID token is about 1 KB; anything this large is not one. */
const MAX_TOKEN_LENGTH = 8192;

/**
 * POST /api/auth/session { idToken }
 *
 * The browser has just signed in with the provider (Google, Apple, email link or password) and
 * hands us its short-lived ID token. We verify it and trade it for our own session cookie, so
 * from here on the browser holds no provider token and the server decides who is signed in.
 */
export async function POST(request: Request) {
  if (!accountsEnabled()) return new Response("Not found", { status: 404 });

  if (!isSameOrigin(request)) {
    return jsonResponse({ error: "This request was not made from PortalGo.", code: "FORBIDDEN_ORIGIN" }, 403);
  }

  const body = await request.json().catch(() => null);
  const idToken = typeof body?.idToken === "string" ? body.idToken : "";
  if (!idToken || idToken.length > MAX_TOKEN_LENGTH) {
    return jsonResponse({ error: "A sign-in token is required.", code: "BAD_REQUEST" }, 400);
  }

  const ip = clientIpFromHeaders(request.headers);
  try {
    const limit = await reserveAuthExchange(
      new FirestoreCounterStore(),
      ip ? hashIp(ip) : null,
      exchangesPerIpPerHour()
    );
    if (!limit.ok) {
      return jsonResponse(
        { error: "Too many sign-in attempts. Please wait a while and try again.", code: "RATE_LIMITED" },
        429,
        { "Retry-After": String(limit.retryAfterSec) }
      );
    }
  } catch {
    // Fail open: the token is still fully verified below, and refusing would lock people out
    // during exactly the kind of outage that makes the counters unreachable.
  }

  const result = await establishSession(idToken);
  if (!result.ok) {
    return jsonResponse({ error: result.message, code: result.code }, result.status);
  }

  await setSessionCookies(result.sessionCookie, result.maxAgeMs);
  return jsonResponse({
    ok: true,
    user: { email: result.identity.email, emailVerified: result.identity.emailVerified },
  });
}

/**
 * DELETE /api/auth/session            sign out this browser.
 * DELETE /api/auth/session?all=1      sign out of every device (cancels all sessions).
 *
 * Plain sign-out only clears this browser's cookies: cancelling everything would also sign the
 * person out on their phone, which is rarely what "sign out" means.
 */
export async function DELETE(request: Request) {
  if (!accountsEnabled()) return new Response("Not found", { status: 404 });
  if (!isSameOrigin(request)) {
    return jsonResponse({ error: "This request was not made from PortalGo.", code: "FORBIDDEN_ORIGIN" }, 403);
  }

  const everywhere = new URL(request.url).searchParams.get("all") === "1";
  const session = await getSession();
  await clearSessionCookies();

  if (everywhere && session) {
    try {
      await getAuthBackend().revokeUserSessions(session.uid);
    } catch {
      return jsonResponse(
        { error: "You are signed out here, but we couldn't sign out your other devices. Please try again.", code: "REVOKE_FAILED" },
        502
      );
    }
  }
  return jsonResponse({ ok: true });
}
