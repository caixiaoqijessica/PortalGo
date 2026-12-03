import { hasAdminBearer } from "@/lib/admin-auth";
import { getFirestoreDb } from "@/lib/firebase-admin";
import { scrubMessage } from "@/lib/observability/record";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { isDemoMode } from "@/lib/demo/mode";
import { getHealthConfig, healthFromConfig } from "@/lib/observability/health-status";

const CHECK_TIMEOUT_MS = 4000;

type CheckResult = { ok: boolean; ms: number; error?: string };

async function runCheck(fn: () => Promise<void>): Promise<CheckResult> {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out after ${CHECK_TIMEOUT_MS}ms`)),
          CHECK_TIMEOUT_MS
        );
      }),
    ]);
    return { ok: true, ms: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      ms: Date.now() - start,
      error: scrubMessage(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function json(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * GET /api/health
 *   Shallow (public, no external calls): configuration booleans only. Safe for frequent pings.
 *   status: "ok" | "degraded" (e.g. running in mock mode) | "unavailable" (cannot serve; HTTP 503).
 *
 * GET /api/health?deep=1  with  Authorization: Bearer <ADMIN_TOKEN>
 *   Also pings Firestore and the Supabase run log with a 4s timeout each.
 */
export async function GET(request: Request) {
  const deep = new URL(request.url).searchParams.get("deep") === "1";

  if (deep && !hasAdminBearer(request, "viewer")) {
    return json({ error: "unauthorized" }, 401);
  }

  const config = getHealthConfig();
  let status = healthFromConfig(config).status;

  const body: Record<string, unknown> = {
    status,
    mode: isDemoMode() ? "demo" : config.zhipu ? "live" : "mock",
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local",
    time: new Date().toISOString(),
    config,
  };

  if (deep) {
    const checks: Record<string, CheckResult | { skipped: true }> = {};

    checks.firestore = config.firebase
      ? await runCheck(async () => {
          await getFirestoreDb().collection("leads").limit(1).get();
        })
      : { skipped: true };

    const supabase = getSupabaseAdmin();
    checks.runLog = supabase
      ? await runCheck(async () => {
          const { error } = await supabase
            .from("generation_runs")
            .select("id")
            .limit(1);
          if (error) throw new Error(error.message);
        })
      : { skipped: true };

    body.checks = checks;

    const firestore = checks.firestore as CheckResult;
    const runLog = checks.runLog as CheckResult;
    if ("ok" in firestore && !firestore.ok) status = "unavailable";
    else if ("ok" in runLog && !runLog.ok && status === "ok") status = "degraded";
    body.status = status;
  }

  return json(body, status === "unavailable" ? 503 : 200);
}
