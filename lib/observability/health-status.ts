/**
 * Shallow health: what can be said from configuration alone, with no external calls. Shared by
 * GET /api/health and the alert check so the two can never disagree about what "degraded" means.
 */
import { isDemoMode } from "../demo/mode";
import { isFirebaseConfigured } from "../firebase-admin";
import { isGooglePlacesConfigured } from "../google-places-enrich";
import { isSupabaseAdminConfigured } from "../supabase/admin";
import { isZhipuConfigured } from "../zhipu";

export type HealthStatus = "ok" | "degraded" | "unavailable";

export type HealthConfig = {
  firebase: boolean;
  zhipu: boolean;
  googleMapsKey: boolean;
  googlePlacesKey: boolean;
  runLog: boolean;
};

export function getHealthConfig(): HealthConfig {
  return {
    firebase: isFirebaseConfigured(),
    zhipu: isZhipuConfigured(),
    googleMapsKey: Boolean(process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim()),
    googlePlacesKey: isGooglePlacesConfigured(),
    runLog: isSupabaseAdminConfigured(),
  };
}

export type HealthResult = { status: HealthStatus; reason?: string };

/**
 * Generation needs Firebase (email gate and quotas). Without the AI key the app serves demo
 * data only, which a plain "is it up" check would call healthy.
 */
export function healthFromConfig(config: Pick<HealthConfig, "firebase" | "zhipu">): HealthResult {
  // In demo mode, serving sample data on in-memory stores is the intended state, not a fault.
  if (isDemoMode()) return { status: "ok", reason: "Demo mode: synthetic data, no external services." };
  if (!config.firebase) {
    return { status: "unavailable", reason: "Firebase is not configured, so generation cannot run." };
  }
  if (!config.zhipu) {
    return { status: "degraded", reason: "AI key is missing: only demo data is being served." };
  }
  return { status: "ok" };
}
