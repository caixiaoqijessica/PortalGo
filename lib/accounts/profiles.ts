/**
 * Server only. Public profiles: `/u/{handle}` shows the name a person chose, a short bio, the month
 * they joined, and the shared lists they picked. Off until they turn it on.
 *
 *  - A handle is claimed in `handles/{handle}` inside the same transaction that sets it, so two
 *    people can never hold the same one. A claim counts only while its account's `profile.handle`
 *    still names it (the same rule as share links), so a leftover record never blocks anyone and never
 *    opens a profile. Renaming frees the old handle at once.
 *  - A profile lists only lists that are shared by link AND marked `onProfile`, and only while their
 *    share record still exists. Stopping a share takes the list off the profile with it.
 *  - Turning the profile off keeps the handle, so turning it back on gives the same link.
 *  - Never returns the owner's uid or email.
 *
 * Every write takes the owner's uid from the verified session, never from the client.
 */
import { getFirestoreDb } from "../firebase-admin";
import { isItineraryId } from "../cache/result-store";
import { checkDisplayName } from "./display-name";
import { isShareId } from "./limits";
import { MAX_PROFILE_LISTS, checkBio, checkHandle, isHandle } from "./profile-rules";
import { handleRef, isUid, listsOf, shareRef, userRef, type HandleDoc, type ShareDoc, type UserDoc } from "./refs";
import { createShare } from "./shares";
import type { ListMeta, ProfileSettings, PublicProfile } from "./types";

export type { ProfileSettings, PublicProfile };

/** The settings as stored, re-checked: anything that no longer passes the rules reads as unset. */
function settingsOf(doc: Partial<UserDoc> | undefined): ProfileSettings {
  const stored = doc?.profile;
  const raw = stored?.handle;
  const handle = isHandle(raw) ? raw : null;
  const bio = checkBio(stored?.bio ?? null);
  return { handle, bio: bio.ok ? bio.value : null, public: stored?.public === true && handle !== null };
}

/** The raw stored handle, for clean-up: it may predate today's rules. */
function storedHandle(doc: Partial<UserDoc> | undefined): string | null {
  const handle = doc?.profile?.handle;
  return typeof handle === "string" && handle ? handle : null;
}

function nameOf(doc: Partial<UserDoc> | undefined): string | null {
  const name = checkDisplayName(doc?.displayName ?? "");
  return name.ok ? name.value : null;
}

const listedCount = (lists: ListMeta[]) => lists.filter((l) => l.onProfile === true && isShareId(l.shareId)).length;

export async function getProfileSettings(uid: string): Promise<ProfileSettings> {
  const snap = await userRef(uid).get();
  return settingsOf(snap.data() as Partial<UserDoc> | undefined);
}

export type ProfilePatch = { displayName?: unknown; handle?: unknown; bio?: unknown; public?: unknown };

export type ProfileErrorCode =
  | "BAD_REQUEST"
  | "INVALID_NAME"
  | "INVALID_HANDLE"
  | "INVALID_BIO"
  | "HANDLE_TAKEN"
  | "NEEDS_HANDLE";

export type ProfileOutcome =
  | {
      ok: true;
      profile: ProfileSettings;
      displayName: string | null;
      /** The profile went from off to on with this change. */
      published: boolean;
    }
  | { ok: false; code: ProfileErrorCode; message: string };

const fail = (code: ProfileErrorCode, message: string): ProfileOutcome => ({ ok: false, code, message });

/**
 * Change any of: the display name, the handle, the bio, whether the profile is public. One
 * transaction, so a handle is claimed and set together, and the old one released in the same step.
 * `null` (or "") clears the name, the bio or the handle; clearing the handle also turns the profile off.
 */
