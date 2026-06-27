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

- Mock AI extraction (no real video parsing yet)
- Editable 3-day itineraries for Tokyo, Kyoto, Paris, and Bali
- Placeholder map UI (ready for Google Maps API)
- Session-based storage (optional Supabase for cross-device share links)
- No login, accounts, or social features

## Environment variables (optional)

Copy `.env.local.example` to `.env.local` and fill in as needed:

| Variable | Purpose |
|----------|---------|
| `OPENAI_API_KEY` | Future: extract locations from video transcripts |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Future: live map tiles and directions |
| `NEXT_PUBLIC_GOOGLE_PLACES_API_KEY` | Future: enrich places with coordinates |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional: persist itineraries for share links |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional: Supabase client auth |

The app runs fully without any env vars configured.

## Deploy on Vercel

1. Push to GitHub
2. Import the repo in [Vercel](https://vercel.com)
3. Deploy — no env vars required for the demo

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
lib/                    # Mock data, URL utils, itinerary store
hooks/                  # useItineraryEditor
```

## Future integrations

See `// TODO` comments in:

- `lib/generate-itinerary.ts` — OpenAI + video parsing
- `app/api/generate/route.ts` — Server-side pipeline
- `components/MapPreview.tsx` — Google Maps JS API
- `lib/url-utils.ts` — Google Places place IDs
