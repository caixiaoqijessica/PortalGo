"use client";

import { useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Share2 } from "lucide-react";
import { sharePath } from "@/lib/accounts/limits";
import { trackEvent } from "@/lib/analytics";
import { absoluteUrl, listLinkExpiry } from "@/lib/share/links";
import { resolvePlacesPageTitle } from "@/lib/places-list-title";
import { useDemoMode } from "@/hooks/useDemoMode";
import { isVerifiedAccount, useSession } from "@/hooks/useSession";
import type { Itinerary } from "@/lib/types";
import { ShareDialog, type ShareTarget } from "./ShareDialog";

/**
 * "Share" on a list page. What it shares depends on who is looking:
 *  - opened from a share link: that same link;
 *  - a signed-in, verified owner: a lasting link from their account (sample lists excepted);
 *  - everyone else: the list's own link, which works for 30 days.
 */
export function ShareButton({
  itinerary,
  shareId,
  onCopied,
}: {
  itinerary: Itinerary;
  shareId?: string;
  onCopied: (message: string) => void;
}) {
  const session = useSession();
  const demoMode = useDemoMode();
  const [target, setTarget] = useState<ShareTarget | null>(null);

  function open() {
    const title = resolvePlacesPageTitle(itinerary);
    const sample = Boolean(itinerary.isDemo) && !demoMode;
    let next: ShareTarget;
    if (shareId) {
      next = { kind: "forward", url: absoluteUrl(sharePath(shareId)), title };
    } else if (isVerifiedAccount(session) && !sample) {
      next = { kind: "account", listId: itinerary.id, title };
    } else {
      const signedIn = session.status === "signed-in";
      const accountsOn = session.status === "anonymous" && session.enabled;
      next = {
        kind: "plain",
        url: absoluteUrl(`/places/${encodeURIComponent(itinerary.id)}`),
        title,
        expiresAt: listLinkExpiry(itinerary.createdAt),
        signInHref: accountsOn && !sample ? `/signin?next=${encodeURIComponent(`/places/${itinerary.id}`)}` : null,
        note: sample
          ? "This is sample data, so it can't be shared from an account."
          : signedIn
            ? "Verify your email to share a link that keeps working until you turn it off."
            : null,
      };
    }
    trackEvent("share_opened", { kind: next.kind });
    setTarget(next);
  }

  return (
    <>
      <button
        type="button"
        onClick={open}
        disabled={session.status === "loading"}
        className="btn-secondary flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-60"
      >
        <Share2 className="h-4 w-4" aria-hidden />
        Share
      </button>
      <AnimatePresence>
        {target && (
          <ShareDialog key="share" target={target} onClose={() => setTarget(null)} onCopied={onCopied} />
        )}
      </AnimatePresence>
    </>
  );
}