export async function updateProfile(uid: string, patch: ProfilePatch, now: Date = new Date()): Promise<ProfileOutcome> {
  const has = (key: keyof ProfilePatch) => Object.prototype.hasOwnProperty.call(patch, key);
  if (!has("displayName") && !has("handle") && !has("bio") && !has("public")) {
    return fail("BAD_REQUEST", "Send at least one of displayName, handle, bio or public.");
  }

  // Every field is checked before anything is read or written.
  let displayName: string | null | undefined;
  if (has("displayName")) {
    if (patch.displayName === null || patch.displayName === "") displayName = null;
    else {
      const check = checkDisplayName(patch.displayName);
      if (!check.ok) return fail("INVALID_NAME", check.message);
      displayName = check.value;
    }
  }
  let handle: string | null | undefined;
  if (has("handle")) {
    if (patch.handle === null || patch.handle === "") handle = null;
    else {
      const check = checkHandle(patch.handle);
      if (!check.ok) return fail("INVALID_HANDLE", check.message);
      handle = check.value;
    }
  }
  let bio: string | null | undefined;
  if (has("bio")) {
    const check = checkBio(patch.bio);
    if (!check.ok) return fail("INVALID_BIO", check.message);
    bio = check.value;
  }
  let makePublic: boolean | undefined;
  if (has("public")) {
    if (typeof patch.public !== "boolean") return fail("BAD_REQUEST", "Send public: true or false.");
    makePublic = patch.public;
  }

  const owner = userRef(uid);
  return getFirestoreDb().runTransaction(async (tx): Promise<ProfileOutcome> => {
    // Firestore wants every read before the first write.
    const [snap] = await tx.getAll(owner);
    const doc = snap.data() as Partial<UserDoc> | undefined;
    const current = settingsOf(doc);
    const previous = storedHandle(doc);
    const nextHandle = handle === undefined ? current.handle : handle;

    if (makePublic === true && !nextHandle) {
      return fail("NEEDS_HANDLE", "Choose a handle first: it's the address of your profile.");
    }

    const claiming = nextHandle !== null && nextHandle !== previous ? nextHandle : null;
    if (claiming) {
      const [claim] = await tx.getAll(handleRef(claiming));
      const holder = (claim.data() as Partial<HandleDoc> | undefined)?.uid;
      if (claim.exists && holder !== uid && isUid(holder)) {
        const [holderSnap] = await tx.getAll(userRef(holder));
        if (storedHandle(holderSnap.data() as Partial<UserDoc> | undefined) === claiming) {
          return fail("HANDLE_TAKEN", "That handle is taken. Please choose another.");
        }
      }
    }
    let releasing = false;
    if (previous && previous !== nextHandle) {
      const [old] = await tx.getAll(handleRef(previous));
      releasing = old.exists && (old.data() as Partial<HandleDoc>).uid === uid;
    }

    const profile: ProfileSettings = {
      handle: nextHandle,
      bio: bio === undefined ? current.bio : bio,
      public: (makePublic ?? current.public) && nextHandle !== null,
    };
    if (claiming) tx.set(handleRef(claiming), { uid, createdAt: now.toISOString() } satisfies HandleDoc);
    if (releasing && previous) tx.delete(handleRef(previous));
    tx.set(owner, { profile, ...(displayName === undefined ? {} : { displayName }) }, { merge: true });

    return {
      ok: true,
      profile,
      displayName: displayName === undefined ? nameOf(doc) : displayName,
      published: profile.public && !current.public,
    };
  });
}

export type ProfileListOutcome =
  | { ok: true; onProfile: boolean; shareId: string | null; createdShare: boolean }
  | { ok: false; reason: "not_found" | "full" };

/**
 * Show one of the account's lists on the profile, or take it off. Showing a list that isn't shared
 * yet shares it first (a profile can only point at share links); taking it off keeps its link.
 */
