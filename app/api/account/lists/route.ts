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

function stringList(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length <= 64)) return null;
  return value as string[];
}

/**
 * POST /api/account/lists { ids?: string[], shareIds?: string[] }
 *
 * Add lists to the account: by list id (the lists this browser made before signing in, or one list
 * from its page's Save button) and by share id (lists someone shared with this person). Only ids are
 * taken from the request; the content is copied from the server's own store, and only for lists that
 * still exist there (a list's own link expires after 30 days; a share lasts until its owner stops it).
 */
export async function POST(request: Request) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const body = await request.json().catch(() => null);
  const ids = stringList(body?.ids);
  const shareIds = stringList(body?.shareIds);
  const total = (ids?.length ?? 0) + (shareIds?.length ?? 0);
  if (!ids || !shareIds || total === 0 || total > MAX_CLAIM_IDS) {
    return jsonResponse({ error: `Send between 1 and ${MAX_CLAIM_IDS} list ids.`, code: "BAD_REQUEST" }, 400);
  }

  try {
    const result = await claimLists(guard.session, ids, new Date(), shareIds);
    if (result.saved.length > 0) after(() => bumpMetric("lists_claimed").catch(() => undefined));
    if (shareIds.length > 0 && result.saved.length > 0) {
      after(() => bumpMetric("shared_list_saved").catch(() => undefined));
    }
    return jsonResponse(result);
  } catch {
    return jsonResponse({ error: "We couldn't save those lists right now. Please try again.", code: "SAVE_FAILED" }, 503);
  }
}
