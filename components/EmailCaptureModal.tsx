"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mail, X } from "lucide-react";
import { useDialog } from "@/hooks/useDialog";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import { submitLead } from "@/lib/leads-client";
import { EMAIL_STORAGE_KEY } from "./EmailGateInput";

type EmailCaptureModalProps = {
  open: boolean;
  onClose: () => void;
  /** Called after the email was stored, so the caller can continue what the user asked for. */
  onSubmitted: (email: string) => void;
};

/**
 * Shown at export for visitors in the "email after result" arm, who haven't given an email yet.
 */
export function EmailCaptureModal({
  open,
  onClose,
  onSubmitted,
}: EmailCaptureModalProps) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useDialog(open, onClose);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) {
      setError("Please enter a valid email address.");
      return;
    }
    setSaving(true);
    setError(null);
    const result = await submitLead(normalized, "gate_after");
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    try {
      localStorage.setItem(EMAIL_STORAGE_KEY, normalized);
    } catch {
      // Storage blocked: we'll ask again next time, which is acceptable.
    }
    onSubmitted(normalized);
  };

  return (
    <AnimatePresence>
      {open && (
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
            aria-labelledby="email-capture-title"
            className="glass-card-strong rounded-2xl w-full max-w-md p-6 space-y-4 outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="email-capture-title" className="text-xl font-bold text-violet-950">
                  Save your list
                </h2>
                <p className="text-sm text-violet-600 mt-1">
                  100% free — enter your email to save these places to Google Maps.
                </p>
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

            <div className="relative">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-violet-400 pointer-events-none" />
              <label htmlFor="capture-email" className="sr-only">
                Email address
              </label>
              <input
                id="capture-email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                }}
                className="w-full rounded-2xl border-2 border-violet-100 focus:border-violet-400 bg-white/80 pl-12 pr-4 py-3 text-violet-950 outline-none"
              />
            </div>
            {error && (
              <p className="text-sm text-rose-600 font-medium" role="alert">
                {error}
              </p>
            )}

            <button
              type="button"
              onClick={() => void submit()}
              disabled={saving}
              className="btn-primary rounded-xl px-4 py-3 text-sm font-semibold w-full"
            >
              {saving ? "Saving…" : "Continue to export"}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
