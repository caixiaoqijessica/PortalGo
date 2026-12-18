"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence } from "framer-motion";
import { Download, Link2, Loader2, MapPin, Share2, Trash2 } from "lucide-react";
import { ClaimLists, unclaimedLocalIds } from "@/components/auth/ClaimLists";
import { ShareDialog, type ShareTarget } from "@/components/share/ShareDialog";
import { isVerifiedAccount, markSignedOut, refreshSession, useSession } from "@/hooks/useSession";
import { deleteAccount, fetchAccount, fetchMyLists, removeList, saveDisplayName } from "@/lib/accounts/client";
import { checkDisplayName, DISPLAY_NAME_MAX } from "@/lib/accounts/display-name";
import { DELETE_CONFIRMATION } from "@/lib/accounts/limits";
import type { ListMeta } from "@/lib/accounts/types";
import { signOutOnServer } from "@/lib/auth/session-client";
import { trackEvent } from "@/lib/analytics";

type Loaded = { status: "loading" } | { status: "ready"; lists: ListMeta[] } | { status: "error"; message: string };

export default function AccountPage() {
  const router = useRouter();
  const session = useSession();
  const verified = isVerifiedAccount(session);

  const [data, setData] = useState<Loaded>({ status: "loading" });
  const [claimIds, setClaimIds] = useState<string[]>([]);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  // undefined: not loaded yet; null: no name set.
  const [displayName, setDisplayName] = useState<string | null | undefined>(undefined);

  // The session is gone (expired, or cancelled on another device): drop the UI back to signed out.
  const sessionLost = useCallback(() => {
    void refreshSession();
  }, []);

  // Bumping this reloads the list (after a removal, or after lists were added from this browser).
  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    void (async () => {
      const r = await fetchMyLists();
      if (cancelled) return;
      if (!r.ok) {
        if (r.unauthenticated) return sessionLost();
        return setData({ status: "error", message: r.message });
      }
      setData({ status: "ready", lists: r.lists });
      setClaimIds(unclaimedLocalIds(r.lists));
    })();
    return () => {
      cancelled = true;
    };
  }, [verified, reloadKey, sessionLost]);

  // The name shown on shared lists (reloaded too, since the Share dialog can set it).
  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    void (async () => {
      const r = await fetchAccount();
      if (!cancelled && r.ok) setDisplayName(r.account.displayName);
    })();
    return () => {
      cancelled = true;
    };
  }, [verified, reloadKey]);

  // Visitors are sent to sign in and come straight back here afterwards.
  useEffect(() => {
    if (!deleted && session.status === "anonymous" && session.enabled) router.replace("/signin?next=%2Faccount");
  }, [session, deleted, router]);

  if (deleted) {
    return (
      <main className="flex-1 flex items-start justify-center px-4 py-16">
        <div className="max-w-md glass-card-strong rounded-3xl p-8 text-center space-y-3" role="status">
          <h1 className="text-2xl font-bold text-violet-950">Your account has been deleted</h1>
          <p className="text-sm text-violet-700">
            Your saved lists, your account record and your email address were removed from PortalGo, and every device was signed out.
          </p>
          <Link href="/" className="btn-primary inline-block rounded-full px-6 py-2.5">Back to PortalGo</Link>
        </div>
      </main>
    );
  }

  if (session.status === "loading" || (session.status === "anonymous" && session.enabled)) {
    return (
      <main className="flex-1 flex items-center justify-center min-h-[50vh]">
        <p className="text-violet-600" role="status"><Loader2 className="inline h-4 w-4 animate-spin mr-1" aria-hidden /> One moment…</p>
      </main>
    );
  }
  if (session.status === "anonymous") {
    return (
      <main className="flex-1 flex items-center justify-center min-h-[50vh] px-4 text-center">
        <p className="text-violet-800">Accounts aren&apos;t available on this site yet. <Link href="/" className="underline">Back to PortalGo</Link></p>
      </main>
    );
  }

  const { email, emailVerified } = session.user;

  async function remove(id: string) {
    const r = await removeList(id);
    setConfirmRemove(null);
    if (!r.ok) {
      if (r.unauthenticated) return sessionLost();
      return setNotice(r.message);
    }
    setNotice("List removed.");
    load();
  }

  async function signOutEverywhere() {
    const r = await signOutOnServer(true);
    if (!r.ok) return setNotice(r.message ?? "We couldn't sign you out everywhere. Please try again.");
    trackEvent("sign_out", { everywhere: true });
    markSignedOut();
    router.push("/");
  }

  async function removeAccount() {
    setDeleting(true);
    setDeleteError(null);
    const r = await deleteAccount(confirmText.trim());
    setDeleting(false);
    if (!r.ok) {
      if (r.unauthenticated) return sessionLost();
      return setDeleteError(r.message);
    }
    trackEvent("account_deleted");
    setDeleted(true);
    markSignedOut();
  }

  return (
    <main className="flex-1 px-4 py-10 md:py-16">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-1">
          <h1 className="text-3xl font-bold text-violet-950">My lists</h1>
          <p className="text-sm text-violet-700">Signed in as <strong>{email}</strong></p>
        </header>

        {!emailVerified && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
            Your email isn&apos;t verified yet. Open the link we emailed you, then <Link href="/signin?next=%2Faccount" className="underline">sign in again</Link> to save lists.
          </p>
        )}

        {verified && (
          <>
            <ClaimLists ids={claimIds} onDone={load} onUnauthenticated={sessionLost} />

            {notice && <p className="text-sm text-violet-800" role="status">{notice}</p>}

            {data.status === "loading" && (
              <p className="text-violet-600" role="status"><Loader2 className="inline h-4 w-4 animate-spin mr-1" aria-hidden /> Loading your lists…</p>
            )}
            {data.status === "error" && (
              <p className="text-sm text-rose-600" role="alert">{data.message} <button type="button" className="underline" onClick={load}>Try again</button></p>
            )}
            {data.status === "ready" && data.lists.length === 0 && (
              <div className="glass-card-strong rounded-2xl p-6 text-center space-y-2">
                <MapPin className="mx-auto h-8 w-8 text-violet-300" aria-hidden />
                <p className="text-violet-800">No saved lists yet. Lists you make while signed in appear here.</p>
                <Link href="/" className="btn-primary inline-block rounded-full px-6 py-2.5">Make a list</Link>
              </div>
            )}
            {data.status === "ready" && data.lists.length > 0 && (
              <ul className="space-y-3">
                {data.lists.map((list) => (
                  <li key={list.id} className="glass-card-strong flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
                    <Link href={`/places/${list.id}`} className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-violet-950">{list.title || "Untitled list"}</p>
                      <p className="truncate text-sm text-violet-600">
                        {[list.destination, `${list.placeCount} place${list.placeCount === 1 ? "" : "s"}`, `saved ${new Date(list.savedAt).toLocaleDateString()}`].filter(Boolean).join(" · ")}
                      </p>
                      {(list.shareId || list.from === "shared") && (
                        <p className="mt-1 flex flex-wrap gap-2 text-xs font-semibold">
                          {list.shareId && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800" data-testid="shared-badge">
                              <Link2 className="h-3 w-3" aria-hidden /> Shared by link{list.showName ? " · name shown" : ""}
                            </span>
                          )}
                          {list.from === "shared" && (
                            <span className="rounded-full bg-violet-100 px-2 py-0.5 text-violet-800">Shared with you</span>
                          )}
                        </p>
                      )}
                    </Link>
                    {confirmRemove === list.id ? (
                      <span className="flex flex-wrap items-center gap-2 text-sm">
                        {list.shareId ? "Remove? Its share link will stop working." : "Remove?"}
                        <button type="button" className="font-semibold text-rose-600 underline" onClick={() => void remove(list.id)}>Yes</button>
                        <button type="button" className="underline" onClick={() => setConfirmRemove(null)}>No</button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            trackEvent("share_opened", { kind: "account", from: "my_lists" });
                            setShareTarget({ kind: "account", listId: list.id, title: list.title || "Untitled list" });
                          }}
                          aria-label={`Share ${list.title || "list"}`}
                          className="rounded-full p-2 text-violet-500 hover:bg-violet-50 hover:text-violet-800"
                        >
                          <Share2 className="h-4 w-4" aria-hidden />
                        </button>
                        <button type="button" onClick={() => setConfirmRemove(list.id)} aria-label={`Remove ${list.title || "list"}`} className="rounded-full p-2 text-violet-500 hover:bg-violet-50 hover:text-rose-600">
                          <Trash2 className="h-4 w-4" aria-hidden />
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {displayName !== undefined && (
              <ProfileName
                initial={displayName}
                onSaved={(name) => {
                  setDisplayName(name);
                  setNotice(name ? "Name saved." : "Name removed. Your shared lists no longer show a name.");
                }}
                onUnauthenticated={sessionLost}
              />
            )}
          </>
        )}

        <AnimatePresence>
          {shareTarget && (
            <ShareDialog
              key="share"
              target={shareTarget}
              onClose={() => setShareTarget(null)}
              onCopied={(message) => setNotice(message)}
              onChanged={load}
            />
          )}
        </AnimatePresence>

        <section className="glass-card-strong space-y-4 rounded-2xl p-5" aria-labelledby="privacy-heading">
          <h2 id="privacy-heading" className="text-lg font-bold text-violet-950">Your data</h2>
          <div className="flex flex-wrap gap-3">
            {verified && (
              <a href="/api/account/export" download onClick={() => trackEvent("account_exported")} className="btn-secondary inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm">
                <Download className="h-4 w-4" aria-hidden /> Download my data
              </a>
            )}
            <button type="button" onClick={() => void signOutEverywhere()} className="btn-secondary rounded-full px-5 py-2 text-sm">
              Sign out of all devices
            </button>
          </div>

          <details className="rounded-xl border border-rose-200 bg-rose-50/60 p-4">
            <summary className="cursor-pointer text-sm font-semibold text-rose-700">Delete my account</summary>
            <div className="mt-3 space-y-3 text-sm text-violet-900">
              <p>
                This permanently deletes your saved lists, your account, your name and your email address from PortalGo, and signs you out everywhere. It can&apos;t be undone. Your share links stop working at once; copies other people already saved stay with them.
              </p>
              <label className="block">
                Type <strong>{DELETE_CONFIRMATION}</strong> to confirm
                <input
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  autoComplete="off"
                  className="mt-1 w-full rounded-xl border-2 border-rose-200 bg-white px-3 py-2 outline-none focus:border-rose-400"
                />
              </label>
              <button
                type="button"
                disabled={confirmText.trim() !== DELETE_CONFIRMATION || deleting}
                onClick={() => void removeAccount()}
                className="rounded-full bg-rose-600 px-5 py-2 font-semibold text-white disabled:opacity-50"
              >
                {deleting ? "Deleting…" : "Delete my account"}
              </button>
              {deleteError && <p className="font-medium text-rose-600" role="alert">{deleteError}</p>}
            </div>
          </details>
        </section>
      </div>
    </main>
  );
}

/** The optional name shown on shared lists, on links where the owner turns it on. */
function ProfileName({
  initial,
  onSaved,
  onUnauthenticated,
}: {
  initial: string | null;
  onSaved: (name: string | null) => void;
  onUnauthenticated: () => void;
}) {
  const [draft, setDraft] = useState(initial ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string | null) {
    if (next !== null) {
      const check = checkDisplayName(next);
      if (!check.ok) return setError(check.message);
      next = check.value;
    }
    setSaving(true);
    setError(null);
    const r = await saveDisplayName(next);
    setSaving(false);
    if (!r.ok) {
      if (r.unauthenticated) return onUnauthenticated();
      return setError(r.message);
    }
    setDraft(r.displayName ?? "");
    onSaved(r.displayName);
  }

  return (
    <section className="glass-card-strong space-y-3 rounded-2xl p-5" aria-labelledby="name-heading">
      <h2 id="name-heading" className="text-lg font-bold text-violet-950">Your name on shared lists</h2>
      <p className="text-sm text-violet-700">
        Optional. Shown as &ldquo;Shared by …&rdquo; only on links where you turn it on, to anyone with that link.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          aria-label="Your name on shared lists"
          value={draft}
          maxLength={DISPLAY_NAME_MAX * 2}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="e.g. Sam"
          autoComplete="nickname"
          className="min-w-0 flex-1 rounded-xl border border-violet-200 bg-white/80 px-3 py-2 text-sm"
        />
        <button
          type="button"
          disabled={saving || !draft.trim() || draft.trim() === initial}
          onClick={() => void save(draft)}
          className="btn-secondary rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {initial && (
          <button type="button" disabled={saving} onClick={() => void save(null)} className="rounded-xl px-3 py-2 text-sm underline text-violet-700">
            Remove name
          </button>
        )}
      </div>
      {error && <p className="text-sm text-rose-600" role="alert">{error}</p>}
    </section>
  );
}
