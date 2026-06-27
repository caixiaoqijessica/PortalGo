import { NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import {
  createItineraryFromTemplate,
  getTemplateForCity,
} from "@/lib/mock-data";
import { detectCityFromUrl, normalizeVideoUrl } from "@/lib/url-utils";
import type { CityKey } from "@/lib/types";

/*
 * TODO: Integrate OpenAI + video parsing pipeline here
 *
 * 1. Fetch video metadata / transcript from TikTok, Instagram, or YouTube
 * 2. Extract location entities via OpenAI (GPT-4)
 * 3. Enrich places with Google Places API (coordinates, place IDs, hours)
 * 4. Build day-by-day itinerary structure from extracted locations
 * 5. Persist to Supabase and return itinerary ID
 *
 * Required env vars for production:
 * - OPENAI_API_KEY
 * - NEXT_PUBLIC_GOOGLE_PLACES_API_KEY
 * - Video platform API credentials (as needed)
 */

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const videoUrl = body?.videoUrl as string | undefined;

    if (!videoUrl || typeof videoUrl !== "string") {
      return NextResponse.json(
        { error: "videoUrl is required" },
        { status: 400 }
      );
    }

    const normalizedUrl = normalizeVideoUrl(videoUrl);
    const detectedCity = detectCityFromUrl(normalizedUrl);
    const city: CityKey = detectedCity ?? "tokyo";

    const template = getTemplateForCity(city);
    const id = uuidv4();
    const itinerary = createItineraryFromTemplate(
      template,
      normalizedUrl,
      id
    );

    // TODO: await saveItinerary(itinerary) with Supabase upsert on server

    return NextResponse.json({ itinerary });
  } catch {
    return NextResponse.json(
      { error: "Failed to generate itinerary" },
      { status: 500 }
    );
  }
}
