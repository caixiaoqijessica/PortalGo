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
 *
 * Share links (`shares/{shareId}`) live in ./shares.ts; removing a list or the account ends its link.
 * Public profiles (`users/{uid}.profile`, `handles/{handle}`) live in ./profiles.ts; deleting the
 * account releases the handle.
 */
import { deleteLeadByEmail, getFirestoreDb, getLeadByEmail } from "../firebase-admin";
import { getItineraryById, isItineraryId } from "../cache/result-store";
import { isDemoMode } from "../demo/mode";
import type { SavedPlan } from "../plan-store";
import type { Itinerary } from "../types";
import type { AuthIdentity } from "../auth/server";
import { MAX_CLAIM_IDS, MAX_SAVED_LISTS, isShareId } from "./limits";
import { listRef, listsOf, shareRef, userRef, type ShareDoc, type UserDoc } from "./refs";
import { deleteShareRecord, getSharedList } from "./shares";
import { getPlan } from "./plans";
import { getProfileSettings, releaseHandle } from "./profiles";
import { deleteAccountTrips, exportAccountTrips } from "../trips/store";
import type { TripDetail } from "../trips/types";
import type { ClaimResult, ListMeta, ProfileSettings, SaveResult } from "./types";

export { MAX_CLAIM_IDS, MAX_SAVED_LISTS };
export type { ClaimResult, ListMeta, SaveResult };

