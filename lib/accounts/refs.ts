/**
 * Server only. Where account data lives in Firestore, and the shape of each record:
 *
 *   users/{uid}                  who they are, their display name, and a short index of their lists
 *   saved_lists/{uid}_{listId}   one private COPY of each saved list
 *   shares/{shareId}             a link to one of those copies, owned by one account
 *   handles/{handle}             which account a public profile handle belongs to
 *
 * Shared by the list, share and profile stores so all build paths the same (checked) way.
 */
import { getFirestoreDb } from "../firebase-admin";
import { isShareId } from "./limits";
import type { ListMeta } from "./types";

const USERS = "users";
const LISTS = "saved_lists";
const SHARES = "shares";
const HANDLES = "handles";

const UID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export type UserDoc = {
  email: string | null;
  providers: string[];
  createdAt: string;
  lastLoginAt: string;
  lists: ListMeta[];
  /** Optional name the person chose. Shown on share links where they turned it on, and on their public profile. */
  displayName?: string | null;
  /** Public profile settings. Absent until the person sets one up. */
  profile?: { handle?: string | null; bio?: string | null; public?: boolean };
};

/**
 * A claimed handle. Binding only while the account's own `profile.handle` still names it, so a
 * leftover record (a rename whose clean-up failed) never blocks anyone and never opens a profile.
 */
export type HandleDoc = { uid: string; createdAt: string };

/** A share link. It holds no content: it points at the owner's saved copy, so there is one copy to delete. */
export type ShareDoc = {
  ownerUid: string;
  listId: string;
  showName: boolean;
  /** Absent on links made before plans could be shared: the plan stays private. */
  showPlan?: boolean;
  createdAt: string;
};

export function isUid(uid: unknown): uid is string {
  return typeof uid === "string" && UID_RE.test(uid);
}

export function checkUid(uid: string): string {
  // The uid becomes part of a document id; refuse anything that could change the path.
  if (!isUid(uid)) throw new Error("invalid user id");
  return uid;
}

export function userRef(uid: string) {
  return getFirestoreDb().collection(USERS).doc(checkUid(uid));
}

export function listRef(uid: string, listId: string) {
  return getFirestoreDb().collection(LISTS).doc(`${checkUid(uid)}_${listId}`);
}

export function shareRef(shareId: string) {
  if (!isShareId(shareId)) throw new Error("invalid share id");
  return getFirestoreDb().collection(SHARES).doc(shareId);
}

// Path safety only. Which handles may be claimed is `isHandle`'s job; this stays looser so a handle
// claimed under older rules can still be found and deleted.
const HANDLE_PATH_RE = /^[a-z0-9-]{1,64}$/;

export function handleRef(handle: string) {
  if (!HANDLE_PATH_RE.test(handle)) throw new Error("invalid handle");
  return getFirestoreDb().collection(HANDLES).doc(handle);
}

/** The account's list index, or an empty one. */
export function listsOf(data: unknown): ListMeta[] {
  const lists = (data as Partial<UserDoc> | undefined)?.lists;
  return Array.isArray(lists) ? (lists as ListMeta[]) : [];
}
