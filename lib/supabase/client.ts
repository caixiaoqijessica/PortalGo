import { createClient, SupabaseClient } from "@supabase/supabase-js";
import type { Itinerary } from "@/lib/types";

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) return null;

  if (!client) {
    client = createClient(url, key);
  }

  return client;
}

// TODO: Create Supabase table `itineraries` with jsonb payload column for cross-device share links
export async function upsertItineraryToSupabase(itinerary: Itinerary): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;

  // supabase-js reports failures through `error`; it does not throw.
  const { error } = await supabase.from("itineraries").upsert({
    id: itinerary.id,
    payload: itinerary,
    created_at: itinerary.createdAt,
  });
  if (error) {
    throw new Error(`itineraries upsert failed: ${error.message}`);
  }
}

export async function fetchItineraryFromSupabase(id: string): Promise<Itinerary | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("itineraries")
    .select("payload")
    .eq("id", id)
    .single();

  if (error || !data?.payload) return null;
  return data.payload as Itinerary;
}
