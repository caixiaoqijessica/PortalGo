"use client";

import { useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Clock, Loader2, Trash2 } from "lucide-react";
import { trackEvent } from "@/lib/analytics";
import { addVideos, removeVideo } from "@/lib/trips/client";
import { MAX_LINKS_PER_ADD } from "@/lib/trips/rules";
import type { TripSource } from "@/lib/trips/types";
import { addedMessage, sourceProblem } from "@/lib/trips/words";

const PLATFORM = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube" } as const;

/** Adding videos to the trip, and how each one is getting on. */
export function VideosPanel({
  tripId,
  sources,
  canEdit,
  onChanged,
  onSignedOut,
}: {
  tripId: string;
  sources: TripSource[];
  canEdit: boolean;
  onChanged: () => void;
  onSignedOut: () => void;
}) {
  const [links, setLinks] = useState("");
  const [busy, setBusy] = useState(false);
  /** The video whose removal is being confirmed. */
  const [asking, setAsking] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  async function send(text: string): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    const r = await addVideos(tripId, text);
    setBusy(false);
    if (!r.ok) {
      if (r.unauthenticated) onSignedOut();
      setMessage({ text: r.message, bad: true });
      return false;
    }
    const { added, retried } = r.result;
    trackEvent("trip_videos_submitted", { count: added.length + retried.length });
    setMessage({ text: addedMessage(r.result), bad: added.length + retried.length === 0 });
    onChanged();
    return true;
  }

  async function remove(source: TripSource) {
    setBusy(true);
    setMessage(null);
    const r = await removeVideo(tripId, source.id);
    setBusy(false);
    setAsking(null);
    if (!r.ok) {
      if (r.unauthenticated) onSignedOut();
      setMessage({ text: r.message, bad: true });
    }
    onChanged();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await send(links)) setLinks("");
  }

  const waiting = sources.filter((s) => s.status === "queued" || s.status === "processing").length;
  const failed = sources.filter((s) => s.status === "failed").length;
  const state = [waiting && `${waiting} in progress`, failed && `${failed} with a problem`].filter(Boolean).join(", ");

  return (
    <section id="videos" className="glass-card-strong scroll-mt-4 space-y-3 rounded-2xl p-5" aria-labelledby="videos-heading">
      <h2 id="videos-heading" className="text-lg font-bold text-violet-950">Videos</h2>
      {canEdit && (
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <label className="block text-sm text-violet-800">
            Paste TikTok, Instagram or YouTube links, up to {MAX_LINKS_PER_ADD} at a time
            <textarea
              value={links}
              onChange={(e) => setLinks(e.target.value)}
              rows={3}
              spellCheck={false}
              placeholder="One link per line"
              className="mt-1 w-full rounded-xl border-2 border-violet-200 bg-white px-3 py-2 text-base text-violet-950 outline-none focus:border-violet-400"
            />
          </label>
          <button type="submit" disabled={busy || !links.trim()} className="btn-primary rounded-full px-6 py-2.5">
            {busy ? "Adding…" : "Add videos"}
          </button>
        </form>
      )}
      {message && (
        <p className={`text-sm font-medium [overflow-wrap:anywhere] ${message.bad ? "text-rose-600" : "text-violet-800"}`} role="status">
          {message.text}
        </p>
      )}
      {waiting > 0 && (
        <p className="text-sm text-violet-700" role="status">
          <Loader2 className="mr-1 inline h-4 w-4 animate-spin" aria-hidden />
          Finding places in {waiting} video{waiting === 1 ? "" : "s"}. Each takes about a minute, and you can close this page.
        </p>
      )}
      {sources.length > 0 && (
        <details>
          <summary className="cursor-pointer py-1 text-sm font-semibold text-violet-800">
            {sources.length} video{sources.length === 1 ? "" : "s"}{state && ` (${state})`}
          </summary>
          <ul className="mt-2 divide-y divide-violet-100">
            {sources.map((source, i) => (
              <li key={source.id} className="flex items-start gap-2 py-2 text-sm">
                <SourceIcon status={source.status} />
                <div className="min-w-0 flex-1">
                  <a href={source.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-violet-900 underline">
                    {PLATFORM[source.platform]} video {i + 1}
                  </a>
                  <p className="text-violet-700">
                    {source.status === "done"
                      ? `${source.placesFound ?? 0} place${source.placesFound === 1 ? "" : "s"} found`
                      : source.status === "failed"
                        ? sourceProblem(source)
                        : source.status === "processing"
                          ? "Finding places…"
                          : "Waiting its turn"}
                  </p>
                  {asking === source.id && (
                    <p className="flex flex-wrap items-center gap-x-4 text-violet-900">
                      Remove it, with any places only this video mentions and their votes?
                      <button type="button" disabled={busy} onClick={() => void remove(source)} className="py-1 font-semibold text-rose-700 underline disabled:opacity-60">
                        Remove
                      </button>
                      <button type="button" onClick={() => setAsking(null)} className="py-1 underline">Cancel</button>
                    </p>
                  )}
                </div>
                {canEdit && source.status === "failed" && (
                  <button type="button" disabled={busy} onClick={() => void send(source.url)} className="shrink-0 py-1 font-semibold text-violet-800 underline disabled:opacity-60">
                    Try again
                  </button>
                )}
                {canEdit && asking !== source.id && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setAsking(source.id)}
                    aria-label={`Remove ${PLATFORM[source.platform]} video ${i + 1}`}
                    className="shrink-0 rounded-lg p-1.5 text-violet-600 hover:bg-violet-100 disabled:opacity-60"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function SourceIcon({ status }: { status: TripSource["status"] }) {
  const size = "mt-0.5 h-4 w-4 shrink-0";
  if (status === "done") return <CheckCircle2 className={`${size} text-emerald-600`} aria-hidden />;
  if (status === "failed") return <AlertCircle className={`${size} text-rose-600`} aria-hidden />;
  if (status === "processing") return <Loader2 className={`${size} animate-spin text-violet-500`} aria-hidden />;
  return <Clock className={`${size} text-violet-500`} aria-hidden />;
}
