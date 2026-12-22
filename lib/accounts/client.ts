/**
 * The browser's calls to the account routes (saved lists, account deletion). Client only.
 * None of these throw: a failure is a value the page can show, and `unauthenticated` tells the page
 * the session is gone (expired, cancelled on another device) so it can sign the person out of the UI.
 */
import { MAX_CLAIM_IDS } from "./limits";
import type { ClaimResult, ListMeta, ProfileSettings, ShareState } from "./types";

export type Failure = { ok: false; status: number; message: string; unauthenticated: boolean };
export type Result<T> = ({ ok: true } & T) | Failure;

const NETWORK_MESSAGE = "We couldn't reach PortalGo. Check your connection and try again.";

async function request<T>(url: string, init?: RequestInit): Promise<Result<{ data: T }>> {
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", ...init });
  } catch {
    return { ok: false, status: 0, message: NETWORK_MESSAGE, unauthenticated: false };
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON: use the status alone.
  }
  if (response.ok) return { ok: true, data: data as T };
  const message = (data as { error?: string } | null)?.error ?? "Something went wrong. Please try again.";
  return { ok: false, status: response.status, message, unauthenticated: response.status === 401 };
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export async function fetchMyLists(): Promise<Result<{ lists: ListMeta[] }>> {
  const r = await request<{ lists: ListMeta[] }>("/api/account/lists");
  return r.ok ? { ok: true, lists: r.data.lists } : r;
}

const emptyClaim = (): ClaimResult => ({ saved: [], alreadySaved: [], rejectedFull: [], notFound: [] });

/**
 * Add lists to the account, by list id and by share id (a list someone shared), in requests the
 * server accepts, and merge the answers.
 */
export async function claimLists(ids: string[], shareIds: string[] = []): Promise<Result<{ result: ClaimResult }>> {
  const all = [
    ...[...new Set(ids)].map((id) => ({ kind: "ids" as const, id })),
    ...[...new Set(shareIds)].map((id) => ({ kind: "shareIds" as const, id })),
  ];
  const merged = emptyClaim();
  for (let i = 0; i < all.length; i += MAX_CLAIM_IDS) {
    const chunk = all.slice(i, i + MAX_CLAIM_IDS);
    const body = {
      ids: chunk.filter((c) => c.kind === "ids").map((c) => c.id),
      shareIds: chunk.filter((c) => c.kind === "shareIds").map((c) => c.id),
    };
    const r = await request<ClaimResult>("/api/account/lists", json(body));
    if (!r.ok) return r;
    merged.saved.push(...r.data.saved);
    merged.alreadySaved.push(...r.data.alreadySaved);
    merged.rejectedFull.push(...r.data.rejectedFull);
    merged.notFound.push(...r.data.notFound);
  }
  return { ok: true, result: merged };
}

export async function removeList(id: string): Promise<Result<object>> {
  const r = await request<unknown>(`/api/account/lists/${encodeURIComponent(id)}`, { method: "DELETE" });
  return r.ok ? { ok: true } : r;
}

export type ShareInfo = ShareState & { path: string };

const shareUrl = (listId: string) => `/api/account/lists/${encodeURIComponent(listId)}/share`;

/** Share a list by link (or get its existing link). */
export async function shareList(listId: string, showName: boolean): Promise<Result<{ share: ShareInfo }>> {
  const r = await request<ShareInfo>(shareUrl(listId), json({ showName }));
  return r.ok ? { ok: true, share: r.data } : r;
}

/** Show or hide the owner's name on a shared list's link. */
export async function setShareShowName(listId: string, showName: boolean): Promise<Result<{ share: ShareInfo }>> {
  const r = await request<ShareInfo>(shareUrl(listId), { ...json({ showName }), method: "PATCH" });
  return r.ok ? { ok: true, share: r.data } : r;
}

/** Stop sharing: the link stops working at once. */
export async function stopSharingList(listId: string): Promise<Result<object>> {
  const r = await request<unknown>(shareUrl(listId), { method: "DELETE" });
  return r.ok ? { ok: true } : r;
}

export type AccountSummary = {
  email: string | null;
  emailVerified: boolean;
  provider: string;
  listCount: number | null;
  displayName: string | null;
  /** null when it couldn't be read right now. */
  profile: ProfileSettings | null;
};

export async function fetchAccount(): Promise<Result<{ account: AccountSummary }>> {
  const r = await request<AccountSummary>("/api/account");
  return r.ok ? { ok: true, account: r.data } : r;
}

/** Set (or, with null, clear) the name shown on shared lists where the owner turns it on. */
export async function saveDisplayName(displayName: string | null): Promise<Result<{ displayName: string | null }>> {
  const r = await request<{ displayName: string | null }>("/api/account", { ...json({ displayName }), method: "PATCH" });
  return r.ok ? { ok: true, displayName: r.data.displayName } : r;
}

export type ProfileChange = Partial<{ displayName: string | null; handle: string | null; bio: string | null; public: boolean }>;
export type SavedProfile = ProfileSettings & { displayName: string | null; path: string | null };

/** Change any profile fields in one step. A failure's `code` says which field was refused. */
export async function saveProfile(change: ProfileChange): Promise<Result<{ profile: SavedProfile }> & { code?: string }> {
  let response: Response;
  try {
    response = await fetch("/api/account/profile", { cache: "no-store", ...json(change), method: "PATCH" });
  } catch {
    return { ok: false, status: 0, message: NETWORK_MESSAGE, unauthenticated: false };
  }
  const data = (await response.json().catch(() => null)) as (SavedProfile & { error?: string; code?: string }) | null;
  if (response.ok && data) return { ok: true, profile: data };
  return {
    ok: false,
    status: response.status,
    message: data?.error ?? "Something went wrong. Please try again.",
    unauthenticated: response.status === 401,
    code: data?.code,
  };
}

/** Show a list on the public profile (sharing it by link if it isn't yet), or take it off. */
export async function setListOnProfile(
  listId: string,
  onProfile: boolean
): Promise<Result<{ onProfile: boolean; shareId: string | null }>> {
  const r = await request<{ onProfile: boolean; shareId: string | null }>(
    `/api/account/lists/${encodeURIComponent(listId)}/profile`,
    { ...json({ onProfile }), method: "PUT" }
  );
  return r.ok ? { ok: true, onProfile: r.data.onProfile, shareId: r.data.shareId } : r;
}

export async function deleteAccount(confirm: string): Promise<Result<object>> {
  const r = await request<unknown>("/api/account", { ...json({ confirm }), method: "DELETE" });
  return r.ok ? { ok: true } : r;
}
