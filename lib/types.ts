export type PlaceDetails = {
  rating?: number;
  reviewCount?: number;
  openingHours?: string;
  openingDays?: string;
  /** Display price e.g. $, $$, Free, — */
  priceLabel?: string;
  priceLevel?: number;
  typicalDurationMinutes?: number;
  whyVisit?: string;
  officialWebsite?: string;
  photoUrl?: string;
  placeTypes?: string[];
  summarySource?:
    | "google_reviews"
    | "google_generative"
    | "google_editorial"
    | "video"
    | "glm";
  summaryAttribution?: string;
  /**
   * Google's id for the place (Places API `id`), when Google found it. A trip merges the same
   * place seen in different videos by this id. Google's terms let apps keep place ids.
   */
  googlePlaceId?: string;
  /** @deprecated use priceLabel */
  ticketPrice?: string;
};

export type Place = {
  id: string;
  name: string;
  confidence: number;
  lat?: number;
  lng?: number;
  details?: PlaceDetails;
  isHotel?: boolean;
  isActivity?: boolean;
  customDurationMinutes?: number;
};

export type DayPlan = {
  day: number;
  placeIds: string[];
  hotelPlaceId?: string | null;
};

export type GenerationGoal = "itinerary" | "places";

export type ExtractionDebug = {
  platform: string;
  caption?: string;
  transcript?: string;
  transcriptSource?: "subtitle" | "asr" | "none";
  hasTranscript: boolean;
  onScreenText?: string;
  hasOnScreenText: boolean;
  sourceText: string;
  capturedAt: string;
};

export type Itinerary = {
  id: string;
  destination: string;
  title: string;
  videoUrl: string;
  places: Place[];
  days: DayPlan[];
  createdAt: string;
  goal?: GenerationGoal;
  extractionDebug?: ExtractionDebug;
  /** Sample data, not extracted from the user's link. Always shown with a visible label. */
  isDemo?: boolean;
};

export type CityKey = "tokyo" | "kyoto" | "paris" | "bali";

export type ItineraryTemplate = Omit<Itinerary, "id" | "videoUrl" | "createdAt">;

export type TimelineItemType = "travel" | "visit" | "activity";

export type TimelineItem = {
  type: TimelineItemType;
  startMinutes: number;
  endMinutes: number;
  startTime: string;
  endTime: string;
  timeRange: string;
  label: string;
  mapsUrl?: string;
  fromName?: string;
  toName?: string;
  durationMinutes: number;
};

export type DayTimeEstimate = {
  day: number;
  timeline: TimelineItem[];
  visitMinutes: number;
  travelMinutes: number;
  totalMinutes: number;
  isRushed: boolean;
};
