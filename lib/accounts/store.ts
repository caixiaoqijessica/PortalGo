/**
 * Server only. What an account owns, in Firestore:
 *
 *   users/{uid}                  who they are, and a short index of their saved lists
 *   saved_lists/{uid}_{listId}   one private COPY of each saved list
 *
 * Why copies, and why an index inside the user document instead of a query:
 *  - The public share copy (`itineraries/{id}`) expires after 30 days and is shared by anyone with
 *    the link; a saved list must outlive it and belong to one person. A copy means deleting an
 *    account never touches anyone else's list, a cached result handed to two users is fine, and
 *    holding someone's link gives no way to take their list.
 *  - Reading a list is a lookup by id, and the history page reads one document. No query means no
 *    composite index to deploy, and it works on the in-memory Firestore that demo mode and the tests
 *    run on (get, set, delete and transactions only).
 *
 * Every function takes the account's uid from the verified session, never from the client.
 * Saved lists never contain `extractionDebug` (raw caption text we don't need to keep).
 */
import { deleteLeadByEmail, getFirestoreDb, getLeadByEmail } from "../firebase-admin";
import { getItineraryById, isItineraryId } from "../cache/result-store";
import { isDemoMode } from "../demo/mode";
import type { Itinerary } from "../types";
import type { AuthIdentity } from "../auth/server";
import { MAX_CLAIM_IDS, MAX_SAVED_LISTS } from "./limits";
import type { ClaimResult, ListMeta, SaveResult } from "./types";

export { MAX_CLAIM_IDS, MAX_SAVED_LISTS };
export type { ClaimResult, ListMeta, SaveResult };

const USERS = "users";
const LISTS = "saved_lists";

const UID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

type UserDoc = {
  email: string | null;
  providers: string[];
  createdAt: string;
  lastLoginAt: string;
  lists: ListMeta[];
};

function checkUid(uid: string): string {
  // The uid becomes part of a document id; refuse anything that could change the path.
  if (!UID_RE.test(uid)) throw new Error("invalid user id");
  return uid;
}

function userRef(uid: string) {
  return getFirestoreDb().collection(USERS).doc(checkUid(uid));
}

function listRef(uid: string, listId: string) {
  return getFirestoreDb().collection(LISTS).doc(`${checkUid(uid)}_${listId}`);
}

function metaOf(itinerary: Itinerary, now: Date): ListMeta {
  return {
    id: itinerary.id,
    title: String(itinerary.title ?? "").slice(0, 200),
    destination: String(itinerary.destination ?? "").slice(0, 100),
    placeCount: itinerary.places?.length ?? 0,
    savedAt: now.toISOString(),
  };
}

function toStorable(itinerary: Itinerary): string {
  const rest: Partial<Itinerary> = { ...itinerary };
  delete rest.extractionDebug;
  return JSON.stringify(rest);
}

function newestFirst(lists: ListMeta[]): ListMeta[] {
  return [...lists].sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
}

/**
 * Make sure the account's record exists and note this sign-in. Returns `created` the first time
 * ever, so the caller can count new accounts exactly once even if two sign-ins race.
 */
export async function ensureUser(
  identity: Pick<AuthIdentity, "uid" | "email" | "provider">,
  now: Date = new Date()
): Promise<{ created: boolean }> {
  const ref = userRef(identity.uid);
  const iso = now.toISOString();
  return getFirestoreDb().runTransaction(async (tx) => {
    const [snap] = await tx.getAll(ref);
    if (!snap.exists) {
      const doc: UserDoc = {
        email: identity.email,
        providers: [identity.provider],
        createdAt: iso,
        lastLoginAt: iso,
        lists: [],
      };
      tx.set(ref, doc);
      return { created: true };
    }
    const existing = snap.data() as Partial<UserDoc>;
    const providers = [...new Set([...(existing.providers ?? []), identity.provider])];
    tx.set(ref, { email: identity.email, providers, lastLoginAt: iso }, { merge: true });
    return { created: false };
  });
}

/** The account's saved lists, newest first. Empty when there is no record yet. */
export async function getUserLists(uid: string): Promise<ListMeta[]> {
  const snap = await userRef(uid).get();
  if (!snap.exists) return [];
  return newestFirst(((snap.data() as Partial<UserDoc>).lists ?? []) as ListMeta[]);
}

/** Save copies of these lists to the account, in one transaction. Idempotent per list id. */
export async function saveListsForUser(
  identity: Pick<AuthIdentity, "uid" | "email" | "provider">,
  itineraries: Itinerary[],
  now: Date = new Date()
): Promise<SaveResult> {
  const ref = userRef(identity.uid);
  const iso = now.toISOString();
  return getFirestoreDb().runTransaction(async (tx) => {
    const [snap] = await tx.getAll(ref);
    const existing = (snap.exists ? (snap.data() as Partial<UserDoc>) : {}) as Partial<UserDoc>;
    const lists: ListMeta[] = [...(existing.lists ?? [])];
    const have = new Set(lists.map((l) => l.id));
    const result: SaveResult = { saved: [], alreadySaved: [], rejectedFull: [] };

    for (const itinerary of itineraries) {
      if (!isItineraryId(itinerary.id)) continue;
      if (have.has(itinerary.id)) {
        result.alreadySaved.push(itinerary.id);
        continue;
      }
      if (lists.length >= MAX_SAVED_LISTS) {
        result.rejectedFull.push(itinerary.id);
        continue;
      }
      lists.push(metaOf(itinerary, now));
      have.add(itinerary.id);
      tx.set(listRef(identity.uid, itinerary.id), { payload: toStorable(itinerary), savedAt: iso });
      result.saved.push(itinerary.id);
    }

    if (snap.exists) {
      tx.set(ref, { lists }, { merge: true });
    } else {
      const doc: UserDoc = {
        email: identity.email,
        providers: [identity.provider],
        createdAt: iso,
        lastLoginAt: iso,
        lists,
      };
      tx.set(ref, doc);
    }
    return result;
  });
}

