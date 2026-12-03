import { demoModeConflict, isDemoMode } from "@/lib/demo/mode";

// Read per request: whether this server is in demo mode is a runtime fact, not a build-time one.
export const dynamic = "force-dynamic";

/** Tells the browser whether to show the demo banner (and enable feedback on sample results). */
export async function GET() {
  return Response.json(
    { demo: isDemoMode(), conflict: demoModeConflict() },
    { headers: { "Cache-Control": "no-store" } }
  );
}
