import { isSameOrigin } from "@/lib/auth/same-origin";
import { getItineraryById } from "@/lib/cache/result-store";
import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { clientIpFromHeaders } from "@/lib/guardrails/client-ip";
import { getGuardrailConfig } from "@/lib/guardrails/config";
import { FirestoreCounterStore, FirestoreFlagStore } from "@/lib/guardrails/firestore-stores";
import { getGenerationState } from "@/lib/guardrails/flags";
import { dayKey, hourKey } from "@/lib/guardrails/limits";
import { hashIp } from "@/lib/observability/run-tracker";
import { buildPlanNotesMessages, parsePlanNotesRequest, writePlanNotes } from "@/lib/plan-notes";
import { isZhipuConfigured } from "@/lib/zhipu";

export const maxDuration = 60;

/** Room for 60 place ids. */
const MAX_BODY_BYTES = 8192;
const HOURLY_PER_IP = 20;
/** For the whole app: a cost ceiling, like the daily run budget. */
const DAILY_TOTAL = 500;

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/plan-notes: day names and tips for a plan made in the browser. The places are read from the
 * saved list, never from the request, so this can't be used to send the AI other text. The page
 * shows the plan without waiting for this and does fine if it fails.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return json({ error: "Not allowed." }, 403);

  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return json({ error: "Too much text." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }
  const parsed = parsePlanNotesRequest(body);
  if (!parsed) return json({ error: "That isn't a plan." }, 400);

  // Without Firestore there is no saved list to read and no way to limit use.
  if (!isFirebaseConfigured() || !isZhipuConfigured()) return json({ error: "Not available." }, 503);

  try {
    const cfg = getGuardrailConfig();
    if (!(await getGenerationState(new FirestoreFlagStore(), cfg)).enabled) {
      return json({ error: "Paused." }, 503);
    }

    const itinerary = await getItineraryById(parsed.itineraryId);
    const messages = itinerary && buildPlanNotesMessages(itinerary, parsed.days);
    if (!messages) return json({ error: "Not found" }, 404);

    const now = new Date();
    const ip = clientIpFromHeaders(request.headers);
    const reserved = await new FirestoreCounterStore().reserve([
      {
        key: `plan_${hourKey(now)}_${ip ? hashIp(ip) : "unknown"}`,
        limit: HOURLY_PER_IP,
        expiresAt: new Date(now.getTime() + 2 * 3_600_000),
      },
      { key: `plan_all_${dayKey(now)}`, limit: DAILY_TOTAL, expiresAt: new Date(now.getTime() + 48 * 3_600_000) },
    ]);
    if (!reserved.ok) return json({ error: "Too many plans. Please try again later." }, 429);

    return json({ days: await writePlanNotes(messages, parsed.days.length) }, 200);
  } catch {
    // The AI or the store failed. The plan itself doesn't depend on either.
    return json({ error: "Temporarily unavailable" }, 503);
  }
}