/**
 * Copy lists the browser knows about into the account. Only lists that still exist in the server's
 * own store are copied, never content sent by the client.
 */
export async function claimLists(
  identity: Pick<AuthIdentity, "uid" | "email" | "provider">,
  ids: string[],
  now: Date = new Date()
): Promise<ClaimResult> {
  const unique = [...new Set(ids)].slice(0, MAX_CLAIM_IDS);
  const found: Itinerary[] = [];
  const notFound: string[] = [];

  const loaded = await Promise.all(
    unique.map(async (id) => (isItineraryId(id) ? getItineraryById(id) : null))
  );
  loaded.forEach((itinerary, i) => {
    // Sample data is never saved on a real deployment: it is not the person's, and it is labelled as a
    // sample. In demo mode EVERYTHING is sample data (and lives in memory), so saving it is what lets
    // the demo show accounts at all.
    if (itinerary && (!itinerary.isDemo || isDemoMode())) found.push(itinerary);
    else notFound.push(unique[i]);
  });

  const result = await saveListsForUser(identity, found, now);
  return { ...result, notFound };
}

/** One saved list's content, or null when this account has no such list. */
export async function getSavedList(uid: string, listId: string): Promise<Itinerary | null> {
  if (!isItineraryId(listId)) return null;
  const snap = await listRef(uid, listId).get();
  if (!snap.exists) return null;
  const payload = snap.data()?.payload;
  if (typeof payload !== "string") return null;
  try {
    return JSON.parse(payload) as Itinerary;
  } catch {
    return null;
  }
}

/** Remove one saved list. Returns false when the account had no such list. */
export async function deleteSavedList(uid: string, listId: string): Promise<boolean> {
  if (!isItineraryId(listId)) return false;
  const ref = userRef(uid);
  const snap = await ref.get();
  const lists = ((snap.exists ? (snap.data() as Partial<UserDoc>).lists : []) ?? []) as ListMeta[];
  if (!lists.some((l) => l.id === listId)) return false;

  // Content first, index second: if the second step fails, the index points at nothing (harmless
  // and retryable), rather than leaving content that no index can reach and account deletion
  // would never find.
  await listRef(uid, listId).delete();
  await getFirestoreDb().runTransaction(async (tx) => {
    const [fresh] = await tx.getAll(ref);
    const current = (((fresh.data() as Partial<UserDoc> | undefined)?.lists ?? []) as ListMeta[]);
    tx.set(ref, { lists: current.filter((l) => l.id !== listId) }, { merge: true });
  });
  return true;
}

export type AccountExport = {
  exportedAt: string;
  account: { email: string | null; providers: string[]; createdAt: string | null; lastLoginAt: string | null };
  lists: Itinerary[];
  /** The email-lead record kept for this address (source, counts), if any. */
  lead: Record<string, unknown> | null;
};

/** Everything we hold about this person, in one JSON document. */
export async function exportAccountData(
  identity: Pick<AuthIdentity, "uid" | "email">,
  now: Date = new Date()
): Promise<AccountExport> {
  const snap = await userRef(identity.uid).get();
  const doc = (snap.exists ? (snap.data() as Partial<UserDoc>) : {}) as Partial<UserDoc>;
  const metas = doc.lists ?? [];
  const lists = (await Promise.all(metas.map((m) => getSavedList(identity.uid, m.id)))).filter(
    (l): l is Itinerary => l !== null
  );
  return {
    exportedAt: now.toISOString(),
    account: {
      email: doc.email ?? identity.email,
      providers: doc.providers ?? [],
      createdAt: doc.createdAt ?? null,
      lastLoginAt: doc.lastLoginAt ?? null,
    },
    lists,
    lead: identity.email ? await getLeadByEmail(identity.email) : null,
  };
}

/**
 * Delete everything we store for the account: every saved list, the account record and the email
 * lead. Idempotent, so a failed attempt can simply be repeated. The caller deletes the sign-in
 * identity AFTER this succeeds: the other order could leave data behind with no way left to ask for
 * its deletion.
 *
 * Usage counters are keyed by a one-way hash and expire after 48 hours; deleting the lead does not
 * reset anyone's daily quota.
 */
export async function deleteAccountData(
  identity: Pick<AuthIdentity, "uid" | "email">
): Promise<void> {
  const ref = userRef(identity.uid);
  const snap = await ref.get();
  const lists = ((snap.exists ? (snap.data() as Partial<UserDoc>).lists : []) ?? []) as ListMeta[];
  for (const meta of lists) {
    await listRef(identity.uid, meta.id).delete();
  }
  await ref.delete();
  if (identity.email) await deleteLeadByEmail(identity.email);
}
