import { hashVisitor } from "@/lib/observability/run-tracker";
import {
  parsePricePoints,
  pricePointFor,
  surveyEnabled,
} from "@/lib/survey/price";
import { isVisitorId } from "@/lib/visitor";

/**
 * GET /api/survey?vid=<visitor uuid>
 *
 * Whether the research survey is running, and the single price point this visitor is asked
 * about (null when no price test is configured). Computed on the server so the browser can't
 * pick its own price; /api/feedback re-checks it.
 */
export async function GET(request: Request) {
  const vid = new URL(request.url).searchParams.get("vid");
  if (!isVisitorId(vid)) {
    return Response.json({ error: "vid must be a UUID" }, { status: 400 });
  }

  const headers = { "Cache-Control": "no-store" };
  if (!surveyEnabled()) {
    return Response.json({ enabled: false, pricePointUsd: null }, { headers });
  }

  const points = parsePricePoints(process.env.PRICE_TEST_POINTS_USD);
  return Response.json(
    { enabled: true, pricePointUsd: pricePointFor(points, hashVisitor(vid)) },
    { headers }
  );
}
