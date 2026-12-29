import type { SavedPlan } from "../plan-store";

/** Shapes shared by the account routes, the store and the browser. Safe to import anywhere. */

/** One entry in a person's list history (titles and counts only; the content is fetched on open). */
export type ListMeta = {
  id: string;
  title: string;
  destination: string;
  placeCount: number;
  savedAt: string;
  /** Set while the list is shared by link (`/s/{shareId}`). */
  shareId?: string;
  /** Whether that link shows the owner's display name. */
  showName?: boolean;
  /** Whether that link shows the owner's day plan, with its dates. */
  showPlan?: boolean;
  /** A day plan is stored with this list. */
  hasPlan?: boolean;
  /** "shared": a copy saved from someone else's link. */
  from?: "shared";
  /** Listed on the owner's public profile. Only counts while the list is shared (`shareId`). */
  onProfile?: boolean;
};

/** The owner's own view of their public profile settings. */
export type ProfileSettings = {
  handle: string | null;
  bio: string | null;
  /** Whether `/u/{handle}` opens for anyone. Off until the person turns it on. */
  public: boolean;
};

/** One list on a public profile: its share link, and what the owner's list index says about it. */
export type ProfileList = { shareId: string; title: string; destination: string; placeCount: number };

/** What anyone with a profile link gets. Never the owner's uid or email. */
export type PublicProfile = {
  handle: string;
  name: string | null;
  bio: string | null;
  /** The month the account was made, "YYYY-MM", or null. */
  since: string | null;
  lists: ProfileList[];
};

/** A share link's state, as the owner sees it. */
export type ShareState = { shareId: string; showName: boolean; showPlan: boolean };

/** What anyone with a share link gets: the list, and the owner's name and day plan only if they chose to show them. */
export type SharedListView<T> = { itinerary: T; sharedBy: string | null; plan: SavedPlan | null };

export type SaveResult = {
  saved: string[];
  alreadySaved: string[];
  /** Not saved because the account is at its list limit. */
  rejectedFull: string[];
};

export type ClaimResult = SaveResult & {
  /**
   * List ids or share ids that could not be added: not valid, or gone (a list's 30-day server copy
   * expired, or its owner stopped sharing it).
   */
  notFound: string[];
};
