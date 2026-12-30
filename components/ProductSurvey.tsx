"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { useDialog } from "@/hooks/useDialog";
import { trackEvent } from "@/lib/analytics";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import { sendFeedback } from "@/lib/feedback/client";
import {
  MAX_COMMENT_LENGTH,
  PMF_ANSWERS,
  PMF_ANSWER_LABELS,
  PRICE_ANSWERS,
  PRICE_ANSWER_LABELS,
  type PmfAnswer,
  type PriceAnswer,
} from "@/lib/feedback/types";
import { submitLead } from "@/lib/leads-client";
import { experienceBucket } from "@/lib/survey/client";

type Step = "pmf" | "price" | "waitlist" | "thanks";

type ProductSurveyProps = {
  open: boolean;
  itineraryId: string;
  /** The one price this visitor is asked about, or null to skip the price question. */
  pricePointUsd: number | null;
  onClose: () => void;
};

/**
 * Short research survey shown once, right after a successful export:
 *  1. "How would you feel if you could no longer use PortalGo?" (product-market-fit signal)
 *  2. "Would you pay $X/month for a paid plan?" (only when a price test is configured)
 *  3. An optional waitlist signup for people who said yes/maybe (a stronger signal than words)
 *
 * It is honest that nothing is for sale: the point is to decide whether accounts and payments
 * are worth building. See docs/decisions/0002-payments-and-pricing.md.
 */
export function ProductSurvey({
  open,
  itineraryId,
  pricePointUsd,
  onClose,
}: ProductSurveyProps) {
  const [step, setStep] = useState<Step>("pmf");
  const [pmf, setPmf] = useState<PmfAnswer | null>(null);
  const [benefit, setBenefit] = useState("");
  const [price, setPrice] = useState<PriceAnswer | null>(null);
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useDialog(open, onClose);

  const submitPmf = async () => {
    if (!pmf) return;
    setSending(true);
    setError(null);
    const result = await sendFeedback({
      type: "pmf",
      answer: pmf,
      experience: experienceBucket(),
      itineraryId,
      comment: benefit || undefined,
    });
    setSending(false);
    if (!result.ok) {
      setError(result.message ?? "Something went wrong.");
      return;
    }
    trackEvent("survey_answered", { survey: "pmf", answer: pmf });
    setStep(pricePointUsd != null ? "price" : "thanks");
  };

  const submitPrice = async () => {
    if (!price || pricePointUsd == null) return;
    setSending(true);
    setError(null);
    const result = await sendFeedback({
      type: "price_interest",
      answer: price,
      pricePointUsd,
      experience: experienceBucket(),
      itineraryId,
    });
    setSending(false);
    if (!result.ok) {
      setError(result.message ?? "Something went wrong.");
      return;
    }
    trackEvent("survey_answered", {
      survey: "price",
      answer: price,
      price_usd: pricePointUsd,
    });
    setStep(price === "no" ? "thanks" : "waitlist");
  };

  const joinWaitlist = async () => {
    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) {
      setError("Please enter a valid email address.");
      return;
    }
    setSending(true);
    setError(null);
    const result = await submitLead(normalized, "pro_waitlist");
    setSending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    trackEvent("waitlist_joined", { price_usd: pricePointUsd ?? undefined });
    setStep("thanks");
  };

  const radio = (
    name: string,
    options: readonly string[],
    labels: Record<string, string>,
    value: string | null,
    onChange: (v: never) => void
  ) => (
    <div className="space-y-2" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <label
          key={o}
          className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2 text-sm cursor-pointer ${
            value === o
              ? "border-violet-500 bg-violet-50/80"
              : "border-transparent bg-white/50 hover:bg-white/80"
          }`}
        >
          <input
            type="radio"
            name={name}
            checked={value === o}
            onChange={() => onChange(o as never)}
            className="h-4 w-4"
          />
          {labels[o]}
        </label>
      ))}
    </div>
  );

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
            aria-labelledby="survey-title"
            className="glass-card-strong rounded-2xl w-full max-w-md p-6 space-y-4 outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="survey-title" className="text-lg font-bold text-violet-950">
                  {step === "thanks" ? "Thank you!" : "A quick question"}
                </h2>
                {step !== "thanks" && (
                  <p className="text-xs text-violet-600 mt-1">
                    10 seconds, anonymous. This is research to decide what to build next. Nothing is for sale.
                  </p>
                )}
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

            {step === "pmf" && (
              <div className="space-y-3">
                <p className="text-sm font-semibold text-violet-900">
                  How would you feel if you could no longer use PortalGo?
                </p>
                {radio("pmf", PMF_ANSWERS, PMF_ANSWER_LABELS, pmf, (v) => setPmf(v as PmfAnswer))}
                {pmf && (
                  <label className="block text-sm text-violet-800">
                    <span className="font-semibold">What is the main benefit you get from it? (optional)</span>
                    <textarea
                      value={benefit}
                      onChange={(e) => setBenefit(e.target.value)}
                      maxLength={MAX_COMMENT_LENGTH}
                      rows={2}
                      placeholder="Please don't include personal details"
                      className="mt-1 w-full rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm"
                    />
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => void submitPmf()}
                  disabled={!pmf || sending}
                  className="btn-primary rounded-xl px-4 py-2.5 text-sm font-semibold w-full disabled:opacity-50"
                >
                  {sending ? "Sending…" : "Next"}
                </button>
              </div>
            )}

            {step === "price" && pricePointUsd != null && (
              <div className="space-y-3">
                <p className="text-sm font-semibold text-violet-900">
                  We haven&apos;t launched a paid plan and may never do so. If PortalGo had a Pro plan with higher
                  daily limits and lists saved to your account, would you pay ${pricePointUsd} per month for it?
                </p>
                {radio("price", PRICE_ANSWERS, PRICE_ANSWER_LABELS, price, (v) => setPrice(v as PriceAnswer))}
                <button
                  type="button"
                  onClick={() => void submitPrice()}
                  disabled={!price || sending}
                  className="btn-primary rounded-xl px-4 py-2.5 text-sm font-semibold w-full disabled:opacity-50"
                >
                  {sending ? "Sending…" : "Send"}
                </button>
              </div>
            )}

            {step === "waitlist" && (
              <div className="space-y-3">
                <p className="text-sm font-semibold text-violet-900">
                  Want to hear if we ever launch it? Leave your email (optional).
                </p>
                <label htmlFor="waitlist-email" className="sr-only">Email address</label>
                <input
                  id="waitlist-email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) setError(null);
                  }}
                  className="w-full rounded-xl border-2 border-violet-100 focus:border-violet-400 bg-white/80 px-3 py-2.5 text-sm outline-none"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void joinWaitlist()}
                    disabled={sending}
                    className="btn-primary rounded-xl px-4 py-2.5 text-sm font-semibold flex-1"
                  >
                    {sending ? "Saving…" : "Join the waitlist"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep("thanks")}
                    className="btn-secondary rounded-xl px-4 py-2.5 text-sm font-semibold"
                  >
                    No thanks
                  </button>
                </div>
              </div>
            )}

            {step === "thanks" && (
              <div className="space-y-3">
                <p className="text-sm text-violet-800">Your answers help us decide what to build next.</p>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-primary rounded-xl px-4 py-2.5 text-sm font-semibold w-full"
                >
                  Done
                </button>
              </div>
            )}

            {error && (
              <p className="text-sm text-rose-600 font-medium" role="alert">
                {error}
              </p>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
