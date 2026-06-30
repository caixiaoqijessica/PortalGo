import type { CityKey, Itinerary, ItineraryTemplate, Place } from "./types";
import { enrichPlace } from "./place-details";

function place(
  id: string,
  name: string,
  confidence: number,
  lat: number,
  lng: number,
  destination: string
): Place {
  return enrichPlace({ id, name, confidence, lat, lng }, destination);
}

const TOKYO_TEMPLATE: ItineraryTemplate = {
  destination: "Tokyo",
  title: "Tokyo 3-Day Itinerary",
  places: [
    place("shibuya", "Shibuya Crossing", 98, 35.6595, 139.7004, "Tokyo"),
    place("meiji", "Meiji Shrine", 94, 35.6764, 139.6993, "Tokyo"),
    place("harajuku", "Harajuku", 91, 35.6702, 139.7027, "Tokyo"),
    place("asakusa", "Asakusa", 89, 35.7148, 139.7967, "Tokyo"),
    place("skytree", "Tokyo Skytree", 87, 35.7101, 139.8107, "Tokyo"),
    place("ueno", "Ueno Park", 86, 35.7146, 139.7731, "Tokyo"),
    place("teamlab", "TeamLab Planets", 88, 35.6498, 139.7833, "Tokyo"),
    place("ginza", "Ginza", 85, 35.6717, 139.7649, "Tokyo"),
    place("tower", "Tokyo Tower", 90, 35.6586, 139.7454, "Tokyo"),
  ],
  days: [
    { day: 1, placeIds: ["shibuya", "harajuku", "meiji"], hotelPlaceId: null },
    { day: 2, placeIds: ["asakusa", "skytree", "ueno"], hotelPlaceId: null },
    { day: 3, placeIds: ["teamlab", "ginza", "tower"], hotelPlaceId: null },
  ],
};

const KYOTO_TEMPLATE: ItineraryTemplate = {
  destination: "Kyoto",
  title: "Kyoto 3-Day Itinerary",
  places: [
    place("fushimi", "Fushimi Inari Shrine", 97, 34.9671, 135.7727, "Kyoto"),
    place("kiyomizu", "Kiyomizu-dera", 95, 34.9949, 135.785, "Kyoto"),
    place("arashiyama", "Arashiyama Bamboo Grove", 93, 35.017, 135.6719, "Kyoto"),
    place("gion", "Gion District", 91, 35.0037, 135.7788, "Kyoto"),
    place("nishiki", "Nishiki Market", 88, 35.005, 135.7649, "Kyoto"),
    place("kinkaku", "Kinkaku-ji", 92, 35.0394, 135.7292, "Kyoto"),
    place("philosopher", "Philosopher's Path", 87, 35.0267, 135.7945, "Kyoto"),
    place("nijo", "Nijo Castle", 86, 35.0142, 135.7481, "Kyoto"),
    place("pontocho", "Pontocho Alley", 89, 35.0054, 135.7707, "Kyoto"),
  ],
  days: [
    { day: 1, placeIds: ["fushimi", "kiyomizu", "gion"], hotelPlaceId: null },
    { day: 2, placeIds: ["arashiyama", "kinkaku", "philosopher"], hotelPlaceId: null },
    { day: 3, placeIds: ["nishiki", "nijo", "pontocho"], hotelPlaceId: null },
  ],
};

const PARIS_TEMPLATE: ItineraryTemplate = {
  destination: "Paris",
  title: "Paris 3-Day Itinerary",
  places: [
    place("eiffel", "Eiffel Tower", 99, 48.8584, 2.2945, "Paris"),
    place("louvre", "Louvre Museum", 96, 48.8606, 2.3376, "Paris"),
    place("montmartre", "Montmartre", 93, 48.8867, 2.3431, "Paris"),
    place("notredame", "Notre-Dame area", 90, 48.853, 2.3499, "Paris"),
    place("champs", "Champs-Élysées", 88, 48.8698, 2.3078, "Paris"),
    place("marais", "Le Marais", 87, 48.859, 2.3622, "Paris"),
    place("seine", "Seine River Cruise", 85, 48.8566, 2.3522, "Paris"),
    place("orsay", "Musée d'Orsay", 89, 48.86, 2.3266, "Paris"),
    place("latin", "Latin Quarter", 86, 48.8493, 2.347, "Paris"),
  ],
  days: [
    { day: 1, placeIds: ["eiffel", "seine", "latin"], hotelPlaceId: null },
    { day: 2, placeIds: ["louvre", "marais", "champs"], hotelPlaceId: null },
    { day: 3, placeIds: ["montmartre", "notredame", "orsay"], hotelPlaceId: null },
  ],
};