function metaOf(itinerary: Itinerary, now: Date, fromShare: boolean): ListMeta {
  return {
    id: itinerary.id,
    title: String(itinerary.title ?? "").slice(0, 200),
    destination: String(itinerary.destination ?? "").slice(0, 100),
    placeCount: itinerary.places?.length ?? 0,
    savedAt: now.toISOString(),
    ...(fromShare ? { from: "shared" as const } : {}),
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

/**
 * Save copies of these lists to the account, in one transaction. Idempotent per list id.
 * `fromShares` names the lists that came from someone else's share link (labelled "Shared with you");
 * `plans` holds the day plans those links showed, which are copied along.
 */
export async function saveListsForUser(
  identity: Pick<AuthIdentity, "uid" | "email" | "provider">,
  itineraries: Itinerary[],
  now: Date = new Date(),
  options: { fromShares?: ReadonlySet<string>; plans?: ReadonlyMap<string, SavedPlan> } = {}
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
      const plan = options.plans?.get(itinerary.id);
      const meta = metaOf(itinerary, now, options.fromShares?.has(itinerary.id) === true);
      lists.push(plan ? { ...meta, hasPlan: true } : meta);
      have.add(itinerary.id);
      tx.set(listRef(identity.uid, itinerary.id), {
        payload: toStorable(itinerary),
        savedAt: iso,
        ...(plan ? { plan: JSON.stringify(plan) } : {}),
      });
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
 * Copy lists into the account: by list id (lists this browser made, while their 30-day server copy
 * exists) and by share id (lists someone shared, for as long as they share them). Content always
 * comes from the server's own store, never from the client. At most MAX_CLAIM_IDS ids in all.
 */
export async function claimLists(
  identity: Pick<AuthIdentity, "uid" | "email" | "provider">,
  ids: string[],
  now: Date = new Date(),
  shareIds: string[] = []
): Promise<ClaimResult> {
  const uniqueIds = [...new Set(ids)].slice(0, MAX_CLAIM_IDS);
  const uniqueShares = [...new Set(shareIds)].slice(0, MAX_CLAIM_IDS - uniqueIds.length);
  const found: Itinerary[] = [];
  const notFound: string[] = [];
  const fromShares = new Set<string>();
  const plans = new Map<string, SavedPlan>();

  // Sample data is never saved on a real deployment: it is not the person's, and it is labelled as a
  // sample. In demo mode EVERYTHING is sample data (and lives in memory), so saving it is what lets
  // the demo show accounts at all.
  const keep = (itinerary: Itinerary | null): itinerary is Itinerary =>
    itinerary !== null && (!itinerary.isDemo || isDemoMode());

  const byId = await Promise.all(
    uniqueIds.map(async (id) => (isItineraryId(id) ? getItineraryById(id) : null))
  );
  byId.forEach((itinerary, i) => {
    if (keep(itinerary)) found.push(itinerary);
    else notFound.push(uniqueIds[i]);
  });

  // getSharedList checks the id's format itself before any lookup.
  const byShare = await Promise.all(uniqueShares.map((shareId) => getSharedList(shareId)));
  byShare.forEach((shared, i) => {
    const itinerary = shared?.itinerary ?? null;
    if (!keep(itinerary)) return void notFound.push(uniqueShares[i]);
    if (!found.some((f) => f.id === itinerary.id)) {
      found.push(itinerary);
      fromShares.add(itinerary.id);
      if (shared?.plan) plans.set(itinerary.id, shared.plan);
    }
  });

  const result = await saveListsForUser(identity, found, now, { fromShares, plans });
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

/** Remove one saved list, and end its share link. Returns false when the account had no such list. */
export async function deleteSavedList(uid: string, listId: string): Promise<boolean> {
  if (!isItineraryId(listId)) return false;
  const ref = userRef(uid);
  const snap = await ref.get();
  const meta = listsOf(snap.data()).find((l) => l.id === listId);
  if (!meta) return false;

  // Link first, content second, index last: if a later step fails, the index points at nothing
  // (harmless and retryable), rather than leaving a live link, or content that no index can reach
  // and account deletion would never find.
  await deleteShareRecord(uid, meta.shareId);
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
  account: {
    email: string | null;
    providers: string[];
    createdAt: string | null;
    lastLoginAt: string | null;
    displayName: string | null;
  };
  lists: Itinerary[];
  /** The day plans kept with those lists. */
  plans: Array<{ listId: string; plan: SavedPlan }>;
  /** The public profile's settings. */
  profile: ProfileSettings;
  /** The lists this person shares by link, whether each link shows their name and day plan, and whether it is on their profile. */
  shares: Array<{ shareId: string; listId: string; showName: boolean; showPlan: boolean; onProfile: boolean; createdAt: string | null }>;
  /** The email-lead record kept for this address (source, counts), if any. */
  lead: Record<string, unknown> | null;
  /** Every trip this person is a member of, with its videos, places and their own ratings. */
  trips: TripDetail[];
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
  const plans = (
    await Promise.all(
      metas.map(async (m) => {
        const found = await getPlan(identity.uid, m.id);
        return found.ok && found.plan ? [{ listId: m.id, plan: found.plan }] : [];
      })
    )
  ).flat();
  const shares = await Promise.all(
    metas
      .filter((m): m is ListMeta & { shareId: string } => isShareId(m.shareId))
      .map(async (m) => {
        const snap = await shareRef(m.shareId).get();
        const share = snap.data() as Partial<ShareDoc> | undefined;
        return {
          shareId: m.shareId,
          listId: m.id,
          showName: share?.showName === true,
          showPlan: share?.showPlan === true,
          onProfile: m.onProfile === true,
          createdAt: typeof share?.createdAt === "string" ? share.createdAt : null,
        };
      })
  );
  const profile = await getProfileSettings(identity.uid);
  return {
    exportedAt: now.toISOString(),
    account: {
      email: doc.email ?? identity.email,
      providers: doc.providers ?? [],
      createdAt: doc.createdAt ?? null,
      lastLoginAt: doc.lastLoginAt ?? null,
      displayName: typeof doc.displayName === "string" && doc.displayName ? doc.displayName : null,
    },
    lists,
    plans,
    profile,
    shares,
    lead: identity.email ? await getLeadByEmail(identity.email) : null,
    trips: await exportAccountTrips(identity.uid),
  };
}

/**
 * Delete everything we store for the account: the profile handle, every share link, every saved list,
 * the account record (with its display name and profile), the email lead, and its trips (the ones it
 * owns, its place in other people's). What others can open goes first (profile, then links), so
 * none of it outlives a failed attempt.
 * Idempotent, so a failed attempt can simply be repeated. The caller deletes the sign-in
 * identity AFTER this succeeds: the other order could leave data behind with no way left to ask for
 * its deletion.
 *
 * Usage counters are keyed by a one-way hash and expire after 48 hours; deleting the lead does not
 * reset anyone's daily quota.
 */
export async function deleteAccountData(
  identity: Pick<AuthIdentity, "uid" | "email">
): Promise<void> {
  await releaseHandle(identity.uid);
  await deleteAccountTrips(identity.uid);
  const ref = userRef(identity.uid);
  const snap = await ref.get();
  const lists = listsOf(snap.data());
  for (const meta of lists) {
    await deleteShareRecord(identity.uid, meta.shareId);
  }
  for (const meta of lists) {
    await listRef(identity.uid, meta.id).delete();
  }
  await ref.delete();
  if (identity.email) await deleteLeadByEmail(identity.email);
}
