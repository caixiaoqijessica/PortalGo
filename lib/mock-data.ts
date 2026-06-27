import type { CityKey, Itinerary, ItineraryTemplate, Place } from "./types";

function place(
  id: string,
  name: string,
  confidence: number,
  lat: number,
  lng: number
): Place {
  return { id, name, confidence, lat, lng };
}

const TOKYO_TEMPLATE: ItineraryTemplate = {
  destination: "Tokyo",
  title: "Tokyo 3-Day Itinerary",
  places: [
    place("shibuya", "Shibuya Crossing", 98, 35.6595, 139.7004),
    place("meiji", "Meiji Shrine", 94, 35.6764, 139.6993),
    place("harajuku", "Harajuku", 91, 35.6702, 139.7027),
    place("asakusa", "Asakusa", 89, 35.7148, 139.7967),
    place("skytree", "Tokyo Skytree", 87, 35.7101, 139.8107),
    place("ueno", "Ueno Park", 86, 35.7146, 139.7731),
    place("teamlab", "TeamLab Planets", 88, 35.6498, 139.7833),
    place("ginza", "Ginza", 85, 35.6717, 139.7649),
    place("tower", "Tokyo Tower", 90, 35.6586, 139.7454),
  ],
  days: [
    { day: 1, placeIds: ["shibuya", "harajuku", "meiji"] },
    { day: 2, placeIds: ["asakusa", "skytree", "ueno"] },
    { day: 3, placeIds: ["teamlab", "ginza", "tower"] },
  ],
};

const KYOTO_TEMPLATE: ItineraryTemplate = {
  destination: "Kyoto",
  title: "Kyoto 3-Day Itinerary",
  places: [
    place("fushimi", "Fushimi Inari Shrine", 97, 34.9671, 135.7727),
    place("kiyomizu", "Kiyomizu-dera", 95, 34.9949, 135.785),
    place("arashiyama", "Arashiyama Bamboo Grove", 93, 35.017, 135.6719),
    place("gion", "Gion District", 91, 35.0037, 135.7788),
    place("nishiki", "Nishiki Market", 88, 35.005, 135.7649),
    place("kinkaku", "Kinkaku-ji", 92, 35.0394, 135.7292),
    place("philosopher", "Philosopher's Path", 87, 35.0267, 135.7945),
    place("nijo", "Nijo Castle", 86, 35.0142, 135.7481),
    place("pontocho", "Pontocho Alley", 89, 35.0054, 135.7707),
  ],
  days: [
    { day: 1, placeIds: ["fushimi", "kiyomizu", "gion"] },
    { day: 2, placeIds: ["arashiyama", "kinkaku", "philosopher"] },
    { day: 3, placeIds: ["nishiki", "nijo", "pontocho"] },
  ],
};

const PARIS_TEMPLATE: ItineraryTemplate = {
  destination: "Paris",
  title: "Paris 3-Day Itinerary",
  places: [
    place("eiffel", "Eiffel Tower", 99, 48.8584, 2.2945),
    place("louvre", "Louvre Museum", 96, 48.8606, 2.3376),
    place("montmartre", "Montmartre", 93, 48.8867, 2.3431),
    place("notredame", "Notre-Dame area", 90, 48.853, 2.3499),
    place("champs", "Champs-Élysées", 88, 48.8698, 2.3078),
    place("marais", "Le Marais", 87, 48.859, 2.3622),
    place("seine", "Seine River Cruise", 85, 48.8566, 2.3522),
    place("orsay", "Musée d'Orsay", 89, 48.86, 2.3266),
    place("latin", "Latin Quarter", 86, 48.8493, 2.347),
  ],
  days: [
    { day: 1, placeIds: ["eiffel", "seine", "latin"] },
    { day: 2, placeIds: ["louvre", "marais", "champs"] },
    { day: 3, placeIds: ["montmartre", "notredame", "orsay"] },
  ],
};

const BALI_TEMPLATE: ItineraryTemplate = {
  destination: "Bali",
  title: "Bali 3-Day Itinerary",
  places: [
    place("monkey", "Ubud Monkey Forest", 96, -8.5185, 115.259),
    place("rice", "Tegallalang Rice Terrace", 94, -8.4312, 115.2795),
    place("tanah", "Tanah Lot Temple", 92, -8.6211, 115.0868),
    place("seminyak", "Seminyak Beach", 90, -8.691, 115.168),
    place("uluwatu", "Uluwatu Temple", 91, -8.8291, 115.0849),
    place("tirta", "Tirta Empul Temple", 88, -8.4153, 115.3155),
    place("campuhan", "Campuhan Ridge Walk", 87, -8.5069, 115.262),
    place("jimbalan", "Jimbaran Bay Seafood", 85, -8.7897, 115.113),
    place("sacred", "Sacred Monkey Forest Sanctuary", 89, -8.5185, 115.259),
  ],
  days: [
    { day: 1, placeIds: ["monkey", "campuhan", "rice"] },
    { day: 2, placeIds: ["tanah", "seminyak", "jimbalan"] },
    { day: 3, placeIds: ["uluwatu", "tirta", "sacred"] },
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
    days: template.days.map((d) => ({ ...d, placeIds: [...d.placeIds] })),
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
