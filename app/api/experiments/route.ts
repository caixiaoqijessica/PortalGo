import { isFirebaseConfigured } from "@/lib/firebase-admin";
import { assignAll } from "@/lib/experiments/assign";
import { experimentsDisabledByEnv } from "@/lib/experiments/config";
import { FirestoreExperimentStore } from "@/lib/guardrails/firestore-stores";
import { getExperimentConfig } from "@/lib/experiments/store";
import { hashVisitor } from "@/lib/observability/run-tracker";
import { isVisitorId } from "@/lib/visitor";

/**
 * GET /api/experiments?vid=<visitor uuid>
 *
 * Returns the browser-side experiment arms for an anonymous visitor, e.g.
 * { "email_gate": "treatment" }. Only experiments that are running appear; anything missing
 * means control. Assignment is computed on the server so the client can't pick its own arm,
 * and /api/generate re-checks it before allowing an email-less request.
 */
export async function GET(request: Request) {
  const vid = new URL(request.url).searchParams.get("vid");
  if (!isVisitorId(vid)) {
    return Response.json({ error: "vid must be a UUID" }, { status: 400 });
  }

  const headers = { "Cache-Control": "no-store" };
  const disabled = experimentsDisabledByEnv();
  if (disabled || !isFirebaseConfigured()) {
    return Response.json({}, { headers });
  }

  const config = await getExperimentConfig(new FirestoreExperimentStore());
  const assigned = assignAll(config, hashVisitor(vid), {
    only: ["email_gate"],
  });

  const body: Record<string, string> = {};
  for (const [key, assignment] of Object.entries(assigned)) {
    if (assignment) body[key] = assignment.variant;
  }
  return Response.json(body, { headers });
}
