"use client";

import { motion, AnimatePresence } from "framer-motion";
import { Check, Circle, Loader2, Sparkles } from "lucide-react";
import type { GenerationGoal } from "@/lib/types";
import type { GenerationProgressEvent, GenerationStepId } from "@/lib/generation-progress";
import { getPipelineSteps, stepIndex } from "@/lib/generation-progress";

type LoadingPortalProps = {
  open: boolean;
  sessionKey: string;
  goal?: GenerationGoal;
  progress: GenerationProgressEvent | null;
};

function StepIcon({ status }: { status: "done" | "active" | "pending" }) {
  if (status === "done") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500 text-white">
        <Check className="h-4 w-4" />
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-500 text-white">
        <Loader2 className="h-4 w-4 animate-spin" />
      </span>
    );
  }
  return (
    <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-violet-200 text-violet-300">
      <Circle className="h-3 w-3" />
    </span>
  );
}

function stepStatus(
  stepId: GenerationStepId,
  current: GenerationProgressEvent | null
): "done" | "active" | "pending" {
  if (!current) {
    return stepId === "caption" ? "active" : "pending";
  }
  const currentIdx = stepIndex(current.step);
  const stepIdx = stepIndex(stepId);
  if (stepIdx < currentIdx) return "done";
  if (stepIdx === currentIdx) return "active";
  return "pending";
}

function LoadingPortalContent({
  goal,
  progress,
}: {
  goal: GenerationGoal;
  progress: GenerationProgressEvent | null;
}) {
  const steps = getPipelineSteps(goal);
  const percent = progress?.progress ?? 0;

  return (
    <motion.div
      initial={{ scale: 0.9, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.95, opacity: 0 }}
      className="glass-card-strong rounded-3xl p-8 md:p-10 max-w-lg w-full"
    >
      <div className="flex items-center gap-4 mb-6">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 shadow-lg">
          <Sparkles className="h-7 w-7 text-white" />
        </div>
        <div className="min-w-0 text-left">
          <p className="text-sm font-semibold text-violet-500 uppercase tracking-wider">
            PortalGo
          </p>
          <AnimatePresence mode="wait">
            <motion.h2
              key={progress?.message ?? "starting"}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              className="text-lg font-bold text-violet-950 truncate"
            >
              {progress?.message ?? "Starting…"}
            </motion.h2>
          </AnimatePresence>
          {progress?.detail && (
            <p className="text-xs text-violet-600/80 mt-0.5 line-clamp-2">
              {progress.detail}
            </p>
          )}
        </div>
      </div>

      <div className="mb-6">
        <div className="flex justify-between text-xs font-medium text-violet-600 mb-2">
          <span>Progress</span>
          <span>{percent}%</span>
        </div>
        <div className="h-2 rounded-full bg-violet-100 overflow-hidden">
          <motion.div
            className="h-full rounded-full bg-gradient-to-r from-violet-500 to-pink-500"
            initial={{ width: 0 }}
            animate={{ width: `${percent}%` }}
            transition={{ duration: 0.4, ease: "easeOut" }}
          />
        </div>
        {progress?.subProgress && (
          <p className="text-xs text-violet-500 mt-2 text-right">
            {progress.subProgress.current} / {progress.subProgress.total}
          </p>
        )}
      </div>

      <ol className="space-y-3 text-left">
        {steps.map((step) => {
          const status = stepStatus(step.id, progress);
          return (
            <li key={step.id} className="flex items-center gap-3">
              <StepIcon status={status} />
              <span
                className={`text-sm font-medium ${
                  status === "active"
                    ? "text-violet-950"
                    : status === "done"
                      ? "text-emerald-700"
                      : "text-violet-400"
                }`}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    </motion.div>
  );
}

export function LoadingPortal({
  open,
  sessionKey,
  goal = "itinerary",
  progress,
}: LoadingPortalProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-violet-950/40 backdrop-blur-md px-4"
        >
          <LoadingPortalContent
            key={sessionKey}
            goal={goal}
            progress={progress}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
