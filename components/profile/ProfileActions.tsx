"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Copy, Pencil, Share2 } from "lucide-react";
import { isVerifiedAccount, useSession } from "@/hooks/useSession";
import { fetchAccount } from "@/lib/accounts/client";
import { profilePath } from "@/lib/accounts/profile-rules";
import { trackEvent } from "@/lib/analytics";

/**
 * The buttons on a public profile: copy or send its link, and "Edit profile" when the person looking
 * is its owner (known by comparing handles, so the page itself never learns who owns it).
 */
const noSubscribe = () => () => undefined;

export function ProfileActions({ handle, name, listCount }: { handle: string; name: string; listCount: number }) {
  const session = useSession();
  const verified = isVerifiedAccount(session);
  const [myHandle, setMyHandle] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // false on the server and in the first browser render, so both render the same buttons.
  const canShare = useSyncExternalStore(noSubscribe, () => typeof navigator.share === "function", () => false);
  const counted = useRef(false);
  const own = verified && myHandle === handle;

  useEffect(() => {
    if (counted.current) return;
    counted.current = true;
    trackEvent("profile_viewed", { lists_count: listCount });
  }, [listCount]);

  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    void (async () => {
      const r = await fetchAccount();
      if (!cancelled && r.ok) setMyHandle(r.account.profile?.handle ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [verified]);

  const url = () => `${window.location.origin}${profilePath(handle)}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url());
      trackEvent("profile_link_copied", { method: "copy", own });
      setStatus("Link copied.");
    } catch {
      setStatus(`Copy this link: ${url()}`);
    }
  }

  async function nativeShare() {
    try {
      await navigator.share({ title: `${name} on PortalGo`, url: url() });
      trackEvent("profile_link_copied", { method: "native", own });
    } catch {
      // Cancelled, or the share sheet failed: Copy still works.
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void copy()}
          className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold"
        >
          <Copy className="h-4 w-4" aria-hidden /> Copy profile link
        </button>
        {canShare && (
          <button
            type="button"
            onClick={() => void nativeShare()}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold"
          >
            <Share2 className="h-4 w-4" aria-hidden /> Send
          </button>
        )}
        {own && (
          <Link
            href="/account/profile"
            className="btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold"
          >
            <Pencil className="h-4 w-4" aria-hidden /> Edit profile
          </Link>
        )}
      </div>
      <p className="min-h-5 break-all text-sm text-violet-700" role="status">
        {status}
      </p>
    </div>
  );
}