export async function setListOnProfile(
  uid: string,
  listId: string,
  onProfile: boolean,
  now: Date = new Date()
): Promise<ProfileListOutcome> {
  if (!isItineraryId(listId)) return { ok: false, reason: "not_found" };
  const owner = userRef(uid);

  let createdShare = false;
  let shareId: string | null = null;
  if (onProfile) {
    // The limit is checked before sharing, so a full profile never makes a link as a side effect.
    const lists = listsOf((await owner.get()).data());
    const meta = lists.find((l) => l.id === listId);
    if (!meta) return { ok: false, reason: "not_found" };
    if (meta.onProfile !== true && listedCount(lists) >= MAX_PROFILE_LISTS) return { ok: false, reason: "full" };
    const shared = await createShare(uid, listId, {}, now);
    if (!shared.ok) return { ok: false, reason: "not_found" };
    createdShare = shared.created;
    shareId = shared.share.shareId;
  }

  return getFirestoreDb().runTransaction(async (tx): Promise<ProfileListOutcome> => {
    const [snap] = await tx.getAll(owner);
    const lists = listsOf(snap.data());
    const index = lists.findIndex((l) => l.id === listId);
    if (index < 0) return { ok: false, reason: "not_found" };
    const meta = lists[index];
    if (onProfile) {
      // Sharing was stopped in between: nothing to point at. Trying again shares it anew.
      if (meta.shareId !== shareId) return { ok: false, reason: "not_found" };
      if (meta.onProfile !== true && listedCount(lists) >= MAX_PROFILE_LISTS) return { ok: false, reason: "full" };
    }
    const entry: ListMeta = { ...meta };
    if (onProfile) entry.onProfile = true;
    else delete entry.onProfile;
    const next = [...lists];
    next[index] = entry;
    tx.set(owner, { lists: next }, { merge: true });
    return { ok: true, onProfile, shareId: meta.shareId ?? null, createdShare };
  });
}

function monthOf(iso: unknown): string | null {
  return typeof iso === "string" && /^\d{4}-\d{2}/.test(iso) ? iso.slice(0, 7) : null;
}

/**
 * What a profile link shows, or null for every kind of "no": unknown handle, profile off, handle
 * renamed or released, account deleted. Lists appear only while their share link works.
 */
export async function getPublicProfile(handle: string): Promise<PublicProfile | null> {
  if (!isHandle(handle)) return null;
  const claim = await handleRef(handle).get();
  const uid = (claim.data() as Partial<HandleDoc> | undefined)?.uid;
  if (!claim.exists || !isUid(uid)) return null;

  const snap = await userRef(uid).get();
  if (!snap.exists) return null;
  const doc = snap.data() as Partial<UserDoc>;
  const settings = settingsOf(doc);
  if (!settings.public || settings.handle !== handle) return null;

  const picked = listsOf(doc)
    .filter((l): l is ListMeta & { shareId: string } => l.onProfile === true && isShareId(l.shareId) && isItineraryId(l.id))
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0))
    .slice(0, MAX_PROFILE_LISTS);
  const records = await Promise.all(picked.map((l) => shareRef(l.shareId).get()));
  const lists = picked
    .filter((l, i) => {
      const record = records[i].data() as Partial<ShareDoc> | undefined;
      return records[i].exists && record?.ownerUid === uid && record.listId === l.id;
    })
    .map((l) => ({
      shareId: l.shareId,
      title: String(l.title ?? "").slice(0, 200),
      destination: String(l.destination ?? "").slice(0, 100),
      placeCount: Number.isFinite(l.placeCount) ? l.placeCount : 0,
    }));

  return { handle, name: nameOf(doc), bio: settings.bio, since: monthOf(doc.createdAt), lists };
}

/**
 * Release the account's handle (account deletion). Only a record that belongs to this account is
 * deleted; nothing else about the profile lives outside the account's own record.
 */
export async function releaseHandle(uid: string): Promise<void> {
  const handle = storedHandle((await userRef(uid).get()).data() as Partial<UserDoc> | undefined);
  if (!handle) return;
  let ref;
  try {
    ref = handleRef(handle);
  } catch {
    return; // not a path we could have written
  }
  const claim = await ref.get();
  if (claim.exists && (claim.data() as Partial<HandleDoc>).uid === uid) await ref.delete();
}
