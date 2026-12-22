import { after } from "next/server";
import { sharePath } from "@/lib/accounts/limits";
import { MAX_PROFILE_LISTS } from "@/lib/accounts/profile-rules";
import { setListOnProfile } from "@/lib/accounts/profiles";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";
import { isItineraryId } from "@/lib/cache/result-store";
import { bumpMetric } from "@/lib/metrics/counters";

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = { error: "That list isn't in your account.", code: "LIST_NOT_FOUND" };

/**
 * PUT /api/account/lists/:id/profile { onProfile: boolean }
 *
 * Show one of the signed-in person's lists on their public profile, or take it off. Showing a list
 * that isn't shared yet shares it by link first; taking it off keeps the link working.
 */
export async function PUT(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isItineraryId(id)) return jsonResponse(NOT_FOUND, 404);
  const body = await request.json().catch(() => null);
  if (typeof body?.onProfile !== "boolean") {
    return jsonResponse({ error: "Send onProfile: true or false.", code: "BAD_REQUEST" }, 400);
  }

  try {
    const outcome = await setListOnProfile(guard.session.uid, id, body.onProfile);
    if (!outcome.ok) {
      if (outcome.reason === "full") {
        return jsonResponse(
          { error: `A profile shows up to ${MAX_PROFILE_LISTS} lists. Take one off to add another.`, code: "PROFILE_FULL" },
          409
        );
      }
      return jsonResponse(NOT_FOUND, 404);
    }
    if (outcome.createdShare) after(() => bumpMetric("list_shared").catch(() => undefined));
    return jsonResponse({
      onProfile: outcome.onProfile,
      shareId: outcome.shareId,
      path: outcome.shareId ? sharePath(outcome.shareId) : null,
    });
  } catch {
    return jsonResponse({ error: "We couldn't change your profile right now. Please try again.", code: "SAVE_FAILED" }, 503);
  }
}
