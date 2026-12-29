import { getPlan, putPlan, type PlanOutcome } from "@/lib/accounts/plans";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";

type Context = { params: Promise<{ id: string }> };

const UNAVAILABLE = { error: "We couldn't reach your saved plan right now.", code: "PLAN_UNAVAILABLE" };

function answer(outcome: PlanOutcome) {
  if (outcome.ok) return jsonResponse({ plan: outcome.plan });
  return outcome.reason === "not_found"
    ? jsonResponse({ error: "That list isn't in your account.", code: "LIST_NOT_FOUND" }, 404)
    : jsonResponse({ error: "That isn't a day plan.", code: "BAD_REQUEST" }, 400);
}

/** GET /api/account/lists/:id/plan: the day plan kept with one of the signed-in person's lists, or null. */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { verifiedOnly: true });
  if (!guard.ok) return guard.response;
  try {
    return answer(await getPlan(guard.session.uid, (await params).id));
  } catch {
    return jsonResponse(UNAVAILABLE, 503);
  }
}

/** PUT /api/account/lists/:id/plan (a SavedPlan): keep it, and answer with the newest plan stored. */
export async function PUT(request: Request, { params }: Context) {
  const guard = await guardAccount(request, { mutating: true, verifiedOnly: true });
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null);
  try {
    return answer(await putPlan(guard.session.uid, (await params).id, body));
  } catch {
    return jsonResponse(UNAVAILABLE, 503);
  }
}
