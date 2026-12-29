import type { Place, PlaceDetails } from "./types";
import { getOfficialWebsite } from "./place-websites";

// TODO: Replace with Google Places API (rating, opening_hours, price_level, editorial_summary)
export const PLACE_DETAILS: Record<string, Omit<PlaceDetails, "officialWebsite">> = {
  // Tokyo
  shibuya: {
    rating: 4.7,
    reviewCount: 12400,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 60,
    whyVisit: "The world's busiest crossing — iconic neon energy and people-watching.",
  },
  meiji: {
    rating: 4.8,
    reviewCount: 31200,
    openingHours: "Sunrise – sunset",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 90,
    whyVisit: "Serene forest shrine in the heart of the city — a peaceful contrast to Shibuya.",
  },
  harajuku: {
    rating: 4.5,
    reviewCount: 8900,
    openingHours: "10:00 AM – 8:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Youth fashion, quirky cafés, and Takeshita Street's colorful culture.",
  },
  asakusa: {
    rating: 4.7,
    reviewCount: 45600,
    openingHours: "6:00 AM – 5:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 90,
    whyVisit: "Tokyo's oldest temple district with traditional snacks and rickshaw rides.",
  },
  skytree: {
    rating: 4.6,
    reviewCount: 52100,
    openingHours: "10:00 AM – 9:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "¥2,100",
    typicalDurationMinutes: 120,
    whyVisit: "Panoramic views from Japan's tallest tower — best at sunset.",
  },
  ueno: {
    rating: 4.5,
    reviewCount: 18700,
    openingHours: "5:00 AM – 11:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 90,
    whyVisit: "Cherry blossoms, museums, and a relaxed park stroll away from the crowds.",
  },
  teamlab: {
    rating: 4.8,
    reviewCount: 24300,
    openingHours: "10:00 AM – 8:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "¥3,800",
    typicalDurationMinutes: 90,
    whyVisit: "Immersive digital art that went viral — a must for Instagram travelers.",
  },
  ginza: {
    rating: 4.4,
    reviewCount: 6200,
    openingHours: "11:00 AM – 9:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Upscale shopping, department stores, and refined dining in Tokyo's luxury district.",
  },
  tower: {
    rating: 4.5,
    reviewCount: 38900,
    openingHours: "9:00 AM – 10:30 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "¥1,200",
    typicalDurationMinutes: 75,
    whyVisit: "Classic Tokyo landmark with observation decks and evening illuminations.",
  },
  // Kyoto
  fushimi: {
    rating: 4.8,
    reviewCount: 67800,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Thousands of vermillion torii gates winding up the mountain — Kyoto's most photographed spot.",
  },
  kiyomizu: {
    rating: 4.7,
    reviewCount: 41200,
    openingHours: "6:00 AM – 6:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "¥400",
    typicalDurationMinutes: 90,
    whyVisit: "Wooden stage temple with sweeping views over Kyoto's historic skyline.",
  },
  arashiyama: {
    rating: 4.6,
    reviewCount: 29400,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 90,
    whyVisit: "Towering bamboo grove — ethereal and peaceful, especially early morning.",
  },
  gion: {
    rating: 4.5,
    reviewCount: 15600,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Geisha district with traditional machiya townhouses and lantern-lit alleys.",
  },
  nishiki: {
    rating: 4.4,
    reviewCount: 9800,
    openingHours: "9:00 AM – 6:00 PM",
    openingDays: "Wed–Mon (closed Tue)",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 75,
    whyVisit: "Kyoto's kitchen — narrow market lane packed with street food and local specialties.",
  },
  kinkaku: {
    rating: 4.7,
    reviewCount: 36700,
    openingHours: "9:00 AM – 5:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "¥500",
    typicalDurationMinutes: 60,
    whyVisit: "Golden Pavilion reflected in a mirror pond — one of Japan's most iconic sights.",
  },
  philosopher: {
    rating: 4.6,
    reviewCount: 7400,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 60,
    whyVisit: "Quiet canal-side walk lined with cherry trees — perfect for a slow afternoon.",
  },
  nijo: {
    rating: 4.6,
    reviewCount: 21300,
    openingHours: "8:45 AM – 5:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "¥1,300",
    typicalDurationMinutes: 90,
    whyVisit: "Shogun castle with famous nightingale floors that chirp when walked upon.",
  },
  pontocho: {
    rating: 4.5,
    reviewCount: 5200,
    openingHours: "5:00 PM – 11:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Atmospheric dining alley along the Kamo River — ideal for an evening meal.",
  },
  // Paris
  eiffel: {
    rating: 4.7,
    reviewCount: 312000,
    openingHours: "9:30 AM – 11:45 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "€29",
    typicalDurationMinutes: 120,
    whyVisit: "The symbol of Paris — climb or admire the sparkle show every hour after dark.",
  },
  louvre: {
    rating: 4.7,
    reviewCount: 289000,
    openingHours: "9:00 AM – 6:00 PM",
    openingDays: "Wed–Mon (closed Tue)",
    ticketPrice: "€22",
    typicalDurationMinutes: 180,
    whyVisit: "World's greatest art museum — Mona Lisa, Venus de Milo, and endless galleries.",
  },
  montmartre: {
    rating: 4.6,
    reviewCount: 87400,
    openingHours: "6:00 AM – 10:30 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 150,
    whyVisit: "Artists' hilltop village with Sacré-Cœur and sweeping Paris panoramas.",
  },
  notredame: {
    rating: 4.7,
    reviewCount: 156000,
    openingHours: "8:00 AM – 6:45 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 60,
    whyVisit: "Gothic masterpiece on Île de la Cité — exterior still stunning during restoration.",
  },
  champs: {
    rating: 4.4,
    reviewCount: 42300,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 90,
    whyVisit: "Grand boulevard from Arc de Triomphe to Place de la Concorde — shopping and strolling.",
  },
  marais: {
    rating: 4.6,
    reviewCount: 18900,
    openingHours: "10:00 AM – 8:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Trendy historic quarter with boutiques, falafel, and hidden courtyards.",
  },
  seine: {
    rating: 4.5,
    reviewCount: 34100,
    openingHours: "10:00 AM – 10:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "€17",
    typicalDurationMinutes: 75,
    whyVisit: "See Paris from the water — bridges, monuments, and golden hour reflections.",
  },
  orsay: {
    rating: 4.8,
    reviewCount: 67200,
    openingHours: "9:30 AM – 6:00 PM",
    openingDays: "Tue–Sun (closed Mon)",
    ticketPrice: "€16",
    typicalDurationMinutes: 150,
    whyVisit: "Impressionist heaven in a stunning former railway station — Monet, Van Gogh, Degas.",
  },
  latin: {
    rating: 4.5,
    reviewCount: 11200,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 90,
    whyVisit: "Student quarter with bookshops, bistros, and the Sorbonne's intellectual vibe.",
  },
  // Bali
  monkey: {
    rating: 4.5,
    reviewCount: 28400,
    openingHours: "8:30 AM – 6:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "IDR 80,000",
    typicalDurationMinutes: 90,
    whyVisit: "Playful macaques in a lush jungle sanctuary — watch your sunglasses!",
  },
  rice: {
    rating: 4.7,
    reviewCount: 19800,
    openingHours: "7:00 AM – 6:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "IDR 15,000",
    typicalDurationMinutes: 60,
    whyVisit: "Iconic terraced paddies — Bali's most photogenic landscape at golden hour.",
  },
  tanah: {
    rating: 4.6,
    reviewCount: 35600,
    openingHours: "7:00 AM – 7:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "IDR 60,000",
    typicalDurationMinutes: 90,
    whyVisit: "Sea temple on a rock offshore — magical at sunset with crashing waves.",
  },
  seminyak: {
    rating: 4.4,
    reviewCount: 8900,
    openingHours: "24 hours",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 120,
    whyVisit: "Upscale beach clubs, boutiques, and sunset cocktails on the sand.",
  },
  uluwatu: {
    rating: 4.7,
    reviewCount: 42100,
    openingHours: "7:00 AM – 7:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "IDR 50,000",
    typicalDurationMinutes: 90,
    whyVisit: "Clifftop temple with Kecak fire dance performances at dusk.",
  },
  tirta: {
    rating: 4.6,
    reviewCount: 16700,
    openingHours: "8:00 AM – 6:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "IDR 50,000",
    typicalDurationMinutes: 75,
    whyVisit: "Holy spring water temple where locals and visitors participate in purification rituals.",
  },
  campuhan: {
    rating: 4.5,
    reviewCount: 6200,
    openingHours: "6:00 AM – 6:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Free admission",
    typicalDurationMinutes: 60,
    whyVisit: "Easy ridge walk above Ubud with jungle valleys and morning mist.",
  },
  jimbalan: {
    rating: 4.4,
    reviewCount: 7800,
    openingHours: "5:00 PM – 10:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "Varies by restaurant",
    typicalDurationMinutes: 120,
    whyVisit: "Beachfront seafood BBQ with your feet in the sand — a Bali classic dinner.",
  },
  sacred: {
    rating: 4.5,
    reviewCount: 28400,
    openingHours: "8:30 AM – 6:00 PM",
    openingDays: "Mon–Sun",
    ticketPrice: "IDR 80,000",
    typicalDurationMinutes: 90,
    whyVisit: "Ancient forest temple with playful monkeys and moss-covered statues.",
  },
};

