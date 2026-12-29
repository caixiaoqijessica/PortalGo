/**
 * Server only. Share links for saved lists (with or without their day plan), and the display name shown on them.
 *
 * A share is its own random id (`/s/{shareId}`), never the list id:
 *  - the same list id can sit in several accounts (a cached result, or someone's saved copy), and a
 *    link must belong to exactly one owner, whose name it may show;
 *  - "Stop sharing" must end the link at once. A new link after stopping gets a new id, so an old
 *    link never comes back to life.
 *
 * The link stores no content. It points at the owner's private copy, and it only opens while the
 * owner's list index still names it (`ListMeta.shareId`). So a half-finished "stop sharing" or list
 * removal leaves a dead pointer, never a live link, and both are safe to repeat.
 *
 * Every write takes the owner's uid from the verified session, never from the client.
 */
import { randomBytes } from "node:crypto";
import { getFirestoreDb } from "../firebase-admin";
import { isItineraryId } from "../cache/result-store";
import { parsePlan } from "../plan-store";
import type { Itinerary } from "../types";
import { checkDisplayName } from "./display-name";
import { isShareId } from "./limits";
import { isUid, listRef, listsOf, shareRef, userRef, type ShareDoc, type UserDoc } from "./refs";
import type { ShareState, SharedListView } from "./types";

export type { ShareState };

export function newShareId(): string {
  return randomBytes(16).toString("base64url");
}

/** What a link shows besides the list. Both are off unless the owner turns them on. */
export type ShareOptions = { showName?: boolean; showPlan?: boolean };

export type ShareOutcome = { ok: true; share: ShareState; created: boolean } | { ok: false; reason: "not_found" };

/**
 * Share one of the account's lists. Idempotent: a list that is already shared keeps its link (and its
 * settings). A link whose record has gone missing is replaced with a new one.
 */
export async function createShare(
  uid: string,
  listId: string,
  options: ShareOptions = {},
  now: Date = new Date()
): Promise<ShareOutcome> {
  if (!isItineraryId(listId)) return { ok: false, reason: "not_found" };
  const owner = userRef(uid);
  // Made outside the transaction so a retried transaction writes the same id.
  const fresh = newShareId();

  return getFirestoreDb().runTransaction(async (tx) => {
    const [snap] = await tx.getAll(owner);
    const lists = listsOf(snap.data());
    const index = lists.findIndex((l) => l.id === listId);
    if (!snap.exists || index < 0) return { ok: false, reason: "not_found" } as const;

    const meta = lists[index];
    if (meta.shareId && isShareId(meta.shareId)) {
      const [current] = await tx.getAll(shareRef(meta.shareId));
      const doc = current.data() as Partial<ShareDoc> | undefined;
      if (current.exists && doc?.ownerUid === uid && doc.listId === listId) {
        return { ok: true, created: false, share: stateOf(meta.shareId, doc) } as const;
      }
    }

    const showName = options.showName === true;
    const showPlan = options.showPlan === true;
    const doc: ShareDoc = { ownerUid: uid, listId, showName, showPlan, createdAt: now.toISOString() };
    tx.set(shareRef(fresh), doc);
    const next = [...lists];
    next[index] = { ...meta, shareId: fresh, showName, showPlan };
    tx.set(owner, { lists: next }, { merge: true });
    return { ok: true, created: true, share: { shareId: fresh, showName, showPlan } } as const;
  });
}

function stateOf(shareId: string, doc: Partial<ShareDoc>): ShareState {
  return { shareId, showName: doc.showName === true, showPlan: doc.showPlan === true };
}

/** Turn the owner's name or day plan on or off for one shared list. Settings left out stay as they are. */
export async function setShareOptions(uid: string, listId: string, options: ShareOptions): Promise<ShareOutcome> {
  if (!isItineraryId(listId)) return { ok: false, reason: "not_found" };
  const owner = userRef(uid);

  return getFirestoreDb().runTransaction(async (tx) => {
    const [snap] = await tx.getAll(owner);
    const lists = listsOf(snap.data());
    const index = lists.findIndex((l) => l.id === listId);
    const shareId = index >= 0 ? lists[index].shareId : undefined;
    if (!shareId || !isShareId(shareId)) return { ok: false, reason: "not_found" } as const;

    const [current] = await tx.getAll(shareRef(shareId));
    const doc = current.data() as Partial<ShareDoc> | undefined;
    if (!current.exists || doc?.ownerUid !== uid) return { ok: false, reason: "not_found" } as const;

    const share = stateOf(shareId, { ...doc, ...options });
    const { showName, showPlan } = share;
    tx.set(shareRef(shareId), { showName, showPlan }, { merge: true });
    const next = [...lists];
    next[index] = { ...lists[index], showName, showPlan };
    tx.set(owner, { lists: next }, { merge: true });
    return { ok: true, created: false, share } as const;
  });
}

