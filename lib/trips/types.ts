/**
 * Trips (decision 0003): the shapes the app works with. Client-safe, no imports.
 *
 * Database rows (snake_case) never leave lib/trips/store.ts; everything else sees these.
 */

/** What a member may do on a trip. A solo trip has one member, its owner. */
export type TripRole = "owner" | "editor" | "viewer";

/** Hours of sightseeing a day the planner aims for. */
export type TripPace = "relaxed" | "normal" | "packed";

export type TripStatus = "planning" | "archived";

/** A member's opinion of a place. Unrated counts as "maybe". */
export type PlaceRating = "want" | "maybe" | "skip";

export type TripPlatform = "tiktok" | "instagram" | "youtube";

export type SourceStatus = "queued" | "processing" | "done" | "failed";

/** A trip as its members see it in a list, with the viewer's own role. */
export type TripSummary = {
  id: string;
  name: string;
  destination: string | null;
  /** First day, YYYY-MM-DD, when known. */
  startDate: string | null;
  dayCount: number | null;
  pace: TripPace;
  status: TripStatus;
  role: TripRole;
  createdAt: string;
  updatedAt: string;
};

/** One video link added to a trip. */
export type TripSource = {
  id: string;
  url: string;
  platform: TripPlatform;
  status: SourceStatus;
  /** Why the import failed, as an app error code (never a provider's message). */
  errorCode: string | null;
  placesFound: number | null;
  createdAt: string;
};

/** A place found in the trip's videos, merged across them. */
export type TripPlace = {
  id: string;
  name: string;
  googlePlaceId: string | null;
  lat: number | null;
  lng: number | null;
  /** PlaceDetails (lib/types.ts) as stored. */
  details: Record<string, unknown>;
  /** How many of the trip's videos mention it. */
  seenIn: number;
};

/** Everything a member sees when they open a trip. */
export type TripDetail = TripSummary & {
  sources: TripSource[];
  places: TripPlace[];
  /** The viewer's own ratings, by place id. Places missing here are unrated. */
  myRatings: Record<string, PlaceRating>;
};

/** Someone on the trip, as the others see them. No uid and no email. */
export type TripMember = {
  /** Stands for the person on this trip only (lib/trips/view.ts). */
  key: string;
  /** The name they chose, if any. */
  name: string | null;
  role: TripRole;
  you: boolean;
};

/** What the trip page shows: the trip, who is on it, and everyone's votes. */
export type TripView = TripDetail & {
  members: TripMember[];
  /** place id -> member key -> rating. */
  votes: Record<string, Record<string, PlaceRating>>;
};

/** What a person with an invite link sees before joining. */
export type InvitePreview = { name: string; destination: string | null; members: number };

/** What a person can change about a trip. Omitted fields stay as they are; null clears. */
export type TripFields = {
  name: string;
  destination: string | null;
  startDate: string | null;
  dayCount: number | null;
  pace: TripPace;
};
