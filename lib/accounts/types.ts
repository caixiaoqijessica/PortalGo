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
  /** "shared": a copy saved from someone else's link. */
  from?: "shared";
};

/** A share link's state, as the owner sees it. */
export type ShareState = { shareId: string; showName: boolean };

/** What anyone with a share link gets: the list, and the owner's name only if they chose to show it. */
export type SharedListView<T> = { itinerary: T; sharedBy: string | null };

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
