"use client";

import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Globe, Loader2, Lock, MapPin } from "lucide-react";
import { isVerifiedAccount, refreshSession, useSession } from "@/hooks/useSession";
import { fetchAccount, fetchMyLists, saveProfile, setListOnProfile, type ProfileChange } from "@/lib/accounts/client";
import { checkDisplayName, DISPLAY_NAME_MAX } from "@/lib/accounts/display-name";
import {
  BIO_MAX,
  HANDLE_MAX,
  HANDLE_MIN,
  MAX_PROFILE_LISTS,
  checkBio,
  checkHandle,
  profilePath,
} from "@/lib/accounts/profile-rules";
import type { ListMeta, ProfileSettings } from "@/lib/accounts/types";
import { trackEvent } from "@/lib/analytics";

type Saved = ProfileSettings & { displayName: string | null };
type Loaded =
  | { status: "loading" }
  | { status: "ready"; saved: Saved; lists: ListMeta[] }
  | { status: "error"; message: string };

/** `/account/profile`: the owner's settings for their public profile (`/u/{handle}`). Only they see this page. */
export default function ProfileSettingsPage() {
  const router = useRouter();
  const session = useSession();
  const verified = isVerifiedAccount(session);
  const [data, setData] = useState<Loaded>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  // The session is gone (expired, or cancelled on another device): drop the UI back to signed out.
  const sessionLost = useCallback(() => {
    void refreshSession();
  }, []);

  useEffect(() => {
    if (!verified) return;
    let cancelled = false;
    void (async () => {
      const [account, lists] = await Promise.all([fetchAccount(), fetchMyLists()]);
      if (cancelled) return;
      if (!account.ok || !lists.ok) {
        const failed = !account.ok ? account : !lists.ok ? lists : null;
        if (failed?.unauthenticated) return sessionLost();
        return setData({ status: "error", message: failed?.message ?? "Something went wrong. Please try again." });
      }
      if (!account.account.profile) {
        return setData({ status: "error", message: "We couldn't load your profile right now." });
      }
      setData({
        status: "ready",
        saved: { ...account.account.profile, displayName: account.account.displayName },
        lists: lists.lists,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [verified, reloadKey, sessionLost]);

  // Visitors are sent to sign in and come straight back here afterwards.
  useEffect(() => {
    if (session.status === "anonymous" && session.enabled) router.replace("/signin?next=%2Faccount%2Fprofile");
  }, [session, router]);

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

  return (
    <main className="flex-1 px-4 py-10 md:py-16">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="space-y-2">
          <Link href="/account" className="inline-flex items-center gap-1 text-sm text-violet-700 underline">
            <ArrowLeft className="h-4 w-4" aria-hidden /> My lists
          </Link>
          <h1 className="text-3xl font-bold text-violet-950">Your profile</h1>
          <p className="text-sm text-violet-700">
            A page you can send people, with your name, a short bio and the lists you pick. Never your email address.
          </p>
        </header>

        {!verified && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
            Verify your email to set up a profile. Open the link we emailed you, then{" "}
            <Link href="/signin?next=%2Faccount%2Fprofile" className="underline">sign in again</Link>.
          </p>
        )}

        {verified && data.status === "loading" && (
          <p className="text-violet-600" role="status"><Loader2 className="inline h-4 w-4 animate-spin mr-1" aria-hidden /> Loading your profile…</p>
        )}
        {verified && data.status === "error" && (
          <p className="text-sm text-rose-600" role="alert">
            {data.message}{" "}
            <button type="button" className="underline" onClick={() => setReloadKey((k) => k + 1)}>Try again</button>
          </p>
        )}
        {verified && data.status === "ready" && (
          <ProfileEditor initial={data.saved} initialLists={data.lists} onUnauthenticated={sessionLost} />
        )}
      </div>
    </main>
  );
}

type FieldErrors = Partial<Record<"name" | "handle" | "bio" | "form", string>>;

const FIELD_FOR_CODE: Record<string, keyof FieldErrors> = {
  INVALID_NAME: "name",
  INVALID_HANDLE: "handle",
  HANDLE_TAKEN: "handle",
  NEEDS_HANDLE: "handle",
  INVALID_BIO: "bio",
};

function ProfileEditor({
  initial,
  initialLists,
  onUnauthenticated,
}: {
  initial: Saved;
  initialLists: ListMeta[];
  onUnauthenticated: () => void;
}) {
  const [saved, setSaved] = useState<Saved>(initial);
  const [name, setName] = useState(initial.displayName ?? "");
  const [handle, setHandle] = useState(initial.handle ?? "");
  const [bio, setBio] = useState(initial.bio ?? "");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lists, setLists] = useState(initialLists);
  const [pendingList, setPendingList] = useState<string | null>(null);

  const nameId = useId();
  const handleId = useId();
  const bioId = useId();
  const ids = { name: nameId, handle: handleId, bio: bioId };
  const normalizedHandle = handle.trim().replace(/^@/, "").toLowerCase();
  const nameChanged = name.trim() !== (saved.displayName ?? "");
  const handleChanged = normalizedHandle !== (saved.handle ?? "");
  const bioChanged = bio.trim() !== (saved.bio ?? "");
  const dirty = nameChanged || handleChanged || bioChanged;
  const listed = lists.filter((l) => l.onProfile === true && Boolean(l.shareId)).length;
  const full = listed >= MAX_PROFILE_LISTS;

  function applySaved(next: Saved) {
    setSaved(next);
    setName(next.displayName ?? "");
    setHandle(next.handle ?? "");
    setBio(next.bio ?? "");
  }

  async function send(change: ProfileChange): Promise<Saved | null> {
    setSaving(true);
    setErrors({});
    const r = await saveProfile(change);
    setSaving(false);
    if (!r.ok) {
      if (r.unauthenticated) {
        onUnauthenticated();
        return null;
      }
      setErrors({ [FIELD_FOR_CODE[r.code ?? ""] ?? "form"]: r.message });
      return null;
    }
    const next: Saved = { handle: r.profile.handle, bio: r.profile.bio, public: r.profile.public, displayName: r.profile.displayName };
    applySaved(next);
    trackEvent("profile_saved", { public: next.public, has_name: Boolean(next.displayName), has_bio: Boolean(next.bio) });
    return next;
  }

  async function saveDetails(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    const change: ProfileChange = {};
    const found: FieldErrors = {};
    if (nameChanged) {
      if (!name.trim()) change.displayName = null;
      else {
        const check = checkDisplayName(name);
        if (check.ok) change.displayName = check.value;
        else found.name = check.message;
      }
    }
    if (handleChanged) {
      if (!normalizedHandle) change.handle = null;
      else {
        const check = checkHandle(handle);
        if (check.ok) change.handle = check.value;
        else found.handle = check.message;
      }
    }
    if (bioChanged) {
      const check = checkBio(bio);
      if (check.ok) change.bio = check.value;
      else found.bio = check.message;
    }
    if (Object.keys(found).length > 0) return setErrors(found);
    const next = await send(change);
    if (next) setNotice(next.public && next.handle ? "Saved. Your profile shows the changes now." : "Saved.");
  }

  async function setPublic(on: boolean) {
    setNotice(null);
    const next = await send({ public: on });
    if (next) {
      setNotice(next.public ? "Your profile is public. Anyone with its link can open it." : "Your profile is off. Its link now says it isn't available.");
    }
  }

  async function toggleList(list: ListMeta, on: boolean) {
    setNotice(null);
    setErrors({});
    setPendingList(list.id);
    const r = await setListOnProfile(list.id, on);
    setPendingList(null);
    if (!r.ok) {
      if (r.unauthenticated) return onUnauthenticated();
      return setErrors({ form: r.message });
    }
    setLists((current) =>
      current.map((l) => {
        if (l.id !== list.id) return l;
        const next: ListMeta = { ...l, shareId: r.shareId ?? l.shareId };
        if (r.onProfile) next.onProfile = true;
        else delete next.onProfile;
        return next;
      })
    );
    trackEvent("profile_list_toggled", { on, newly_shared: on && !list.shareId });
    setNotice(
      on
        ? list.shareId
          ? "Added to your profile."
          : "Shared by link and added to your profile."
        : "Taken off your profile. Its share link still works."
    );
  }

  return (
    <>
      {notice && <p className="text-sm text-violet-800" role="status">{notice}</p>}
      {errors.form && <p className="text-sm font-medium text-rose-600" role="alert">{errors.form}</p>}

      <section className="glass-card-strong space-y-3 rounded-2xl p-5" aria-labelledby="visibility-heading">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="visibility-heading" className="flex items-center gap-2 text-lg font-bold text-violet-950">
              {saved.public ? <Globe className="h-5 w-5 text-emerald-600" aria-hidden /> : <Lock className="h-5 w-5 text-violet-400" aria-hidden />}
              {saved.public ? "Your profile is public" : "Your profile is off"}
            </h2>
            <p className="text-sm text-violet-700">
              {saved.public
                ? "Anyone with its link can see your name, your bio, the month you joined and the lists you show. Search engines are asked not to list it."
                : "Nobody can see it. Turn it on when you're ready to send its link to people."}
            </p>
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-sm font-semibold text-violet-900">
            <input
              type="checkbox"
              role="switch"
              checked={saved.public}
              disabled={saving || !saved.handle}
              onChange={(e) => void setPublic(e.target.checked)}
              className="h-5 w-5 accent-violet-600"
            />
            Public
          </label>
        </div>
        {!saved.handle && (
          <p className="text-sm text-violet-600">Choose and save a handle below first: it&apos;s your profile&apos;s address.</p>
        )}
        {saved.public && saved.handle && (
          <Link href={profilePath(saved.handle)} className="btn-secondary inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm">
            View your profile
          </Link>
        )}
      </section>

      <section className="glass-card-strong space-y-4 rounded-2xl p-5" aria-labelledby="details-heading">
        <h2 id="details-heading" className="text-lg font-bold text-violet-950">Details</h2>
        <form className="space-y-4" onSubmit={(e) => void saveDetails(e)} noValidate>
          <Field
            id={ids.name}
            label="Name"
            hint="Optional. Shown on your profile, and on share links where you turn your name on."
            error={errors.name}
          >
            <input
              id={ids.name}
              value={name}
              maxLength={DISPLAY_NAME_MAX * 2}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Sam"
              autoComplete="nickname"
              aria-invalid={Boolean(errors.name)}
              className="w-full rounded-xl border border-violet-200 bg-white/80 px-3 py-2 text-sm"
            />
          </Field>

          <Field
            id={ids.handle}
            label="Handle"
            hint={`Your profile's address. ${HANDLE_MIN} to ${HANDLE_MAX} lowercase letters, numbers and hyphens.`}
            error={errors.handle}
          >
            <div className="flex items-center rounded-xl border border-violet-200 bg-white/80 text-sm focus-within:border-violet-400">
              <span className="pl-3 text-violet-500" aria-hidden>/u/</span>
              <input
                id={ids.handle}
                value={handle}
                maxLength={HANDLE_MAX + 5}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="sam-eats"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={Boolean(errors.handle)}
                className="min-w-0 flex-1 rounded-r-xl bg-transparent py-2 pr-3 pl-0.5 outline-none"
              />
            </div>
          </Field>
          {saved.handle && handleChanged && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {normalizedHandle
                ? `Links to /u/${saved.handle} will stop working, and someone else could then take that handle.`
                : `Removing your handle turns your profile off and frees /u/${saved.handle} for someone else.`}
            </p>
          )}

          <Field id={ids.bio} label="Bio" hint={`Optional, one line. ${[...bio.trim()].length}/${BIO_MAX}`} error={errors.bio}>
            <textarea
              id={ids.bio}
              value={bio}
              rows={2}
              maxLength={BIO_MAX * 2}
              onChange={(e) => setBio(e.target.value)}
              placeholder="e.g. Night markets and noodle shops."
              aria-invalid={Boolean(errors.bio)}
              className="w-full resize-none rounded-xl border border-violet-200 bg-white/80 px-3 py-2 text-sm"
            />
          </Field>

          <button
            type="submit"
            disabled={!dirty || saving}
            className="btn-primary rounded-full px-6 py-2.5 text-sm font-semibold disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </form>
      </section>

      <section className="glass-card-strong space-y-3 rounded-2xl p-5" aria-labelledby="profile-lists-heading">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="profile-lists-heading" className="text-lg font-bold text-violet-950">Lists on your profile</h2>
          <span className="text-sm text-violet-600">{listed} of {MAX_PROFILE_LISTS}</span>
        </div>
        <p className="text-sm text-violet-700">
          Showing a list shares it by link. Taking it off your profile keeps that link working; to end the link, stop
          sharing it in <Link href="/account" className="underline">My lists</Link>.
          {!saved.public && " Your profile is off, so nobody sees these yet."}
        </p>
        {lists.length === 0 ? (
          <div className="rounded-2xl bg-white/50 p-6 text-center space-y-2">
            <MapPin className="mx-auto h-8 w-8 text-violet-300" aria-hidden />
            <p className="text-violet-800">No saved lists yet. Lists you make while signed in can go on your profile.</p>
            <Link href="/" className="btn-primary inline-block rounded-full px-6 py-2.5">Make a list</Link>
          </div>
        ) : (
          <ul className="space-y-2">
            {lists.map((list) => {
              const on = list.onProfile === true && Boolean(list.shareId);
              const title = list.title || "Untitled list";
              return (
                <li key={list.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/60 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-violet-950">{title}</p>
                    <p className="truncate text-sm text-violet-600">
                      {[list.destination, `${list.placeCount} place${list.placeCount === 1 ? "" : "s"}`, list.shareId ? "shared by link" : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-sm text-violet-900">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={pendingList !== null || (!on && full)}
                      onChange={(e) => void toggleList(list, e.target.checked)}
                      aria-label={`Show ${title} on your profile`}
                      className="h-5 w-5 accent-violet-600"
                    />
                    {pendingList === list.id ? "Saving…" : "On profile"}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {full && <p className="text-sm text-violet-600">Your profile shows the most lists it can. Take one off to add another.</p>}
      </section>
    </>
  );
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-semibold text-violet-900">{label}</label>
      {children}
      {error ? (
        <p className="text-sm text-rose-600" role="alert">{error}</p>
      ) : (
        <p className="text-xs text-violet-600">{hint}</p>
      )}
    </div>
  );
}
