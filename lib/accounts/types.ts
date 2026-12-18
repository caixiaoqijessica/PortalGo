/** Shapes shared by the account routes, the store and the browser. Safe to import anywhere. */

/** One entry in a person's list history (titles and counts only; the content is fetched on open). */
export type ListMeta = {
  id: string;
  title: string;
  destination: string;
  placeCount: number;
  savedAt: string;
};

export type SaveResult = {
  saved: string[];
  alreadySaved: string[];
  /** Not saved because the account is at its list limit. */
  rejectedFull: string[];
};

export type ClaimResult = SaveResult & {
  /** Ids that were not valid, or no longer exist on the server (the share copy expires after 30 days). */
  notFound: string[];
};
