import { after } from "next/server";
import { sharePath } from "@/lib/accounts/limits";
import { createShare, setShareOptions, stopSharing, type ShareOptions, type ShareOutcome } from "@/lib/accounts/shares";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";
import { isItineraryId } from "@/lib/cache/result-store";
import { bumpMetric } from "@/lib/metrics/counters";

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = { error: "That list isn't in your account.", code: "LIST_NOT_FOUND" };
const NOT_SHARED = { error: "That list isn't shared.", code: "NOT_SHARED" };
const UNAVAILABLE = { error: "We couldn't change sharing right now. Please try again.", code: "SHARE_FAILED" };

function shared(outcome: Extract<ShareOutcome, { ok: true }>) {
  return jsonResponse({ ...outcome.share, path: sharePath(outcome.share.shareId) });
}

/**
 * POST /api/account/lists/:id/share { showName?: boolean, showPlan?: boolean }
 *
 * Share one of the signed-in person's lists by link. Idempotent: an already shared list keeps its
 * link. Only lists in this account (looked up by the session's uid) can be shared.
 */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isItineraryId(id)) return jsonResponse(NOT_FOUND, 404);
  const body = await request.json().catch(() => ({}));
  const options = { showName: body?.showName === true, showPlan: body?.showPlan === true };

  try {
    const outcome = await createShare(guard.session.uid, id, options);
    if (!outcome.ok) return jsonResponse(NOT_FOUND, 404);
    if (outcome.created) after(() => bumpMetric("list_shared").catch(() => undefined));
    return shared(outcome);
  } catch {
    return jsonResponse(UNAVAILABLE, 503);
  }
}

/** PATCH /api/account/lists/:id/share { showName?: boolean, showPlan?: boolean }: show or hide the owner's name or day plan. */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isItineraryId(id)) return jsonResponse(NOT_FOUND, 404);
  const body = await request.json().catch(() => null);
  const options: ShareOptions = {};
  for (const key of ["showName", "showPlan"] as const) {
    if (typeof body?.[key] === "boolean") options[key] = body[key];
  }
  if (Object.keys(options).length === 0) {
    return jsonResponse({ error: "Send showName or showPlan: true or false.", code: "BAD_REQUEST" }, 400);
  }

  try {
    const outcome = await setShareOptions(guard.session.uid, id, options);
    return outcome.ok ? shared(outcome) : jsonResponse(NOT_SHARED, 404);
  } catch {
    return jsonResponse(UNAVAILABLE, 503);
  }
}

/**
 * DELETE /api/account/lists/:id/share: stop sharing. The link stops working at once; a new share
 * later gets a new link. People who already saved the list keep their own copy.
 */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isItineraryId(id)) return jsonResponse(NOT_FOUND, 404);

  try {
    const result = await stopSharing(guard.session.uid, id);
    if (result === "not_found") return jsonResponse(NOT_FOUND, 404);
    // Stopping a list that isn't shared is not an error: the outcome the person wanted is true.
    if (result === "stopped") after(() => bumpMetric("share_stopped").catch(() => undefined));
    return jsonResponse({ ok: true });
  } catch {
    return jsonResponse(UNAVAILABLE, 503);
  }
}
