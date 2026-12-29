"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Users } from "lucide-react";
import { isVerifiedAccount, refreshSession, useSession } from "@/hooks/useSession";
import { fetchAccount, saveDisplayName } from "@/lib/accounts/client";
import { checkDisplayName, DISPLAY_NAME_MAX } from "@/lib/accounts/display-name";
import { trackEvent } from "@/lib/analytics";
import { joinTrip } from "@/lib/trips/client";
import { invitePath } from "@/lib/trips/invite-link";
import type { InvitePreview } from "@/lib/trips/types";
import { VerifyFirst, Working } from "./TripGate";

/** Where an invite link leads: what the trip is, then sign in, pick a name, join. */
export function JoinTrip({ token, invite }: { token: string; invite: InvitePreview }) {
  const session = useSession();
  const here = invitePath(token);

  return (
    <main className="flex flex-1 items-start justify-center px-4 py-16">
      <div className="glass-card-strong w-full max-w-md space-y-5 rounded-3xl p-6 sm:p-8">
        <div className="space-y-2 text-center">
          <Users className="mx-auto h-10 w-10 text-violet-400" aria-hidden />
          <p className="text-sm font-semibold text-violet-600">You&apos;re invited to plan</p>
          <h1 className="text-2xl font-bold text-violet-950 [overflow-wrap:anywhere]">{invite.name}</h1>
          <p className="text-sm text-violet-700">
            {[invite.destination, `${invite.members} ${invite.members === 1 ? "person" : "people"} so far`].filter(Boolean).join(" · ")}
          </p>
        </div>

        {session.status === "loading" ? (
          <Working>One moment…</Working>
        ) : session.status === "anonymous" ? (
          <div className="space-y-3 text-center">
            <p className="text-sm text-violet-700">Sign in to add videos and vote on places with them.</p>
            <Link href={`/signin?next=${encodeURIComponent(here)}`} className="btn-primary block rounded-full px-6 py-3">
              Sign in to join
            </Link>
          </div>
        ) : isVerifiedAccount(session) ? (
          <JoinForm token={token} />
        ) : (
          <VerifyFirst next={here} />
        )}
      </div>
    </main>
  );
}

function JoinForm({ token }: { token: string }) {
  const router = useRouter();
  // undefined until we know whether the account already has a name.
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await fetchAccount();
      if (cancelled) return;
      const current = r.ok ? r.account.displayName : null;
      setSaved(current);
      setName((typed) => typed || current || "");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function join(event: FormEvent) {
    event.preventDefault();
    const checked = checkDisplayName(name);
    if (!checked.ok) return setError(checked.message);
    setBusy(true);
    setError(null);
    if (checked.value !== saved) {
      const named = await saveDisplayName(checked.value);
      if (!named.ok) return failed(named);
      setSaved(checked.value);
    }
    const r = await joinTrip(token);
    if (!r.ok) return failed(r);
    trackEvent("trip_invite_accepted");
    router.push(`/trips/${r.tripId}`);
  }

  function failed(r: { message: string; unauthenticated: boolean }) {
    setBusy(false);
    setError(r.message);
    if (r.unauthenticated) void refreshSession();
  }

  if (saved === undefined) return <Working>One moment…</Working>;
  return (
    <form onSubmit={(e) => void join(e)} className="space-y-4" noValidate>
      <label className="block text-sm font-semibold text-violet-900">
        Your name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={DISPLAY_NAME_MAX}
          autoComplete="given-name"
          className="mt-1 w-full rounded-xl border-2 border-violet-200 bg-white px-3 py-2 text-base font-normal outline-none focus:border-violet-400"
        />
      </label>
      <p className="text-sm text-violet-700">
        Everyone on the trip sees this name and how you vote. They don&apos;t see your email address.
        {saved && " Changing it also changes it on your profile and shared lists."}
      </p>
      {error && <p className="text-sm font-medium text-rose-600" role="alert">{error}</p>}
      <button type="submit" disabled={busy} className="btn-primary w-full rounded-full px-6 py-3">
        {busy ? "Joining…" : "Join trip"}
      </button>
    </form>
  );
}
