const SKIP_TYPES = new Set([
  "establishment",
  "point_of_interest",
  "food",
  "store",
  "geocode",
  "premise",
  "locality",
  "political",
]);

const TYPE_LABELS: Record<string, string> = {
  bar: "Bar",
  night_club: "Night club",
  restaurant: "Restaurant",
  cafe: "Cafe",
  bakery: "Bakery",
  museum: "Museum",
  tourist_attraction: "Attraction",
  park: "Park",
  shopping_mall: "Shopping",
  hotel: "Hotel",
  lodging: "Hotel",
  meal_takeaway: "Takeaway",
  art_gallery: "Gallery",
  church: "Church",
  temple: "Temple",
  spa: "Spa",
  gym: "Gym",
  bookstore: "Bookstore",
  clothing_store: "Shop",
};

function titleCaseType(raw: string): string {
  return raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatPlaceCategory(types?: string[]): string | undefined {
  if (!types?.length) return undefined;

  for (const type of types) {
    if (SKIP_TYPES.has(type)) continue;
    if (TYPE_LABELS[type]) return TYPE_LABELS[type];
  }

  const fallback = types.find((t) => !SKIP_TYPES.has(t));
  return fallback ? titleCaseType(fallback) : undefined;
}

export function formatPlaceListLabel(
  index: number,
  types?: string[]
): string {
  const category = formatPlaceCategory(types);
  const number = `#${index + 1}`;
  return category ? `${number} · ${category}` : number;
}
