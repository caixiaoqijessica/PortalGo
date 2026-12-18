/** Numbers and words shared by the account routes, the store and the account page. Safe in the browser. */

/** Most lists one account can keep. Keeps the index document far below Firestore's 1 MiB limit. */
export const MAX_SAVED_LISTS = 100;

/** Most ids one "add these lists" request may carry (the browser sends longer lists in chunks). */
export const MAX_CLAIM_IDS = 50;

/** The word a person types to confirm deleting their account. Also required of API callers. */
export const DELETE_CONFIRMATION = "DELETE";
