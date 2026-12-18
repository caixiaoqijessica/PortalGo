import { after } from "next/server";
import { MAX_CLAIM_IDS, claimLists, getUserLists } from "@/lib/accounts/store";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";
import { bumpMetric } from "@/lib/metrics/counters";

/** GET /api/account/lists: the signed-in person's saved lists, newest first (titles only, not content). */
export async function GET(request: Request) {
  const guard = await guardAccount(request, { verifiedOnly: true });
  if (!guard.ok) return guard.response;

  try {
    return jsonResponse({ lists: await getUserLists(guard.session.uid) });
  } catch {
    return jsonResponse({ error: "We couldn't load your lists right now. Please try again.", code: "LISTS_UNAVAILABLE" }, 503);
  }
}

/**
 * POST /api/account/lists { ids: string[] }
 *
 * Add lists to the account by id: the lists this browser made before signing in, or one list from
 * its page's Save button. Only the ids are taken from the request; the content is copied from the
 * server's own store, and only for lists that still exist there (shared lists expire after 30 days).
 */
export async function POST(request: Request) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const body = await request.json().catch(() => null);
  const ids: unknown = body?.ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_CLAIM_IDS ||
    !ids.every((id) => typeof id === "string" && id.length <= 64)
  ) {
    return jsonResponse({ error: `Send between 1 and ${MAX_CLAIM_IDS} list ids.`, code: "BAD_REQUEST" }, 400);
  }

  try {
    const result = await claimLists(guard.session, ids as string[]);
    if (result.saved.length > 0) after(() => bumpMetric("lists_claimed").catch(() => undefined));
    return jsonResponse(result);
  } catch {
    return jsonResponse({ error: "We couldn't save those lists right now. Please try again.", code: "SAVE_FAILED" }, 503);
  }
}