/** Delete a share record, but only if it belongs to this account. */
export async function deleteShareRecord(uid: string, shareId: string | undefined): Promise<void> {
  if (!shareId || !isShareId(shareId)) return;
  const ref = shareRef(shareId);
  const snap = await ref.get();
  if (snap.exists && (snap.data() as Partial<ShareDoc>).ownerUid === uid) await ref.delete();
}

/**
 * Stop sharing a list. The link record goes first, so the link is dead even if clearing the index then
 * fails (the page shows it as shared, and stopping again finishes the job). The list also leaves the
 * owner's public profile: a profile entry without a working link is never shown either way.
 */
export async function stopSharing(uid: string, listId: string): Promise<"stopped" | "not_shared" | "not_found"> {
  if (!isItineraryId(listId)) return "not_found";
  const owner = userRef(uid);
  const snap = await owner.get();
  const meta = listsOf(snap.data()).find((l) => l.id === listId);
  if (!meta) return "not_found";
  if (!meta.shareId) return "not_shared";

  const stopped = meta.shareId;
  await deleteShareRecord(uid, stopped);
  await getFirestoreDb().runTransaction(async (tx) => {
    const [fresh] = await tx.getAll(owner);
    const lists = listsOf(fresh.data()).map((l) => {
      if (l.id !== listId || l.shareId !== stopped) return l;
      const rest = { ...l };
      delete rest.shareId;
      delete rest.showName;
      delete rest.showPlan;
      // A profile only points at share links, so the list leaves the profile with its link.
      delete rest.onProfile;
      return rest;
    });
    tx.set(owner, { lists }, { merge: true });
  });
  return "stopped";
}

/**
 * What a share link shows, or null for every kind of "no": unknown id, stopped, list removed, account
 * deleted, or a record that its owner's index no longer names. Never includes the owner's uid or email.
 */
export async function getSharedList(shareId: string): Promise<SharedListView<Itinerary> | null> {
  if (!isShareId(shareId)) return null;
  const snap = await shareRef(shareId).get();
  if (!snap.exists) return null;
  const share = snap.data() as Partial<ShareDoc>;
  if (!isUid(share.ownerUid) || typeof share.listId !== "string" || !isItineraryId(share.listId)) return null;

  const ownerSnap = await userRef(share.ownerUid).get();
  if (!ownerSnap.exists) return null;
  const owner = ownerSnap.data() as Partial<UserDoc>;
  if (!listsOf(owner).some((l) => l.id === share.listId && l.shareId === shareId)) return null;

  const content = await listRef(share.ownerUid, share.listId).get();
  const data = content.exists ? content.data() : undefined;
  const payload = data?.payload;
  if (typeof payload !== "string") return null;

  let itinerary: Itinerary;
  try {
    itinerary = JSON.parse(payload) as Itinerary;
  } catch {
    return null;
  }
  // Saved copies never hold it; this keeps it that way even for a copy written by older code.
  delete itinerary.extractionDebug;

  // The owner's name as it is NOW: changing or clearing it updates every link at once.
  const name = share.showName === true ? checkDisplayName(owner.displayName ?? "") : null;
  const ids = new Set((itinerary.places ?? []).map((p) => p.id));
  const plan = share.showPlan === true && typeof data?.plan === "string" ? parsePlan(data.plan, ids) : null;
  return { itinerary, sharedBy: name?.ok ? name.value : null, plan };
}

export type NameOutcome = { ok: true; displayName: string | null } | { ok: false; message: string };

/** Set (or, with null or "", clear) the name shown on shared lists. */
export async function setDisplayName(uid: string, raw: unknown): Promise<NameOutcome> {
  let displayName: string | null = null;
  if (raw !== null && raw !== "") {
    const check = checkDisplayName(raw);
    if (!check.ok) return check;
    displayName = check.value;
  }
  await userRef(uid).set({ displayName }, { merge: true });
  return { ok: true, displayName };
}

export async function getDisplayName(uid: string): Promise<string | null> {
  const snap = await userRef(uid).get();
  const value = (snap.data() as Partial<UserDoc> | undefined)?.displayName;
  return typeof value === "string" && value ? value : null;
}
