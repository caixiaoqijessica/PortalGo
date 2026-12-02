import { hasAlertCheckBearer, isAlertCheckConfigured } from "@/lib/admin-auth";
import { defaultAlertDeps, runAlertCheck } from "@/lib/observability/alert-check";
import { scrubMessage } from "@/lib/observability/record";

// A check reads the run log and counters, so it must never be cached or prerendered.
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Evaluate the alert rules and, if a webhook is configured, tell people about changes.
 *
 *   GET or POST /api/alerts/check   Authorization: Bearer <ADMIN_TOKEN or CRON_SECRET>
 *
 * Call it every 5-15 minutes from any scheduler (Vercel Cron, GitHub Actions, an uptime
 * monitor). It is idempotent: calling it twice in a row sends nothing the second time, because
 * state is kept of what has already been announced. Disabled (404) until a secret is configured.
 */
async function handle(request: Request): Promise<Response> {
  if (!isAlertCheckConfigured()) return json({ error: "not found" }, 404);
  if (!hasAlertCheckBearer(request)) return json({ error: "unauthorized" }, 401);

  try {
    return json(await runAlertCheck(defaultAlertDeps()), 200);
  } catch (err) {
    // Details go to the server log (scrubbed); the caller, a scheduler, needs no internals.
    console.error(
      JSON.stringify({
        event: "alert_check_failed",
        message: scrubMessage(err instanceof Error ? err.message : String(err)),
      })
    );
    return json({ error: "alert check failed" }, 500);
  }
}

export const GET = handle;
export const POST = handle;