function normalizeDemoDetails(
  stored: Omit<PlaceDetails, "officialWebsite">,
  officialWebsite?: string
): PlaceDetails {
  return {
    ...stored,
    priceLabel: stored.priceLabel ?? stored.ticketPrice ?? "—",
    officialWebsite,
  };
}

export function displayPriceLabel(details: PlaceDetails): string {
  return details.priceLabel ?? details.ticketPrice ?? "—";
}

/** False for a whole city or region, which has no hours, price or visit length to show. */
export function hasVisitFacts(details: PlaceDetails): boolean {
  return Boolean(
    details.openingHours || details.typicalDurationMinutes || displayPriceLabel(details) !== "—"
  );
}

export function getPlaceDetails(place: Place, destination: string): PlaceDetails {
  const stored = PLACE_DETAILS[place.id];
  const officialWebsite = getOfficialWebsite(place.id, place.name, destination);

  if (stored) {
    return normalizeDemoDetails(stored, officialWebsite);
  }

  if (place.isHotel) {
    return {
      rating: 4.2,
      reviewCount: 450,
      openingHours: "24 hours",
      openingDays: "Mon–Sun",
      priceLabel: "Check booking site",
      typicalDurationMinutes: 0,
      whyVisit: "Your home base for the day — start and end your route here.",
      officialWebsite: getOfficialWebsite(place.id, place.name, destination),
    };
  }

  if (place.id.startsWith("glm-")) {
    return {
      ...(place.details?.whyVisit ? { whyVisit: place.details.whyVisit } : {}),
      priceLabel: "—",
      officialWebsite,
    };
  }

  return {
    whyVisit: `${place.name} in ${destination}`,
    priceLabel: "—",
    officialWebsite,
  };
}

export function enrichPlace(place: Place, destination: string): Place {
  if (place.details) {
    return {
      ...place,
      details: {
        ...place.details,
        priceLabel:
          place.details.priceLabel ??
          place.details.ticketPrice ??
          "—",
        officialWebsite:
          place.details.officialWebsite ??
          getOfficialWebsite(place.id, place.name, destination),
      },
    };
  }

  return {
    ...place,
    details: getPlaceDetails(place, destination),
  };
}

export function enrichPlaces(places: Place[], destination: string): Place[] {
  return places.map((p) => enrichPlace(p, destination));
}
