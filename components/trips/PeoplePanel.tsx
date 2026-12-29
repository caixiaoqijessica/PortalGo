"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Copy, Share2 } from "lucide-react";
import { saveDisplayName } from "@/lib/accounts/client";
import { checkDisplayName, DISPLAY_NAME_MAX } from "@/lib/accounts/display-name";
import type { Failure } from "@/lib/accounts/client";
import { trackEvent } from "@/lib/analytics";
import { absoluteUrl } from "@/lib/share/links";
import { fetchInvite, removeMember, turnInviteOff, turnInviteOn } from "@/lib/trips/client";
import { invitePath } from "@/lib/trips/invite-link";
import type { TripView } from "@/lib/trips/types";
import { memberName } from "@/lib/trips/words";

/** Who is on the trip, and, for its owner, the link that lets friends in. */
export function PeoplePanel({
  trip,
  onChanged,
  onSignedOut,
}: {
  trip: TripView;
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  const owner = trip.role === "owner";
  const me = trip.members.find((m) => m.you);
  // undefined while loading; null when the link is off.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    void (async () => {
      const r = await fetchInvite(trip.id);
      if (!cancelled) setToken(r.ok ? r.token : null);
    })();
    return () => {
      cancelled = true;
    };
  }, [owner, trip.id]);

  function failed(r: Failure) {
    if (r.unauthenticated) onSignedOut();
    setNotice({ text: r.message, bad: true });
  }

  async function turnOn() {
    setBusy(true);
    setNotice(null);
    const r = await turnInviteOn(trip.id);
    setBusy(false);
    if (r.ok) setToken(r.token);
    else failed(r);
  }

  async function turnOff() {
    setBusy(true);
    const r = await turnInviteOff(trip.id);
    setBusy(false);
    if (!r.ok) return failed(r);
    setToken(null);
    setNotice({ text: "The link is off. Everyone already on the trip stays.", bad: false });
  }

  async function remove(key: string) {
    setBusy(true);
    const r = await removeMember(trip.id, key);
    setBusy(false);
    setConfirming(null);
    if (!r.ok) return failed(r);
    // The server turned the link off too, so they can't come back with it.
    setToken(null);
    setNotice({ text: "Removed, and the invite link is off. Create a new one to invite others.", bad: false });
    onChanged();
  }

  const url = token ? absoluteUrl(invitePath(token)) : null;
  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      trackEvent("trip_invite_copied");
      setNotice({ text: "Link copied. Send it to your friends.", bad: false });
    } catch {
      setNotice({ text: "We couldn't copy it. Select the link and copy it yourself.", bad: true });
    }
  }
  async function send() {
    if (!url) return;
    // Closing the share sheet rejects too, so a failure here is not an error to show.
    await navigator.share({ title: "PortalGo trip", text: `Help me plan "${trip.name}"`, url }).catch(() => undefined);
  }

  return (
    <section id="people" className="glass-card-strong scroll-mt-4 space-y-4 rounded-2xl p-5" aria-labelledby="people-heading">
      <h2 id="people-heading" className="text-lg font-bold text-violet-950">People</h2>
      <ul className="space-y-1">
        {trip.members.map((member) => (
          <li key={member.key} className="flex min-h-10 flex-wrap items-center justify-between gap-2 text-sm text-violet-900">
            <span className="min-w-0 truncate">
              <strong className="font-semibold">{member.you && member.name ? `${member.name} (you)` : memberName(member)}</strong>
              {member.role === "owner" && <span className="text-violet-600"> · started the trip</span>}
            </span>
            {owner && !member.you &&
              (confirming === member.key ? (
                <span className="flex items-center gap-3">
                  Remove, with their votes?
                  <button type="button" disabled={busy} className="py-1 font-semibold text-rose-600 underline" onClick={() => void remove(member.key)}>Yes</button>
                  <button type="button" className="py-1 underline" onClick={() => setConfirming(null)}>No</button>
                </span>
              ) : (
                <button type="button" className="py-1 text-violet-700 underline" onClick={() => setConfirming(member.key)} aria-label={`Remove ${memberName(member)}`}>
                  Remove
                </button>
              ))}
          </li>
        ))}
      </ul>

      {me && !me.name && <NameForm onSaved={onChanged} onFailed={failed} />}

      {owner && token === null && (
        <div className="space-y-2">
          <p className="text-sm text-violet-700">Invite friends to add videos and vote on places with you.</p>
          <button type="button" disabled={busy} onClick={() => void turnOn()} className="btn-primary rounded-full px-6 py-2.5">
            Create invite link
          </button>
        </div>
      )}
      {owner && url && (
        <div className="space-y-2">
          <label className="block text-sm text-violet-800">
            Invite link
            <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="mt-1 w-full rounded-xl border-2 border-violet-200 bg-white px-3 py-2 text-sm text-violet-950" />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void copy()} className="btn-primary inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm">
              <Copy className="h-4 w-4" aria-hidden /> Copy link
            </button>
            {typeof navigator !== "undefined" && "share" in navigator && (
              <button type="button" onClick={() => void send()} className="btn-secondary inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm">
                <Share2 className="h-4 w-4" aria-hidden /> Send
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void turnOff()} className="py-2 text-sm text-violet-800 underline">
              Turn off
            </button>
          </div>
          <p className="text-sm text-violet-700">
            Anyone with this link can join, add videos and vote. Send it only to people you&apos;re planning with.
          </p>
        </div>
      )}
      {notice && (
        <p className={`text-sm font-medium ${notice.bad ? "text-rose-600" : "text-violet-800"}`} role="status">{notice.text}</p>
      )}
    </section>
  );
}

/** Without a name, the others see "Someone" next to this person's votes. */
function NameForm({ onSaved, onFailed }: { onSaved: () => void; onFailed: (r: Failure) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    const checked = checkDisplayName(name);
    if (!checked.ok) return setError(checked.message);
    setBusy(true);
    setError(null);
    const r = await saveDisplayName(checked.value);
    setBusy(false);
    if (r.ok) onSaved();
    else onFailed(r);
  }

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-2" noValidate>
      <label className="block text-sm text-violet-800">
        Your name, so friends know whose votes are yours
        <span className="mt-1 flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={DISPLAY_NAME_MAX}
            autoComplete="given-name"
            className="min-w-0 flex-1 rounded-xl border-2 border-violet-200 bg-white px-3 py-2 text-base text-violet-950 outline-none focus:border-violet-400"
          />
          <button type="submit" disabled={busy} className="btn-secondary rounded-full px-5 py-2 text-sm">Save</button>
        </span>
      </label>
      {error && <p className="text-sm font-medium text-rose-600" role="alert">{error}</p>}
    </form>
  );
}
