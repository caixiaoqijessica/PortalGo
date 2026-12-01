/**
 * Server-only Supabase client using the service-role key.
 *
 * It bypasses row-level security, so it must never be imported from client code and the key
 * must never use a NEXT_PUBLIC_ prefix. Used for the run log (`generation_runs`) and the
 * admin console.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let admin: SupabaseClient | null = null;

function config(): { url: string; key: string } | null {
  const url =
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return { url, key };
}

export function isSupabaseAdminConfigured(): boolean {
  return config() !== null;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const cfg = config();
  if (!cfg) return null;
  if (!admin) {
    admin = createClient(cfg.url, cfg.key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return admin;
}
