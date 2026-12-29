"use client";

import { motion } from "framer-motion";
import { Sparkles } from "lucide-react";
import { EmailGateInput } from "./EmailGateInput";
import { URLInput } from "./URLInput";

type HeroProps = {
  email: string;
  onEmailChange: (value: string) => void;
  emailError: string | null;
  url: string;
  /** The link is the one filled in for the visitor, not one they pasted. */
  isExampleUrl?: boolean;
  onUrlChange: (value: string) => void;
  urlError: string | null;
  onGenerate: () => void;
  onTryDemo: () => void;
  isGenerating: boolean;
  /** False in the "email after result" experiment arm: no email field before generating. */
  showEmail?: boolean;
  /** True until the experiment arm is known: the field keeps its space but stays hidden. */
  emailPending?: boolean;
  /** The signed-in person's email: shown instead of the email field. */
  signedInAs?: string;
};

export function Hero({
  email,
  onEmailChange,
  emailError,
  url,
  isExampleUrl = false,
  onUrlChange,
  urlError,
  onGenerate,
  onTryDemo,
  isGenerating,
  showEmail = true,
  emailPending = false,
  signedInAs,
}: HeroProps) {
  const canGenerate =
    (!showEmail || email.trim().length > 0) && !isGenerating;

  return (
    <section className="relative px-4 pt-12 pb-16 md:pt-20 md:pb-24 max-w-4xl mx-auto text-center">
      <motion.div
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6 }}
        className="mb-8 flex justify-center"
      >
        <div className="relative">
          <div className="absolute inset-0 rounded-full bg-gradient-to-r from-violet-400 to-pink-400 blur-xl opacity-40 animate-pulse-glow" />
          <div className="relative flex h-20 w-20 md:h-24 md:w-24 items-center justify-center rounded-full glass-card-strong animate-spin-slow">
            <div className="flex h-14 w-14 md:h-16 md:w-16 items-center justify-center rounded-full bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 shadow-lg">
              <Sparkles className="h-7 w-7 md:h-8 md:w-8 text-white" />
            </div>
          </div>
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.1 }}
      >
        <p className="mb-3 text-sm font-semibold uppercase tracking-widest text-violet-500">
          PortalGo
        </p>
        <h1 className="text-3xl md:text-5xl lg:text-6xl font-bold text-violet-950 leading-tight mb-4">
          Turn any travel video into a{" "}
          <span className="text-shimmer">Google Maps place list</span>
        </h1>
        <p className="text-base md:text-lg text-violet-700/80 max-w-2xl mx-auto mb-8 leading-relaxed">
          Paste a TikTok, Instagram Reel, or YouTube Shorts link. PortalGo finds
          the places, enriches them with photos and hours, and helps you save
          them to Google Maps.
        </p>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.2 }}
        className="max-w-2xl mx-auto space-y-4"
      >
        {showEmail && (
          <div className={emailPending ? "invisible" : undefined}>
            <EmailGateInput
              value={email}
              onChange={onEmailChange}
              error={emailError}
            />
          </div>
        )}
        {signedInAs && (
          <p className="text-sm text-violet-700" data-testid="signed-in-as">
            Signed in as <strong>{signedInAs}</strong>. Your lists are saved to your account.
          </p>
        )}
        <URLInput value={url} onChange={onUrlChange} error={urlError} selectOnFocus={isExampleUrl} />
        {isExampleUrl && (
          <p className="text-sm text-violet-600">
            Example filled in: 5 Paris restaurants with Eiffel Tower views. Paste your own link to replace it.
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <button
            type="button"
            onClick={onGenerate}
            disabled={!canGenerate}
            className="btn-primary rounded-full px-8 py-3.5 text-base md:text-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Extract Places
          </button>
          <button
            type="button"
            onClick={onTryDemo}
            disabled={!canGenerate}
            className="btn-secondary rounded-full px-8 py-3.5 text-base md:text-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Try Demo
          </button>
        </div>
      </motion.div>
    </section>
  );
}
