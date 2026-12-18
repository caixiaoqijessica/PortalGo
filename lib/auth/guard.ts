/**
 * The front door of every account route. One function so no route can forget a check:
 *
 *   accounts switched off  -> 404 (the routes don't exist)
 *   cross-site request     -> 403 (only for routes that change something)
 *   no valid session       -> 401
 *   unverified email       -> 403 (only for routes that store or reveal personal data)
 *
 * The session is verified with `checkRevoked`, so "sign out of all devices" and a deleted account
 * take effect on the very next request.
 *
 * Server only.
 */
import { accountsEnabled } from "./config";
import { isSameOrigin } from "./same-origin";
import { getSession, type Session } from "./session";

export type GuardResult = { ok: true; session: Session } | { ok: false; response: Response };

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

export function failure(status: number, code: string, error: string): GuardResult {
  return { ok: false, response: jsonResponse({ error, code }, status) };
}

export async function guardAccount(
  request: Request,
  options: {
    /** The route changes something: require a same-origin request. */
    mutating?: boolean;
    /** The route stores or reveals personal data: require a verified email. */
    verifiedOnly?: boolean;
  } = {}
): Promise<GuardResult> {
  if (!accountsEnabled()) {
    return { ok: false, response: new Response("Not found", { status: 404 }) };
  }
  if (options.mutating && !isSameOrigin(request)) {
    return failure(403, "FORBIDDEN_ORIGIN", "This request was not made from PortalGo.");
  }

  const session = await getSession({ checkRevoked: true });
  if (!session) {
    return failure(401, "NOT_SIGNED_IN", "Please sign in.");
  }
  if (options.verifiedOnly && (!session.emailVerified || !session.email)) {
    return failure(
      403,
      "EMAIL_NOT_VERIFIED",
      "Please verify your email address first. Check your inbox, then sign in again."
    );
  }
  return { ok: true, session };
}
