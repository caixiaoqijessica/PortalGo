"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookmarkCheck, BookmarkPlus } from "lucide-react";
import { useDemoMode } from "@/hooks/useDemoMode";
import { isVerifiedAccount, refreshSession, useSession } from "@/hooks/useSession";
import { claimLists, fetchMyLists } from "@/lib/accounts/client";
import { sharePath } from "@/lib/accounts/limits";
import { trackEvent } from "@/lib/analytics";

type State = "checking" | "unsaved" | "saving" | "saved" | "full" | "expired" | "error";

/**
 * On a list page: for a signed-in person, save this list to their account (or show that it is);
 * for a visitor, a quiet invitation to sign in. Nothing at all while accounts are off or for sample data.
 * With `shareId` (opened from someone's share link), the list is saved through that link, which works
 * for as long as it is shared, and the visitor comes back to the same link after signing in.
 */
export function SaveListButton({
  itineraryId,
  isDemo,
  shareId,
}: {
  itineraryId: string;
  isDemo: boolean;
  shareId?: string;
}) {
  const session = useSession();
  const demoMode = useDemoMode();
  const verified = isVerifiedAccount(session);
  const [state, setState] = useState<State>("checking");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    void (async () => {
      const r = await fetchMyLists();
      if (cancelled) return;
      if (!r.ok) {
        if (r.unauthenticated) void refreshSession();
        return setState("error");
      }
      setState(r.lists.some((l) => l.id === itineraryId) ? "saved" : "unsaved");
    })();
    return () => {
      cancelled = true;
    };
  }, [verified, itineraryId]);

  // Sample lists are not saved on a real site; the demo server is the exception (see lib/accounts/store.ts).
  if (isDemo && !demoMode) return null;
  if (session.status === "loading") return null;
  if (session.status === "anonymous") {
    if (!session.enabled) return null;
    const back = shareId ? sharePath(shareId) : `/places/${itineraryId}`;
    return (
      <p className="text-center text-sm text-violet-600">
        <Link href={`/signin?next=${encodeURIComponent(back)}`} className="underline">
          Sign in
        </Link>{" "}
        {shareId ? "to save this list to your account." : "to keep this list across devices."}
      </p>
    );
  }
  if (!verified) {
    return <p className="text-center text-sm text-amber-700">Verify your email to save lists to your account.</p>;
  }

  async function save() {
    setState("saving");
    setError(null);
    const r = shareId ? await claimLists([], [shareId]) : await claimLists([itineraryId]);
    if (!r.ok) {
      if (r.unauthenticated) void refreshSession();
      setError(r.message);
      return setState("error");
    }
    if (r.result.saved.length || r.result.alreadySaved.length) {
      trackEvent(shareId ? "shared_list_saved" : "list_saved", { source: "button" });
      return setState("saved");
    }
    setState(r.result.rejectedFull.length ? "full" : "expired");
  }

  if (state === "saved") {
    return (
      <p className="flex items-center justify-center gap-2 text-sm font-semibold text-emerald-700" role="status">
        <BookmarkCheck className="h-4 w-4" aria-hidden /> Saved to your account ·{" "}
        <Link href="/account" className="underline">My lists</Link>
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={save}
        disabled={state === "checking" || state === "saving"}
        className="btn-secondary flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-60"
      >
        <BookmarkPlus className="h-4 w-4" aria-hidden />
        {state === "saving" ? "Saving…" : "Save to my account"}
      </button>
      {state === "full" && (
        <p className="text-sm text-amber-700" role="status">
          Your account is full (100 lists). Remove one from <Link href="/account" className="underline">My lists</Link> to make room.
        </p>
      )}
      {state === "expired" && (
        <p className="text-sm text-amber-700" role="status">
          {shareId
            ? "This list is no longer shared, so it can't be saved. Ask the person who shared it to share it again."
            : "This list has expired on our servers, so it can no longer be saved. Make a new one from the video link."}
        </p>
      )}
      {state === "error" && (
        <p className="text-sm text-rose-600" role="alert">
          {error ?? "We couldn't check your saved lists. Please try again."}
        </p>
      )}
    </div>
  );
}
