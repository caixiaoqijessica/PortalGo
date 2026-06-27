export type Place = {
  id: string;
  name: string;
  confidence: number;
  lat?: number;
  lng?: number;
};

export type DayPlan = {
  day: number;
  placeIds: string[];
};

export type Itinerary = {
  id: string;
  destination: string;
  title: string;
  videoUrl: string;
  places: Place[];
  days: DayPlan[];
  createdAt: string;
};

export type CityKey = "tokyo" | "kyoto" | "paris" | "bali";

export type ItineraryTemplate = Omit<Itinerary, "id" | "videoUrl" | "createdAt">;
