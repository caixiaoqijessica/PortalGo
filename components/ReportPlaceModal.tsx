"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { useDialog } from "@/hooks/useDialog";
import { sendFeedback } from "@/lib/feedback/client";
import {
  WRONG_PLACE_REASONS,
  WRONG_PLACE_REASON_LABELS,
  type WrongPlaceReason,
} from "@/lib/feedback/types";

type ReportPlaceModalProps = {
  /** The place being reported, or null when closed. */
  placeName: string | null;
  itineraryId: string;
  onClose: () => void;
  onSent: () => void;
};

/** "This place is wrong" report. Each report is a labelled example for improving extraction. */
export function ReportPlaceModal({
  placeName,
  itineraryId,
  onClose,
  onSent,
}: ReportPlaceModalProps) {
  const [reason, setReason] = useState<WrongPlaceReason>("not_a_place");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useDialog(placeName !== null, onClose);

  const submit = async () => {
    if (!placeName) return;
    setSending(true);
    setError(null);
    const result = await sendFeedback({
      type: "wrong_place",
      itineraryId,
      placeName,
      reason,
    });
    setSending(false);
    if (!result.ok) {
      setError(result.message ?? "Something went wrong.");
      return;
    }
    onSent();
  };

  return (
    <AnimatePresence>
      {placeName && (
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
            aria-labelledby="report-place-title"
            className="glass-card-strong rounded-2xl w-full max-w-md p-6 space-y-4 outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="report-place-title" className="text-lg font-bold text-violet-950">
                  Report a wrong place
                </h2>
                <p className="text-sm text-violet-600 mt-1 break-words">{placeName}</p>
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

            <div className="space-y-2" role="radiogroup" aria-label="What is wrong?">
              {WRONG_PLACE_REASONS.map((r) => (
                <label
                  key={r}
                  className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2 text-sm cursor-pointer ${
                    reason === r
                      ? "border-violet-500 bg-violet-50/80"
                      : "border-transparent bg-white/50 hover:bg-white/80"
                  }`}
                >
                  <input
                    type="radio"
                    name="wrong-place-reason"
                    checked={reason === r}
                    onChange={() => setReason(r)}
                    className="h-4 w-4"
                  />
                  {WRONG_PLACE_REASON_LABELS[r]}
                </label>
              ))}
            </div>

            {error && (
              <p className="text-sm text-rose-600 font-medium" role="alert">
                {error}
              </p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void submit()}
                disabled={sending}
                className="btn-primary rounded-xl px-4 py-2.5 text-sm font-semibold flex-1"
              >
                {sending ? "Sending…" : "Send report"}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="btn-secondary rounded-xl px-4 py-2.5 text-sm font-semibold"
              >
                Cancel
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
