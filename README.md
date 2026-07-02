# PortalGo

Turn travel video links into Google Maps-ready place lists.

Paste a TikTok, Instagram Reel, or YouTube Shorts link — PortalGo finds the places, enriches them with photos and hours, and helps you save them to Google Maps.

## Quick start

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Enter your email (100% free) and paste a video link to extract places.

## MVP scope

This version focuses on **places extraction and Google Maps export**:

- Mock AI extraction when `ZHIPU_API_KEY` is not set; **real GLM extraction** when configured
- Demo destinations for Tokyo, Kyoto, Paris, and Bali
- **Real interactive maps** via OpenStreetMap (default) or Google Maps (with API key)
- Email gate with **Firebase Firestore** lead storage
- Session-based storage (optional Supabase for cross-device share links)

## Firebase (email leads)

Required for generation — users must enter an email before extracting places.

1. Create a [Firebase](https://console.firebase.google.com/) project
2. Enable **Firestore Database**
3. Project settings → Service accounts → Generate new private key
4. Add to `.env.local`:

```env
FIREBASE_PROJECT_ID=your-project-id
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxxx@your-project-id.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

Emails are stored in the `leads` collection (document ID = SHA-256 hash of normalized email).

## Maps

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

## Environment variables

| Variable | Purpose |
|----------|---------|
| `FIREBASE_PROJECT_ID` | **Required for generation** — Firebase project ID |
| `FIREBASE_CLIENT_EMAIL` | **Required for generation** — service account email |
| `FIREBASE_PRIVATE_KEY` | **Required for generation** — service account private key |
| `ZHIPU_API_KEY` | **Required for real extraction** — GLM parses caption + on-screen text |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Google Maps tiles + geocoding for extracted places |
| `GOOGLE_PLACES_API_KEY` | Server-side Places API (New) for photos, hours, ratings — falls back to public key |
| `NEXT_PUBLIC_SUPABASE_URL` | Optional: persist place lists for share links |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional: Supabase client auth |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | Google Analytics 4 measurement ID (e.g. `G-ZZVJ9PXLP8`) |

## Deploy on Vercel

1. Push to GitHub
2. Import the repo in [Vercel](https://vercel.com)
3. Add Firebase + optional API keys as env vars
4. Deploy

```bash
npm run build
```

## Project structure

```
app/
  page.tsx              # Landing page (email + video URL)
  places/[id]/          # Extracted places result
  api/generate/         # Places extraction API
  api/leads/            # Email lead capture
components/             # Reusable UI components
lib/                    # Extraction pipeline, Firebase, map utils
```
