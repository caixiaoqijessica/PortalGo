"use client";

import { useState } from "react";
import { claimLists } from "@/lib/accounts/client";
import type { ListMeta } from "@/lib/accounts/types";
import { listLocalItineraryIds, readSharedFrom } from "@/lib/itinerary-store";
import { trackEvent } from "@/lib/analytics";

const DISMISSED_KEY = "portalgo_claim_dismissed";

function readDismissed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Lists in this browser that are not in the account yet and were not turned down before. */
export function unclaimedLocalIds(saved: ListMeta[]): string[] {
  const have = new Set(saved.map((l) => l.id));
  const dismissed = new Set(readDismissed());
  return listLocalItineraryIds().filter((id) => !have.has(id) && !dismissed.has(id));
}

/**
 * "We found lists in this browser. Add them to your account?" Asked rather than done silently: on a
 * shared computer the lists in the browser may not be this person's. Only ids are sent; the server
 * copies the content from its own store and only for lists that still exist there.
 */
export function ClaimLists({
  ids,
  onDone,
  onUnauthenticated,
}: {
  ids: string[];
  onDone: () => void;
  onUnauthenticated: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (ids.length === 0) return null;

  async function add() {
    setBusy(true);
    setMessage(null);
    // A list opened from someone's share link is added through that link: it lasts as long as it is
    // shared, while the list's own server copy expires after 30 days.
    const sharedFrom = readSharedFrom();
    const viaShare = ids.filter((id) => sharedFrom[id]);
    const r = await claimLists(
      ids.filter((id) => !sharedFrom[id]),
      viaShare.map((id) => sharedFrom[id])
    );
    setBusy(false);
    if (!r.ok) {
      if (r.unauthenticated) return onUnauthenticated();
      return setMessage(r.message);
    }
    const { saved, rejectedFull, notFound } = r.result;
    trackEvent("lists_claimed", { count: saved.length, expired_count: notFound.length, shared_count: viaShare.length });
    // Lists that could not be added (expired, no longer shared, or no room) are remembered as handled,
    // so this banner does not come back for them every visit. Share ids are turned back into list ids.
    const listIdOfShare = new Map(viaShare.map((id) => [sharedFrom[id], id]));
    remember([...notFound.map((id) => listIdOfShare.get(id) ?? id), ...rejectedFull]);
    const parts = [`Added ${saved.length} list${saved.length === 1 ? "" : "s"}.`];
    if (notFound.length) parts.push(`${notFound.length} had expired or are no longer shared, so they couldn't be added.`);
    if (rejectedFull.length) parts.push(`${rejectedFull.length} didn't fit: an account holds up to 100 lists.`);
    setMessage(parts.join(" "));
    onDone();
  }

  function remember(more: string[]) {
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify([...new Set([...readDismissed(), ...more])]));
    } catch {
      // Storage blocked: the banner may reappear.
    }
  }

  return (
    <div className="rounded-2xl border border-violet-200 bg-white/70 p-4 space-y-3" role="region" aria-label="Lists in this browser">
      <p className="text-sm text-violet-900">
        You have <strong>{ids.length}</strong> list{ids.length === 1 ? "" : "s"} saved in this browser. Add {ids.length === 1 ? "it" : "them"} to your account so {ids.length === 1 ? "it follows" : "they follow"} you across devices?
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={add} disabled={busy} className="btn-primary rounded-full px-5 py-2 text-sm disabled:opacity-60">
          {busy ? "Adding…" : "Add to my account"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            remember(ids);
            onDone();
          }}
          className="btn-secondary rounded-full px-5 py-2 text-sm"
        >
          Not now
        </button>
      </div>
      {message && (
        <p className="text-sm text-violet-800" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
