"use client";

import { useState } from "react";
import { Lightbulb, ThumbsDown, ThumbsUp } from "lucide-react";
import { sendFeedback } from "@/lib/feedback/client";
import {
  MAX_COMMENT_LENGTH,
  RATING_REASONS,
  RATING_REASON_LABELS,
  type RatingReason,
} from "@/lib/feedback/types";

type Mode = "idle" | "down" | "suggest" | "thanks";

const RATED_KEY_PREFIX = "portalgo_rated_";

function alreadyRated(itineraryId: string): boolean {
  try {
    return sessionStorage.getItem(RATED_KEY_PREFIX + itineraryId) === "1";
  } catch {
    return false;
  }
}

function markRated(itineraryId: string): void {
  try {
    sessionStorage.setItem(RATED_KEY_PREFIX + itineraryId, "1");
  } catch {
    // Not critical: worst case the user can rate twice.
  }
}

/**
 * "Was this list accurate?" plus a "what's missing?" box: the in-product feedback channel that
 * feeds the triage queue and the RICE-scored backlog (/admin/feedback, /admin/backlog).
 */
export function FeedbackBar({ itineraryId }: { itineraryId: string }) {
  const [mode, setMode] = useState<Mode>(() =>
    alreadyRated(itineraryId) ? "thanks" : "idle"
  );
  const [reasons, setReasons] = useState<Set<RatingReason>>(new Set());
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleReason = (reason: RatingReason) => {
    setReasons((prev) => {
      const next = new Set(prev);
      if (next.has(reason)) next.delete(reason);
      else next.add(reason);
      return next;
    });
  };

  const submit = async (
    payload:
      | { kind: "up" }
      | { kind: "down" }
      | { kind: "suggestion" }
  ) => {
    setSending(true);
    setError(null);
    const result =
      payload.kind === "suggestion"
        ? await sendFeedback({ type: "suggestion", itineraryId, comment })
        : await sendFeedback({
            type: "rating",
            itineraryId,
            rating: payload.kind,
            reasons: [...reasons],
            comment: comment || undefined,
          });
    setSending(false);

    if (!result.ok) {
      setError(result.message ?? "Something went wrong.");
      return;
    }
    if (payload.kind !== "suggestion") markRated(itineraryId);
    setComment("");
    setReasons(new Set());
    setMode("thanks");
  };

  if (mode === "thanks") {
    return (
      <div className="glass-card rounded-xl p-4 text-sm text-violet-800" role="status">
        Thanks — your feedback helps us make PortalGo better.
      </div>
    );
  }

  return (
    <section className="glass-card rounded-xl p-4 space-y-3" aria-label="Feedback">
      {mode === "idle" && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-semibold text-violet-900">Was this list accurate?</p>
          <button
            type="button"
            onClick={() => void submit({ kind: "up" })}
            disabled={sending}
            className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-white/80 px-3 py-1.5 text-sm font-semibold text-violet-700 hover:bg-violet-50"
          >
            <ThumbsUp className="h-4 w-4" /> Yes
          </button>
          <button
            type="button"
            onClick={() => setMode("down")}
            className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-white/80 px-3 py-1.5 text-sm font-semibold text-violet-700 hover:bg-violet-50"
          >
            <ThumbsDown className="h-4 w-4" /> Not really
          </button>
          <button
            type="button"
            onClick={() => setMode("suggest")}
            className="ml-auto inline-flex items-center gap-1.5 text-sm font-semibold text-violet-600 hover:text-violet-800"
          >
            <Lightbulb className="h-4 w-4" /> Suggest an improvement
          </button>
        </div>
      )}

      {mode === "down" && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-violet-900">What went wrong?</p>
          <div className="flex flex-wrap gap-2">
            {RATING_REASONS.map((reason) => {
              const on = reasons.has(reason);
              return (
                <button
                  key={reason}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleReason(reason)}
                  className={`rounded-full border px-3 py-1 text-sm font-medium transition-colors ${
                    on
                      ? "border-violet-500 bg-violet-100 text-violet-900"
                      : "border-violet-200 bg-white/80 text-violet-700 hover:bg-violet-50"
                  }`}
                >
                  {RATING_REASON_LABELS[reason]}
                </button>
              );
            })}
          </div>
          <label className="block text-sm text-violet-800">
            <span className="sr-only">Anything else? (optional)</span>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={MAX_COMMENT_LENGTH}
              rows={2}
              placeholder="Anything else? (optional — please don't include personal details)"
              className="w-full rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void submit({ kind: "down" })}
              disabled={sending}
              className="btn-primary rounded-xl px-4 py-2 text-sm font-semibold"
            >
              {sending ? "Sending…" : "Send"}
            </button>
            <button
              type="button"
              onClick={() => setMode("idle")}
              className="btn-secondary rounded-xl px-4 py-2 text-sm font-semibold"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode === "suggest" && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-violet-900">What would make PortalGo more useful?</p>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={MAX_COMMENT_LENGTH}
            rows={3}
            autoFocus
            placeholder="Tell us what's missing or annoying (please don't include personal details)"
            className="w-full rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void submit({ kind: "suggestion" })}
              disabled={sending || comment.trim().length < 3}
              className="btn-primary rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              {sending ? "Sending…" : "Send"}
            </button>
            <button
              type="button"
              onClick={() => setMode("idle")}
              className="btn-secondary rounded-xl px-4 py-2 text-sm font-semibold"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="text-sm text-rose-600 font-medium" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
