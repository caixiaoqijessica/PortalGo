import { hasAdminBearer } from "@/lib/admin-auth";
import { getFirestoreDb, isFirebaseConfigured } from "@/lib/firebase-admin";
import { scrubMessage } from "@/lib/observability/record";
import {
  getSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/admin";
import { isGooglePlacesConfigured } from "@/lib/google-places-enrich";
import { isZhipuConfigured } from "@/lib/zhipu";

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

  if (deep && !hasAdminBearer(request)) {
    return json({ error: "unauthorized" }, 401);
  }

  const config = {
    firebase: isFirebaseConfigured(),
    zhipu: isZhipuConfigured(),
    googleMapsKey: Boolean(process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim()),
    googlePlacesKey: isGooglePlacesConfigured(),
    runLog: isSupabaseAdminConfigured(),
  };

  // Generation needs Firebase (email gate). Without the AI key we serve demo data only.
  let status: "ok" | "degraded" | "unavailable" = "ok";
  if (!config.firebase) status = "unavailable";
  else if (!config.zhipu) status = "degraded";

  const body: Record<string, unknown> = {
    status,
    mode: config.zhipu ? "live" : "mock",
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
