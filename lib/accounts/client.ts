/**
 * The browser's calls to the account routes (saved lists, account deletion). Client only.
 * None of these throw: a failure is a value the page can show, and `unauthenticated` tells the page
 * the session is gone (expired, cancelled on another device) so it can sign the person out of the UI.
 */
import { MAX_CLAIM_IDS } from "./limits";
import type { ClaimResult, ListMeta } from "./types";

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

/** Add lists to the account by id, in requests the server accepts, and merge the answers. */
export async function claimLists(ids: string[]): Promise<Result<{ result: ClaimResult }>> {
  const unique = [...new Set(ids)];
  const merged = emptyClaim();
  for (let i = 0; i < unique.length; i += MAX_CLAIM_IDS) {
    const r = await request<ClaimResult>("/api/account/lists", json({ ids: unique.slice(i, i + MAX_CLAIM_IDS) }));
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

export async function deleteAccount(confirm: string): Promise<Result<object>> {
  const r = await request<unknown>("/api/account", { ...json({ confirm }), method: "DELETE" });
  return r.ok ? { ok: true } : r;
}
