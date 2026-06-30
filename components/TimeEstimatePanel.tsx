"use client";

import { motion, AnimatePresence } from "framer-motion";
import {
  AlertTriangle,
  Car,
  Clock,
  Compass,
  ExternalLink,
  Utensils,
} from "lucide-react";
import type { DayTimeEstimate, TimelineItem } from "@/lib/types";
import { formatDuration } from "@/lib/time-estimate";

type TimeEstimatePanelProps = {
  estimates: DayTimeEstimate[];
  isOpen: boolean;
  isFinalised: boolean;
  onFinalise: () => void;
  onEditAgain: () => void;
};

function TimelineIcon({ type }: { type: TimelineItem["type"] }) {
  if (type === "travel") return <Car className="h-4 w-4 text-sky-500 shrink-0" />;
  if (type === "activity")
    return <Utensils className="h-4 w-4 text-orange-500 shrink-0" />;
  return <Compass className="h-4 w-4 text-violet-500 shrink-0" />;
}

export function TimeEstimatePanel({
  estimates,
  isOpen,
  isFinalised,
  onFinalise,
  onEditAgain,
}: TimeEstimatePanelProps) {
  const hasRushedDay = estimates.some((e) => e.isRushed);

  return (
    <div className="space-y-4">
      {!isFinalised ? (
        <button
          type="button"
          onClick={onFinalise}
          className="btn-primary w-full rounded-xl px-6 py-3.5 text-base font-semibold"
        >
          Finalise & Estimate Time
        </button>
      ) : (
        <div className="flex items-center justify-between gap-3 glass-card rounded-xl px-4 py-3">
          <p className="text-sm font-medium text-violet-700">
            Itinerary finalised — drag to keep editing
          </p>
          <button
            type="button"
            onClick={onEditAgain}
            className="text-sm font-semibold text-violet-600 hover:text-violet-800 shrink-0"
          >
            Edit again
          </button>
        </div>
      )}

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="overflow-hidden"
          >
            <div className="glass-card-strong rounded-2xl p-5 md:p-6 space-y-5">
              <div className="flex items-center gap-2">
                <Clock className="h-5 w-5 text-violet-500" />
                <h3 className="font-bold text-lg text-violet-950">
                  Time estimate
                </h3>
              </div>

              {hasRushedDay && (
                <div className="flex gap-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3">
                  <AlertTriangle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                  <p className="text-sm text-amber-800">
                    <strong>Might be too rushed</strong> — one or more days total
                    over 11 hours. Consider moving a stop or adding another day.
                  </p>
                </div>
              )}

              {estimates.map((estimate) => (
                <div
                  key={estimate.day}
                  className={`rounded-xl p-4 space-y-3 ${
                    estimate.isRushed
                      ? "bg-amber-50/50 border border-amber-200"
                      : "glass-card"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-violet-950">
                      Day {estimate.day}
                    </h4>
                    <span
                      className={`text-sm font-semibold ${
                        estimate.isRushed ? "text-amber-600" : "text-violet-600"
                      }`}
                    >
                      Total: {formatDuration(estimate.totalMinutes)}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {estimate.timeline.map((item, i) => (
                      <div key={i} className="flex items-start gap-2.5 text-sm">
                        <TimelineIcon type={item.type} />
                        <div className="min-w-0">
                          <span className="font-semibold text-violet-900 whitespace-nowrap">
                            {item.timeRange}
                          </span>{" "}
                          {item.type === "travel" && item.mapsUrl ? (
                            <a
                              href={item.mapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-violet-600 hover:text-violet-800 hover:underline inline-flex items-center gap-1"
                            >
                              {item.label}
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          ) : (
                            <span className="text-violet-800">{item.label}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex gap-4 text-xs text-violet-500 pt-1 border-t border-violet-100">
                    <span>Visits & activities: {formatDuration(estimate.visitMinutes)}</span>
                    <span>Travel: {formatDuration(estimate.travelMinutes)}</span>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
