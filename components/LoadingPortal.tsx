"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles } from "lucide-react";

const MESSAGES = [
  "Opening the portal…",
  "Scanning travel inspiration…",
  "Finding places…",
  "Building your itinerary…",
];

type LoadingPortalProps = {
  open: boolean;
  sessionKey: string;
  onComplete: () => void;
};

function LoadingPortalContent({ onComplete }: { onComplete: () => void }) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setStep((s) => Math.min(s + 1, MESSAGES.length - 1));
    }, 900);

    const timeout = setTimeout(onComplete, 3600);

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [onComplete]);

  return (
    <motion.div
      initial={{ scale: 0.9, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.95, opacity: 0 }}
      className="glass-card-strong rounded-3xl p-8 md:p-12 max-w-md w-full text-center"
    >
      <div className="relative mx-auto mb-8 h-28 w-28">
        <div className="absolute inset-0 rounded-full border-4 border-violet-200/50 animate-spin-slow" />
        <div
          className="absolute inset-2 rounded-full border-4 border-dashed border-pink-300/60 animate-spin-slow"
          style={{ animationDirection: "reverse", animationDuration: "12s" }}
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 shadow-lg animate-pulse-glow">
            <Sparkles className="h-8 w-8 text-white" />
          </div>
        </div>
      </div>

      <AnimatePresence mode="wait">
        <motion.p
          key={step}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          className="text-lg md:text-xl font-semibold text-violet-900"
        >
          {MESSAGES[step]}
        </motion.p>
      </AnimatePresence>

      <div className="mt-6 flex justify-center gap-2">
        {MESSAGES.map((_, i) => (
          <div
            key={i}
            className={`h-2 w-2 rounded-full transition-all duration-300 ${
              i <= step ? "bg-violet-500 w-6" : "bg-violet-200"
            }`}
          />
        ))}
      </div>
    </motion.div>
  );
}

export function LoadingPortal({ open, sessionKey, onComplete }: LoadingPortalProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-violet-950/40 backdrop-blur-md px-4"
        >
          <LoadingPortalContent key={sessionKey} onComplete={onComplete} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
