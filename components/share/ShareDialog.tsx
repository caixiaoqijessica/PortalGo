"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Copy, Share2, X } from "lucide-react";
import {
  claimLists,
  fetchAccount,
  fetchMyLists,
  saveDisplayName,
  setShareOptions,
  shareList,
  stopSharingList,
} from "@/lib/accounts/client";
import { checkDisplayName, DISPLAY_NAME_MAX } from "@/lib/accounts/display-name";
import { sharePath } from "@/lib/accounts/limits";
import { trackEvent } from "@/lib/analytics";
import { absoluteUrl } from "@/lib/share/links";

/**
 * What the dialog shares:
 *  - "account": a list in the signed-in person's account, by a link that lasts until they stop it;
 *  - "plain":   a list's own link, which works for a limited time (visitors, or accounts switched off);
 *  - "forward": the share link this page was opened from.
 */
export type ShareTarget =
  | { kind: "account"; listId: string; title: string }
  | { kind: "plain"; url: string; title: string; expiresAt: Date | null; signInHref: string | null; note: string | null }
  | { kind: "forward"; url: string; title: string };

type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready" }
  | { kind: "shared"; shareId: string; showName: boolean; showPlan: boolean };

export function ShareDialog({
  target,
  onClose,
  onCopied,
  onChanged,
}: {
  target: ShareTarget;
  onClose: () => void;
  onCopied: (message: string) => void;
  /** The list's sharing changed (the account page reloads its rows). */
  onChanged?: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Move focus into the dialog when it opens, and back to whatever opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => opener?.focus();
  }, []);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-violet-950/40 backdrop-blur-sm px-4 pb-4 sm:pb-0"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 24 }}
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-title"
        className="glass-card-strong rounded-2xl w-full max-w-md p-6 space-y-4 outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="share-title" className="text-lg font-bold text-violet-950">
              Share this list
            </h2>
            <p className="text-sm text-violet-600 mt-1 truncate">{target.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-violet-500 hover:bg-violet-100 transition-colors"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {target.kind === "account" ? (
          <AccountShare target={target} onCopied={onCopied} onChanged={onChanged} />
        ) : target.kind === "plain" ? (
          <div className="space-y-3">
            <LinkBox url={target.url} title={target.title} kind="plain" onCopied={onCopied} />
            <p className="text-sm text-violet-700">
              {target.expiresAt
                ? `Anyone with this link can open the list until ${target.expiresAt.toLocaleDateString()}.`
                : "Anyone with this link can open the list for a limited time."}
            </p>
            {target.note && <p className="text-sm text-amber-700">{target.note}</p>}
            {target.signInHref && (
              <p className="text-sm text-violet-700">
                <Link href={target.signInHref} className="underline font-semibold">
                  Sign in
                </Link>{" "}
                to share a link that keeps working until you turn it off, and can show your day plan.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <LinkBox url={target.url} title={target.title} kind="forward" onCopied={onCopied} />
            <p className="text-sm text-violet-700">Anyone with this link can open the list and save a copy.</p>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}

/** Sharing a list from the account: create the link, show or hide the name, stop sharing. */
function AccountShare({
  target,
  onCopied,
  onChanged,
}: {
  target: Extract<ShareTarget, { kind: "account" }>;
  onCopied: (message: string) => void;
  onChanged?: () => void;
}) {
  const { listId, title } = target;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [wantName, setWantName] = useState(false);
  const [hasPlan, setHasPlan] = useState(false);
  /** On for a new link. A link that exists keeps its own setting. */
  const [wantPlan, setWantPlan] = useState(true);
  const [confirmStop, setConfirmStop] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // The control that had focus often disappears (Create link, Stop sharing, Keep sharing), which would drop
  // keyboard focus to the page: say where it goes next, and move it there after the render.
  const pendingFocus = useRef<"link" | "keep" | "stop" | "notice" | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const next = pendingFocus.current;
    if (!next) return;
    pendingFocus.current = null;
    const refs = { link: linkRef, keep: keepRef, stop: stopRef, notice: noticeRef };
    refs[next].current?.focus();
  });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [lists, account] = await Promise.all([fetchMyLists(), fetchAccount()]);
      if (cancelled) return;
      if (!lists.ok) return setPhase({ kind: "error", message: lists.message });
      if (account.ok) setDisplayName(account.account.displayName);

      const meta = lists.lists.find((l) => l.id === listId);
      setHasPlan(meta?.hasPlan === true);
      if (meta?.shareId) {
        return setPhase({
          kind: "shared",
          shareId: meta.shareId,
          showName: meta.showName === true,
          showPlan: meta.showPlan === true,
        });
      }
      if (!meta) {
        // Only lists in the account can have a lasting link: add it first (normally it already is).
        const saved = await claimLists([listId]);
        if (cancelled) return;
        if (!saved.ok) return setPhase({ kind: "error", message: saved.message });
        const { rejectedFull, notFound } = saved.result;
        if (rejectedFull.length) {
          return setPhase({
            kind: "error",
            message: "Your account is full (100 lists). Remove one from My lists to share this one.",
          });
        }
        if (notFound.length) {
          return setPhase({
            kind: "error",
            message: "This list has expired on our servers, so it can't be shared. Make a new one from the video link.",
          });
        }
        // Saving the list also saved the day plan this browser had for it.
        const fresh = await fetchMyLists();
        if (cancelled) return;
        if (fresh.ok) setHasPlan(fresh.lists.find((l) => l.id === listId)?.hasPlan === true);
        onChanged?.();
      }
      setPhase({ kind: "ready" });
    })();
    return () => {
      cancelled = true;
    };
    // onChanged is a callback from the parent; reloading on its identity would re-run the setup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId]);

  async function create() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const showName = wantName && Boolean(displayName);
    const r = await shareList(listId, { showName, showPlan: hasPlan && wantPlan });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    trackEvent("share_link_created", { show_name: r.share.showName, show_plan: r.share.showPlan });
    pendingFocus.current = "link";
    setPhase({ kind: "shared", ...r.share });
    onChanged?.();
  }

  async function toggle(option: "showName" | "showPlan", next: boolean) {
    if (phase.kind !== "shared") return option === "showName" ? setWantName(next) : setWantPlan(next);
    setBusy(true);
    setError(null);
    const r = await setShareOptions(listId, { [option]: next });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    trackEvent(option === "showName" ? "share_name_toggled" : "share_plan_toggled", { on: r.share[option] });
    setPhase({ kind: "shared", ...r.share });
    onChanged?.();
  }

  async function stop() {
    if (phase.kind !== "shared") return;
    const { showName: hadName, showPlan: hadPlan } = phase;
    setBusy(true);
    setError(null);
    const r = await stopSharingList(listId);
    setBusy(false);
    setConfirmStop(false);
    if (!r.ok) {
      pendingFocus.current = "stop";
      return setError(r.message);
    }
    trackEvent("share_stopped");
    // A new link starts with the same choices the old one had.
    setWantName(hadName);
    setWantPlan(hadPlan);
    setNotice("Sharing stopped. The old link no longer works.");
    pendingFocus.current = "notice";
    setPhase({ kind: "ready" });
    onChanged?.();
  }

  if (phase.kind === "loading") {
    return <p className="text-sm text-violet-600 animate-pulse">Getting the link ready…</p>;
  }
  if (phase.kind === "error") {
    return (
      <p className="text-sm text-rose-600" role="alert">
        {phase.message}
      </p>
    );
  }

  const shared = phase.kind === "shared";
  const showName = shared ? phase.showName : wantName;

  return (
    <div className="space-y-4">
      {notice && (
        <p ref={noticeRef} tabIndex={-1} className="text-sm font-semibold text-emerald-700 outline-none">
          {notice}
        </p>
      )}

      {shared ? (
        <LinkBox
          url={absoluteUrl(sharePath(phase.shareId))}
          title={title}
          kind="account"
          onCopied={onCopied}
          inputRef={linkRef}
        />
      ) : (
        <p className="text-sm text-violet-700">
          Anyone with the link can open this list and save a copy. It keeps working until you stop sharing.
        </p>
      )}

      <NameControl
        displayName={displayName}
        showName={showName}
        disabled={busy}
        onToggle={(next) => void toggle("showName", next)}
        onSaved={(name) => {
          setDisplayName(name);
          // Someone who just added a name to show it means to show it.
          if (name && !shared) setWantName(true);
        }}
      />

      {hasPlan && (
        <label className="flex items-center gap-2 text-sm text-violet-900">
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0"
            checked={shared ? phase.showPlan : wantPlan}
            disabled={busy}
            onChange={(e) => void toggle("showPlan", e.target.checked)}
          />
          Include my day plan and its dates
        </label>
      )}

      {!shared && (
        <button
          type="button"
          onClick={() => void create()}
          disabled={busy}
          className="btn-primary w-full rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
        >
          {busy ? "Creating link…" : "Create link"}
        </button>
      )}

      {shared &&
        (confirmStop ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 space-y-2" role="group" aria-label="Stop sharing?">
            <p className="text-sm text-rose-900">
              The link will stop working right away. People who already saved the list keep their own copy.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void stop()}
                disabled={busy}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              >
                {busy ? "Stopping…" : "Stop sharing"}
              </button>
              <button
                ref={keepRef}
                type="button"
                onClick={() => {
                  pendingFocus.current = "stop";
                  setConfirmStop(false);
                }}
                className="btn-secondary rounded-xl px-4 py-2 text-sm"
              >
                Keep sharing
              </button>
            </div>
          </div>
        ) : (
          <button
            ref={stopRef}
            type="button"
            onClick={() => {
              // Land on the safe choice: Enter right after this keeps the link.
              pendingFocus.current = "keep";
              setConfirmStop(true);
            }}
            disabled={busy}
            className="text-sm font-semibold text-rose-600 underline disabled:opacity-60"
          >
            Stop sharing
          </button>
        ))}

      {error && (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** "Show my name" on the link, or a field to add a name first. */
function NameControl({
  displayName,
  showName,
  disabled,
  onToggle,
  onSaved,
}: {
  displayName: string | null;
  showName: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => void;
  onSaved: (name: string | null) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (displayName) {
    return (
      <label className="flex items-center gap-2 text-sm text-violet-900">
        <input
          type="checkbox"
          className="h-4 w-4"
          checked={showName}
          disabled={disabled}
          onChange={(e) => onToggle(e.target.checked)}
        />
        Show my name (&ldquo;{displayName}&rdquo;) on this link
      </label>
    );
  }

  if (!adding) {
    return (
      <p className="text-sm text-violet-700">
        The link doesn&apos;t show who shared it.{" "}
        <button type="button" className="underline font-semibold" onClick={() => setAdding(true)}>
          Add a name to show
        </button>
      </p>
    );
  }

  async function save() {
    const check = checkDisplayName(draft);
    if (!check.ok) return setError(check.message);
    setSaving(true);
    setError(null);
    const r = await saveDisplayName(check.value);
    setSaving(false);
    if (!r.ok) return setError(r.message);
    onSaved(r.displayName);
  }

  return (
    <div className="space-y-2">
      <label htmlFor="share-display-name" className="block text-sm font-semibold text-violet-900">
        Your name on shared lists
      </label>
      <div className="flex gap-2">
        <input
          id="share-display-name"
          value={draft}
          maxLength={DISPLAY_NAME_MAX * 2}
          onChange={(e) => setDraft(e.target.value)}
          className="min-w-0 flex-1 rounded-xl border border-violet-200 bg-white/80 px-3 py-2 text-sm"
          placeholder="e.g. Sam"
          autoComplete="nickname"
        />
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="btn-secondary rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <p className="text-xs text-violet-600">Shown only on links where you turn it on, and on your profile if you have one. You can change it on your Profile page.</p>
      {error && (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The link, with Copy and (where the device has one) the system share sheet. */
function LinkBox({
  url,
  title,
  kind,
  onCopied,
  inputRef: givenRef,
}: {
  url: string;
  title: string;
  kind: ShareTarget["kind"];
  onCopied: (message: string) => void;
  /** Lets the parent focus the link (and so select it) when it first appears. */
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const ownRef = useRef<HTMLInputElement>(null);
  const inputRef = givenRef ?? ownRef;
  const [hint, setHint] = useState<string | null>(null);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      trackEvent("share_link_copied", { method: "copy", kind });
      onCopied("Link copied.");
    } catch {
      // Clipboard refused (permissions, old browser): select the text so it can be copied by hand.
      inputRef.current?.select();
      setHint("Copy the selected link with your keyboard.");
    }
  }

  async function nativeShare() {
    try {
      await navigator.share({ title, url });
      trackEvent("share_link_copied", { method: "native", kind });
    } catch {
      // Cancelled, or the share sheet failed: nothing to do; Copy still works.
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          ref={inputRef}
          readOnly
          value={url}
          aria-label="Share link"
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded-xl border border-violet-200 bg-white/80 px-3 py-2 text-sm text-violet-900"
          data-testid="share-link"
        />
        <button
          type="button"
          onClick={() => void copy()}
          className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold"
        >
          <Copy className="h-4 w-4" aria-hidden /> Copy
        </button>
      </div>
      {canShare && (
        <button
          type="button"
          onClick={() => void nativeShare()}
          className="btn-secondary inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold"
        >
          <Share2 className="h-4 w-4" aria-hidden /> Share…
        </button>
      )}
      {hint && <p className="text-xs text-violet-600">{hint}</p>}
    </div>
  );
}