const BALI_TEMPLATE: ItineraryTemplate = {
  destination: "Bali",
  title: "Bali 3-Day Itinerary",
  places: [
    place("monkey", "Ubud Monkey Forest", 96, -8.5185, 115.259, "Bali"),
    place("rice", "Tegallalang Rice Terrace", 94, -8.4312, 115.2795, "Bali"),
    place("tanah", "Tanah Lot Temple", 92, -8.6211, 115.0868, "Bali"),
    place("seminyak", "Seminyak Beach", 90, -8.691, 115.168, "Bali"),
    place("uluwatu", "Uluwatu Temple", 91, -8.8291, 115.0849, "Bali"),
    place("tirta", "Tirta Empul Temple", 88, -8.4153, 115.3155, "Bali"),
    place("campuhan", "Campuhan Ridge Walk", 87, -8.5069, 115.262, "Bali"),
    place("jimbalan", "Jimbaran Bay Seafood", 85, -8.7897, 115.113, "Bali"),
    place("sacred", "Sacred Monkey Forest Sanctuary", 89, -8.5185, 115.259, "Bali"),
  ],
  days: [
    { day: 1, placeIds: ["monkey", "campuhan", "rice"], hotelPlaceId: null },
    { day: 2, placeIds: ["tanah", "seminyak", "jimbalan"], hotelPlaceId: null },
    { day: 3, placeIds: ["uluwatu", "tirta", "sacred"], hotelPlaceId: null },
  ],
};

const TEMPLATES: Record<CityKey, ItineraryTemplate> = {
  tokyo: TOKYO_TEMPLATE,
  kyoto: KYOTO_TEMPLATE,
  paris: PARIS_TEMPLATE,
  bali: BALI_TEMPLATE,
};

export const DEMO_VIDEO_URLS: Record<CityKey, string> = {
  tokyo: "https://www.tiktok.com/@traveltokyo/video/7123456789012345678",
  kyoto: "https://www.instagram.com/reel/kyoto-travel-demo/",
  paris: "https://www.youtube.com/shorts/paris-travel-demo",
  bali: "https://www.tiktok.com/@baliwander/video/7987654321098765432",
};

const DEMO_URL_SET = new Set(
  Object.values(DEMO_VIDEO_URLS).map((u) => u.trim().toLowerCase())
);

export function isDemoVideoUrl(url: string): boolean {
  return DEMO_URL_SET.has(url.trim().toLowerCase());
}

export function getTemplateForCity(city: CityKey): ItineraryTemplate {
  return TEMPLATES[city];
}

export function createItineraryFromTemplate(
  template: ItineraryTemplate,
  videoUrl: string,
  id: string
): Itinerary {
  return {
    ...template,
    id,
    videoUrl,
    places: template.places.map((p) => ({ ...p })),
    days: template.days.map((d) => ({
      ...d,
      placeIds: [...d.placeIds],
      hotelPlaceId: d.hotelPlaceId ?? null,
    })),
    createdAt: new Date().toISOString(),
  };
}

export const DEMO_DESTINATIONS = [
  {
    city: "tokyo" as CityKey,
    name: "Tokyo",
    tagline: "Neon nights & ancient shrines",
    gradient: "from-rose-200 via-orange-100 to-amber-200",
    emoji: "🗼",
  },
  {
    city: "kyoto" as CityKey,
    name: "Kyoto",
    tagline: "Temples, bamboo & geisha lanes",
    gradient: "from-emerald-200 via-teal-100 to-cyan-200",
    emoji: "⛩️",
  },
  {
    city: "paris" as CityKey,
    name: "Paris",
    tagline: "Cafés, art & the City of Light",
    gradient: "from-violet-200 via-purple-100 to-pink-200",
    emoji: "🥐",
  },
  {
    city: "bali" as CityKey,
    name: "Bali",
    tagline: "Rice terraces & island sunsets",
    gradient: "from-lime-200 via-green-100 to-sky-200",
    emoji: "🌴",
  },
];
