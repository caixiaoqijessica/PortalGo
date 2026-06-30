# PortalGo

Turn travel video links into editable, Google Maps-ready itineraries.

Paste a TikTok, Instagram Reel, or YouTube Shorts link — PortalGo finds the places, builds your route, and lets you edit, export, and share.

## Quick start

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## MVP scope

This version focuses on **beautiful UX and demoability**:

- Mock AI extraction when `ZHIPU_API_KEY` is not set; **real GLM extraction** when configured
- Editable 3-day itineraries for Tokyo, Kyoto, Paris, and Bali
- **Real interactive maps** via OpenStreetMap (default) or Google Maps (with API key)
- Session-based storage (optional Supabase for cross-device share links)
- No login, accounts, or social features

## Maps

By default, the itinerary page shows a **real OpenStreetMap** with streets, tiles, and pins — no API key required.

For **Google Maps tiles**, geocoding, and place enrichment (photos, hours, ratings):

1. Create a [Google Cloud](https://console.cloud.google.com/) project
2. Enable **Maps JavaScript API**, **Geocoding API**, and **Places API (New)**
3. Create a browser-restricted API key (HTTP referrers: `localhost:3000/*`, your Vercel domain `*.vercel.app/*`)
4. Add to `.env.local`:
   ```
   NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=your_key_here
   GOOGLE_PLACES_API_KEY=your_key_here
   ```
   `GOOGLE_PLACES_API_KEY` is optional — server-side Places calls fall back to the public key.
5. Restart `npm run dev` and redeploy on Vercel with the same env vars

## Environment variables (optional)

Copy `.env.local.example` to `.env.local` and fill in as needed:

| Variable | Purpose |
|----------|---------|
| `ZHIPU_API_KEY` | **Required for real extraction** — GLM parses caption + on-screen text |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Google Maps tiles + geocoding for extracted places |
| `GOOGLE_PLACES_API_KEY` | Server-side Places API (New) for photos, hours, ratings — falls back to public key |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional: persist itineraries for share links |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional: Supabase client auth |

The app runs fully without any env vars configured (uses OpenStreetMap).

## Deploy on Vercel

1. Push to GitHub
2. Import the repo in [Vercel](https://vercel.com)
3. Deploy — no env vars required for the OSM map demo

```bash
npm run build
```

## Project structure

```
app/
  page.tsx              # Landing page
  itinerary/[id]/       # Editable itinerary result
  api/generate/         # Mock generate API (future OpenAI hook)
components/             # Reusable UI components
lib/                    # Mock data, URL utils, itinerary store, map utils
hooks/                  # useItineraryEditor
```

## Future integrations

See `// TODO` comments in:

- `lib/generate-itinerary.ts` — Zhipu GLM extraction pipeline
- `lib/extract-places.ts` — GLM prompt + JSON parsing
- `lib/zhipu.ts` — Zhipu API client
- `app/api/generate/route.ts` — Server-side generation endpoint
- `lib/geocode-place.ts` — Geocoding with Google + Nominatim fallback
- `lib/google-places-enrich.ts` — Google Places API (New) enrichment
- `lib/url-utils.ts` — Google Places place IDs
