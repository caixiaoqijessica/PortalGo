import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { getGuardrailConfig } from "@/lib/guardrails/config";
import { FirestoreCounterStore } from "@/lib/guardrails/firestore-stores";
import { hourKey } from "@/lib/guardrails/limits";
import { hashIp, hashVisitor } from "@/lib/observability/run-tracker";
import {
  parsePricePoints,
  pricePointFor,
  surveyEnabled,
} from "@/lib/survey/price";
import { parseFeedback } from "@/lib/feedback/types";
import { insertFeedback } from "@/lib/feedback/store";

/** Feedback bodies are tiny; anything bigger is not feedback. */
const MAX_BODY_BYTES = 4096;

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

/**
 * POST /api/feedback — thumbs, "wrong place" reports, suggestions and export outcomes.
 * Public, so it is size-capped, strictly validated and rate-limited per IP.
 */
export async function POST(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) {
    return json({ error: "Too much text." }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  const parsed = parseFeedback(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  // Survey answers only make sense while a survey is running, and a price answer must be about
  // the price THIS visitor was actually asked: the server assigns it, so a client can't submit
  // answers for prices it wasn't shown.
  const item = parsed.value;
  if (item.type === "pmf" || item.type === "price_interest") {
    if (!surveyEnabled()) return json({ error: "No survey is running." }, 400);
  }
  if (item.type === "price_interest") {
    const assigned = pricePointFor(
      parsePricePoints(process.env.PRICE_TEST_POINTS_USD),
      hashVisitor(item.visitorId)
    );
    if (assigned === null || assigned !== item.pricePointUsd) {
      return json({ error: "That price isn't part of the current survey." }, 400);
    }
  }

  // Per-IP hourly limit. It reuses the guardrail counters, so it holds across serverless
  // instances. Skipped only when there is no Firestore (local development without Firebase).
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip")?.trim() || null;
  if (ip && isFirebaseConfigured()) {
    const cfg = getGuardrailConfig();
    const now = new Date();
    try {
      const outcome = await new FirestoreCounterStore().reserve([
        {
          key: `fb_${hourKey(now)}_${hashIp(ip)}`,
          limit: cfg.hourlyFeedbackPerIp,
          expiresAt: new Date(now.getTime() + 2 * 3600 * 1000),
        },
      ]);
      if (!outcome.ok) {
        return json(
          { error: "You're sending feedback very quickly. Please try again later." },
          429,
          { "Retry-After": "3600" }
        );
      }
    } catch {
      // Feedback is low value: if the limiter can't be checked, drop it rather than risk spam.
      return json({ error: "Feedback is temporarily unavailable." }, 503);
    }
  }

  try {
    const { stored } = await insertFeedback(parsed.value);
    return json({ ok: true, stored }, 200);
  } catch {
    return json({ error: "We couldn't save that just now. Please try again." }, 503);
  }
}
